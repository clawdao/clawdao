//! process_registry.rs — 项目级「所有外部子进程」统一登记表
//!
//! 之前散落在各处：`AgentRuntime::processes` / `local_services`、
//! `AppState::toolbox_child`、GatewayService、EasyServerRuntime...
//! 退出时每个地方各自 kill，容易漏。本模块做一个**唯一的进程登记表**：
//!
//! - spawn 之后 register(name, child, port, kind, command, args)
//! - 退出时 process_registry.kill_all() 一次性杀光
//! - 还提供 list() / kill(name) / find_by_pid() 给前端监控
//!
//! Drop 兜底：万一 on_window_event 没跑（force kill、panic），Drop 也会
//! 遍历 kill 一次。
//!
//! 与 `services::embedded::ServiceRegistry` 不冲突 —— 那个管 manifest 驱动的
//! 内嵌服务（agent-server / 未来的 toolbox manifest），本模块管所有 ad-hoc
//! 子进程。两者并列，GatewayService / toolbox / AgentRuntime 都既向自己
//! 的 tracking 又向这里 register，shutdown 时两边都调一下，最后一道兜底是
//! 本模块的 Drop。

use std::collections::HashMap;
use std::process::Child;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessKind {
    BunSidecar, // toolbox / pi-gateway / agent-server 等 bun 子进程
    LocalModel,  // FunASR / CosyVoice 等 Python 本地模型
    Agent,       // AgentRuntime::spawn 起的通用 agent
    Ffmpeg,
    Other,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ProcessInfo {
    pub name: String,
    pub kind: ProcessKind,
    pub pid: u32,
    pub port: Option<u16>,
    pub command: String,
    pub args: Vec<String>,
    /// ISO 8601
    pub started_at: String,
    pub alive: bool,
}

struct Entry {
    info: ProcessInfo,
    child: Option<Child>, // None = 只登记 pid（外部 adopt 进来的）
}

pub struct ProcessRegistry {
    entries: Mutex<HashMap<String, Entry>>,
}

impl Default for ProcessRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessRegistry {
    pub fn new() -> Self {
        Self { entries: Mutex::new(HashMap::new()) }
    }

    /// 注册一个我们 spawn 出来的子进程。Child 的所有权移交给 registry，
    /// 之后只能通过本 registry kill。重复 name 会被覆盖（最后一次胜出）。
    pub fn register(
        &self,
        name: &str,
        kind: ProcessKind,
        port: Option<u16>,
        command: String,
        args: Vec<String>,
        child: Child,
    ) -> ProcessInfo {
        let pid = child.id();
        let info = ProcessInfo {
            name: name.to_string(),
            kind,
            pid,
            port,
            command,
            args,
            started_at: now_iso8601(),
            alive: true,
        };
        let mut g = self.entries.lock().unwrap();
        g.insert(
            name.to_string(),
            Entry { info: info.clone(), child: Some(child) },
        );
        eprintln!(
            "[ProcessRegistry] register name={} kind={:?} pid={} port={:?}",
            info.name, info.kind, info.pid, info.port
        );
        info
    }

    /// 登记一个外部已存在的 pid（我们没有它的 Child handle）。之后只能
    /// `kill -TERM pid`，wait 不回来。agent_runtime 的 EasyServerRuntime
    /// 用这个。
    pub fn register_external(
        &self,
        name: &str,
        kind: ProcessKind,
        pid: u32,
        port: Option<u16>,
        command: String,
        args: Vec<String>,
    ) -> ProcessInfo {
        let info = ProcessInfo {
            name: name.to_string(),
            kind,
            pid,
            port,
            command,
            args,
            started_at: now_iso8601(),
            alive: pid_alive(pid),
        };
        let mut g = self.entries.lock().unwrap();
        g.insert(name.to_string(), Entry { info: info.clone(), child: None });
        eprintln!(
            "[ProcessRegistry] register_external name={} kind={:?} pid={}",
            info.name, info.kind, info.pid
        );
        info
    }

    /// 主动取消登记（已经先 kill 了，或者不再是我们的责任）。
    pub fn unregister(&self, name: &str) -> Option<ProcessInfo> {
        let mut g = self.entries.lock().unwrap();
        g.remove(name).map(|e| e.info)
    }

    pub fn kill(&self, name: &str) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let entry = g.get_mut(name).ok_or_else(|| format!("not found: {name}"))?;
        if let Some(mut child) = entry.child.take() {
            let _ = kill_process_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
        } else if pid_alive(entry.info.pid) {
            let _ = Command::new("kill").arg("-TERM").arg(entry.info.pid.to_string()).status();
        }
        entry.info.alive = false;
        eprintln!("[ProcessRegistry] killed name={} pid={}", entry.info.name, entry.info.pid);
        Ok(())
    }

    /// 杀掉所有登记的进程，返回杀掉的数量。Drop 也会调这个。
    pub fn kill_all(&self) -> usize {
        let mut g = self.entries.lock().unwrap();
        let names: Vec<String> = g.keys().cloned().collect();
        let mut killed = 0;
        for n in names {
            if let Some(entry) = g.get_mut(&n) {
                let was_alive = entry.info.alive;
                if let Some(mut child) = entry.child.take() {
                    let _ = kill_process_group(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                } else if pid_alive(entry.info.pid) {
                    let _ = Command::new("kill")
                        .arg("-TERM")
                        .arg(entry.info.pid.to_string())
                        .status();
                }
                entry.info.alive = false;
                if was_alive { killed += 1; }
            }
        }
        if killed > 0 {
            eprintln!("[ProcessRegistry] kill_all: terminated {} process(es)", killed);
        }
        killed
    }

    pub fn list(&self) -> Vec<ProcessInfo> {
        let g = self.entries.lock().unwrap();
        g.values()
            .map(|e| {
                let mut info = e.info.clone();
                info.alive = e.child.as_ref().map(|c| c.id() != 0).unwrap_or(pid_alive(info.pid));
                info
            })
            .collect()
    }

    pub fn find_by_name(&self, name: &str) -> Option<ProcessInfo> {
        self.entries.lock().unwrap().get(name).map(|e| {
            let mut info = e.info.clone();
            info.alive = e.child.as_ref().map(|c| c.id() != 0).unwrap_or(pid_alive(info.pid));
            info
        })
    }

    pub fn find_by_pid(&self, pid: u32) -> Option<ProcessInfo> {
        self.list().into_iter().find(|i| i.pid == pid)
    }

    pub fn find_by_port(&self, port: u16) -> Option<ProcessInfo> {
        self.list().into_iter().find(|i| i.port == Some(port))
    }
}

impl Drop for ProcessRegistry {
    fn drop(&mut self) {
        let count = self.list().len();
        let killed = self.kill_all();
        if killed > 0 {
            eprintln!("[ProcessRegistry] Drop: killed {killed}/{count} leftover process(es)");
        }
    }
}

// ——— helpers ——— //

use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_iso8601() -> String {
    // ponytail: 不引 chrono / time crate。手写 ISO 8601（UTC，秒精度）。
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (y, mo, d, h, mi, s) = epoch_to_ymdhms(secs as i64);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

fn epoch_to_ymdhms(mut t: i64) -> (i32, u32, u32, u32, u32, u32) {
    let s = (t % 60) as u32; t /= 60;
    let mi = (t % 60) as u32; t /= 60;
    let h = (t % 24) as u32; t /= 24;
    let mut days = t;
    let mut year = 1970i32;
    loop {
        let dy = if is_leap(year) { 366 } else { 365 };
        if days >= dy { days -= dy; year += 1; } else { break; }
    }
    let mdays = [31, if is_leap(year) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 0usize;
    for (i, dm) in mdays.iter().enumerate() {
        if days >= *dm as i64 { days -= *dm as i64; month = i + 1; } else { break; }
    }
    (year, month as u32 + 1, days as u32 + 1, h, mi, s)
}

fn is_leap(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn pid_alive(pid: u32) -> bool {
    // kill -0 returns 0 if process exists and we can signal it.
    Command::new("kill")
        .arg("-0")
        .arg(pid.to_string())
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn kill_process_group(pid: u32) -> Result<(), String> {
    // ponytail: 子进程可能是 setsid 起的进程组，杀整组避免孤儿。
    // Windows 没有进程组的概念；走直接 TerminateProcess 避免
    // spawn taskkill.exe（AV 拦截 → 0xc0000142 弹窗）。
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(format!("-{pid}"))
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        kill_pid_tree(pid);
    }
    Ok(())
}

/// Kill a process by PID via direct Win32 `TerminateProcess`, with
/// best-effort tree-kill of direct children. **Public** so other
/// modules (services/embedded, agent_runtime) can replace their
/// `taskkill.exe` invocations without re-spawning the noisy tool.
///
/// Why direct API instead of `taskkill.exe`:
/// on machines with AV DLL injection (e.g. 腾讯电脑管家, Windows
/// Defender Controlled Folder Access) `taskkill.exe` fails with
/// `STATUS_DLL_INIT_FAILED` (0xc0000142) and pops a Windows Error
/// Reporting dialog — the exact "taskkill.exe - Application Error"
/// the user saw on 2026-09-09 upgrade startup. Direct API calls
/// have no `DllMain` to initialize, so they're immune to that
/// failure mode.
#[cfg(target_os = "windows")]
pub fn kill_pid_tree(root_pid: u32) {
    use windows_sys::Win32::System::Threading::{
        OpenProcess, TerminateProcess, PROCESS_TERMINATE,
    };

    // Walk the parent→child chain via a one-shot toolhelp snapshot.
    // We intentionally don't recurse deeper than direct children:
    // - bun.exe's tool workers are short-lived and re-spawned, so a
    //   missed grandchild gets reaped on the next Tauri shutdown.
    // - Walking further needs `Win32_System_Diagnostics` feature, more
    //   dep weight than the use case justifies.
    for child in direct_children(root_pid) {
        kill_pid_tree(child);
    }

    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, root_pid);
        if !handle.is_null() {
            // exit code 1 = killed-by-us, distinguishable from 0 (clean
            // exit) in case the process is being debugged.
            let _ = TerminateProcess(handle, 1);
            // Closing the handle is implicit when the process dies, but
            // be explicit so a debugger doesn't see a leaked handle.
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
    }
}

/// Return the direct children of `parent_pid` via a one-shot
/// `CreateToolhelp32Snapshot`. Returns an empty Vec on any error
/// (caller proceeds with just the parent kill).
#[cfg(target_os = "windows")]
fn direct_children(parent_pid: u32) -> Vec<u32> {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        // `CreateToolhelp32Snapshot` returns HANDLE = *mut c_void on
        // windows-sys 0.59 (no longer the `isize` from the 0.48 era).
        // Compare against the documented sentinel values instead of
        // casting ints — both spellings live in `Win32::Foundation`.
        if snap.is_null() || snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return Vec::new();
        }

        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..std::mem::zeroed()
        };

        let mut children = Vec::new();
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                // th32ParentProcessID is the parent of *this* entry.
                if entry.th32ParentProcessID == parent_pid
                    && entry.th32ProcessID != parent_pid
                {
                    children.push(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        windows_sys::Win32::Foundation::CloseHandle(snap);
        children
    }
}