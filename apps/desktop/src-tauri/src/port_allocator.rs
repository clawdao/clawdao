#[cfg(unix)]
use std::process::Command;
#[cfg(target_os = "windows")]
use std::process::{Command as WinCommand, Stdio};
#[cfg(not(target_os = "windows"))]
use std::time::Duration;

/// Kill an entire Unix process group, including the leader and every
/// subprocess it spawned. Must be called with the PGID (which equals the
/// child PID when spawned via `process_group(0)`).
///
/// On non-Unix this is a no-op (no process-group concept available).
pub fn kill_process_group(pgid: u32) {
    #[cfg(unix)]
    {
        // SIGTERM first — clean shutdown for cooperating subprocesses
        let _ = Command::new("kill")
            .args(["-TERM", &format!("-{}", pgid)])
            .status();
        // Brief window for graceful cleanup
        std::thread::sleep(std::time::Duration::from_millis(300));
        // SIGKILL — force kill any survivors
        let _ = Command::new("kill")
            .args(["-KILL", &format!("-{}", pgid)])
            .status();
    }
    #[cfg(not(unix))]
    {
        let _ = pgid; // unused
    }
}

/// 监听某端口的 pid 列表（Unix `lsof -ti`，Windows `netstat -ano`）。
///
/// v1.0.30 (2026-09-27) — promoted from private to `pub` so the
/// embedded-service adoption branch (`services::embedded::AgentServerService::start`,
/// lines ~701-715) can distinguish "our own previous-instance bun still
/// bound to the port" from "a foreign process holding the port". Without
/// this distinction, the adoption branch returned `success: true` for
/// ANYTHING that happened to be listening on 5291, and the
/// subsequent `info.version = manifest.version.clone()` was skipped —
/// leaving the FE with `version: "0.0.0", pid: null, startedAt: <now>`
/// while the actual listener died milliseconds later, surfacing as
/// "Could not connect to the server" forever (observed 2026-09-27 on
/// macOS 13.0–13.2 / Safari 16.0–16.3 dev session).
#[cfg(not(target_os = "windows"))]
pub fn listening_pids(port: u16) -> Vec<u32> {
    let Ok(out) = Command::new("lsof").args(["-ti", &format!(":{}", port)]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .filter_map(|s| s.parse().ok())
        .collect()
}

#[cfg(target_os = "windows")]
pub fn listening_pids(port: u16) -> Vec<u32> {
    // ponytail: netstat 还是要走 cmd.exe（无纯 Rust 替代），所以至少加
    // CREATE_NO_WINDOW，避免 GUI 父进程 spawn console 子进程时弹黑窗。
    let mut cmd = WinCommand::new("cmd");
    cmd.args(["/C", &format!("netstat -ano | findstr :{}", port)])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[allow(unused_imports)]
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW = 0x0800_0000 — keeps AV (Defender / QQ)
    // from injecting DLLs into the netstat child and crashing
    // it with 0xc0000142.
    cmd.creation_flags(0x0800_0000);
    let Ok(out) = cmd.output() else { return Vec::new() };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| line.split_whitespace().last())
        .filter_map(|s| s.parse().ok())
        .collect()
}

/// v1.0.30 — kill every process currently bound to `port`. Used as
/// a belt-and-suspenders fallback for `kill_process_group` when the
/// spawned process tree has detached itself (e.g. `sh -c "vite &"`
/// where the shell exits and the child becomes a session-orphan).
/// Without this, a quit-time `kill_process_group(sh_pid)` may leave
/// the inner `node` alive holding the port, and the next launch
/// reports "端口已被占用".
///
/// **只杀自家进程**（白名单在 `crate::endpoints::ownership`，本函数是它的
/// 执行端，不再自带一份判定）。别人的进程跳过并留一行日志，由调用方决定怎么
/// 向用户交代。返回是否真的杀过 —— 调用方据此决定「重试」还是「报错」。
///
/// On Unix this uses `lsof -ti :port` to find PIDs, then SIGTERM →
/// 500 ms grace → SIGKILL. On Windows it uses `netstat -ano` with
/// `CREATE_NO_WINDOW` to avoid spawning a console child.
pub fn kill_process_on_port(port: u16) -> bool {
    let ours: Vec<u32> = listening_pids(port)
        .into_iter()
        .filter(|&pid| {
            if crate::endpoints::ownership::is_own_process(pid) {
                true
            } else {
                eprintln!(
                    "[port_allocator] 拒绝清理端口 {} 上的 pid {} —— 不是 ClawDao 的进程",
                    port, pid
                );
                false
            }
        })
        .collect();
    if ours.is_empty() {
        return false;
    }

    #[cfg(target_os = "windows")]
    {
        for pid in &ours {
            eprintln!("[port_allocator] killing stale pid {} on port {}", pid, port);
            // Use TerminateProcess directly (no taskkill.exe spawn,
            // no AV DLL-injection 0xc0000142 failure). Inlining
            // avoids a circular module dep with process_registry.
            unsafe {
                use windows_sys::Win32::Foundation::CloseHandle;
                use windows_sys::Win32::System::Threading::{
                    OpenProcess, TerminateProcess, PROCESS_TERMINATE,
                };
                let h = OpenProcess(PROCESS_TERMINATE, 0, *pid);
                if !h.is_null() {
                    let _ = TerminateProcess(h, 1);
                    CloseHandle(h);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        for pid in &ours {
            eprintln!("[port_allocator] killing stale pid {} on port {}", pid, port);
            let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
        }
        std::thread::sleep(Duration::from_millis(500));
        for pid in &ours {
            let _ = Command::new("kill").args(["-KILL", &pid.to_string()]).status();
        }
    }
    true
}
