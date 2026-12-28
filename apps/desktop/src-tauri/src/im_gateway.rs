/**
 * IM Gateway Manager — ClawDao v2.6
 *
 * Manages IM Gateway sidecar processes:
 *   - Wechaty sidecar (Node.js) for WeChat
 *   - Generic sidecar (Node.js) for DingTalk/Feishu/POPO/etc.
 *
 * Each sidecar connects to the module bus independently. This manager
 * handles process spawn/kill, stdout/stderr parsing, and event
 * forwarding to the Tauri frontend via IPC events.
 */

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

// v1.0.25 fix — `process_group(0)` lives on std's `CommandExt`; we go
// through `tokio::process::Command::as_std_mut()` to apply it, so the
// extension trait must be in scope.
#[cfg(unix)]
use std::os::unix::process::CommandExt as _;

/// plan 098 W3 follow-up —— 判据抽成纯函数，便于守卫（不要在循环里现写）。
///
/// 只回收**命令里带 `im-gateway-generic`** 且**父进程已不在**的进程；
/// 父进程仍活着（另一个 ClawDao 实例 / 当前进程）的一律放过。
#[cfg(unix)]
fn should_reap_orphan_sidecar(cmd: &str, parent_is_live: bool) -> bool {
    cmd.contains("im-gateway-generic") && !parent_is_live
}

// ── Types ──

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IMGatewayConfig {
    pub platform: String,
    pub enabled: bool,
    pub credentials: HashMap<String, String>,
    pub dm_policy: String,
    pub group_policy: String,
    pub allow_from: Vec<String>,
    pub group_allow_from: Vec<String>,
    pub auto_reply: bool,
    pub mention_trigger: bool,
    pub advanced: Option<serde_json::Value>,
    /** Account/employee identifier to distinguish multiple connections
     *  to the same platform (e.g. CEO-wechat vs Tutu-wechat) */
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IMGatewayRuntimeStatus {
    pub platform: String,
    /// State machine: `stopped` (initial / killed) → `starting` (sidecar
    /// process alive, awaiting login/announce) → `running` (login success
    /// or `im:platform:ready` received) → `stopped`. `stopping` is the
    /// transient state when the user clicks "停止 Gateway" — distinguishes
    /// "user-initiated stop" from "process crashed". `error` is set when
    /// the process exits unexpectedly OR startup times out (no login event
    /// within `STARTUP_TIMEOUT_SECS`).
    pub status: String, // stopped | starting | running | stopping | error
    pub pid: Option<u32>,
    pub started_at: Option<String>,
    pub last_error: Option<String>,
    pub account_info: Option<serde_json::Value>,
    pub qr_url: Option<String>,
    pub login_status: Option<String>,
    /** Account/employee identifier for multi-account per platform */
    pub account_id: Option<String>,
}

/// How long to wait for `im:login:status=logged_in` or `im:platform:ready`
/// after the sidecar process is spawned. If the timeout fires while the
/// status is still `starting`, we flip it to `error` with a hint message —
/// the most common cause is the user hasn't added the dev host's public
/// IP to the IM provider's "可调用 IP" / "IP 白名单" yet.
const STARTUP_TIMEOUT_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct IMGatewaySidecarEvent {
    pub platform: String,
    pub event_type: String,
    pub data: serde_json::Value,
}

// ── Sidecar Instance ──

#[allow(dead_code)]
struct SidecarProcess {
    platform: String,
    child: Child,
    started_at: String,
}

// ── Manager ──

pub struct IMGatewayManager {
    processes: Arc<Mutex<HashMap<String, SidecarProcess>>>,
    statuses: Arc<Mutex<HashMap<String, IMGatewayRuntimeStatus>>>,
    /// Tauri resource_dir — production .app/Contents/Resources/.
    /// Used as the **primary** search root in `resolve_sidecar_path`:
    /// the bundler copies `resources/embedded/<name>/` from
    /// `apps/desktop/src-tauri/` into the production app's
    /// `Contents/Resources/embedded/<name>/` per
    /// `tauri.conf.json::bundle.resources`, so the same `<name>/dist/index.js`
    /// path resolves in both dev (after `beforeBuildCommand` mirrors
    /// `packages/<name>/dist/`) and production.
    resource_dir: Option<PathBuf>,
    /// plan 098 W3 follow-up — 每次进程生命周期只清理一次上一轮遗留的
    /// IM sidecar（见 `cleanup_orphan_sidecars_once`）。
    orphans_cleaned: Arc<AtomicBool>,
}

impl IMGatewayManager {
    pub fn new() -> Self {
        Self::with_resource_dir(None)
    }

    /// Construct an `IMGatewayManager` that knows where Tauri's
    /// `resource_dir()` is. Passing `Some` here is the difference
    /// between "works in dev" and "works in dev **and** production
    /// .app/.dmg" — without it, `resolve_sidecar_path` falls back to
    /// `current_dir()` walks that return empty bases in a packaged
    /// build (where cwd is `/` and the exe lives in
    /// `.app/Contents/MacOS/`).
    pub fn with_resource_dir(resource_dir: Option<PathBuf>) -> Self {
        Self {
            processes: Arc::new(Mutex::new(HashMap::new())),
            statuses: Arc::new(Mutex::new(HashMap::new())),
            resource_dir,
            orphans_cleaned: Arc::new(AtomicBool::new(false)),
        }
    }

    /// ⭐ plan 098 W3 follow-up —— 清理**上一轮**遗留的 IM sidecar。
    ///
    /// 背景（真机实测）：反复重建/强退桌面端后，旧 `im-gateway-generic`
    /// 进程会变成孤儿（父进程已死、被 launchd 收养），但**仍连着飞书
    /// WebSocket**。飞书对同一 app 的多条长连接可能只把事件投递到其中
    /// 一条 ⇒ 新启动的 ClawDao 的 sidecar 收不到消息（用户报「收不到
    /// 客户端的消息」），而旧 sidecar 的 stdout 已没人读。
    ///
    /// 判据必须**只杀孤儿**：父进程仍活着（另一个 ClawDao 实例 / 当前
    /// 进程）的一律放过 —— 否则多开时会误杀另一个实例的连接。
    #[cfg(unix)]
    fn cleanup_orphan_sidecars_once(&self) {
        if self.orphans_cleaned.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut sys = sysinfo::System::new();
        sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let me = std::process::id();
        let mut killed = 0usize;
        for (pid, process) in sys.processes() {
            if pid.as_u32() == me {
                continue;
            }
            let cmd = process
                .cmd()
                .iter()
                .map(|c| c.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" ");
            // 孤儿 = 已被 launchd/init (pid 1) 收养，或父进程已经不在。
            let parent_is_live = process
                .parent()
                .map(|parent| parent.as_u32() != 1 && sys.process(parent).is_some())
                .unwrap_or(false);
            if !should_reap_orphan_sidecar(&cmd, parent_is_live) {
                continue;
            }
            println!(
                "[IMGateway] reaping orphaned sidecar pid={} cmd={}",
                pid, cmd
            );
            if process.kill() {
                killed += 1;
            }
        }
        if killed > 0 {
            println!(
                "[IMGateway] reaped {} orphaned IM sidecar(s) from a previous run",
                killed
            );
        }
    }

    #[cfg(not(unix))]
    fn cleanup_orphan_sidecars_once(&self) {
        if self.orphans_cleaned.swap(true, Ordering::SeqCst) {
            return;
        }
    }

    /// Build a unique instance key from account_id and platform.
    fn instance_key(account_id: &Option<String>, platform: &str) -> String {
        match account_id {
            Some(id) => format!("{}-{}", id, platform),
            None => platform.to_string(),
        }
    }

    /// Start a gateway sidecar for the given platform
    pub async fn start_gateway(
        &self,
        app_handle: &tauri::AppHandle,
        config: &IMGatewayConfig,
    ) -> Result<IMGatewayRuntimeStatus, String> {
        // plan 098 W3 follow-up —— 第一次启动前先清掉上一轮遗留的孤儿
        // sidecar（它们会跟新连接抢飞书事件）。
        self.cleanup_orphan_sidecars_once();

        let platform = config.platform.clone();
        let account_id = config.account_id.clone();
        let instance_key = Self::instance_key(&account_id, &platform);

        // Check if already running for this specific account+platform.
        //
        // ⭐ plan 098 W3 —— 旧实现只要 `processes` 里还有条目就直接返回旧
        //   status。但失败（auth error / 启动超时）的 sidecar 可能仍活着，
        //   状态已经是 `error` ⇒ 用户点「重试启动」只会拿到同一个 error，
        //   永远不会真正重启。现在：只有 `starting` / `running` 才复用；
        //   `error` / `stopped` / `stopping` 先 kill + 清状态再重新 spawn。
        let existing_status = {
            let statuses = self.statuses.lock().await;
            statuses.get(&instance_key).cloned()
        };
        if let Some(st) = existing_status {
            if st.status == "starting" || st.status == "running" {
                return Ok(st);
            }
        }
        // 清理可能残留的旧进程（失败重试 / 停止后立即重启）。
        {
            let mut procs = self.processes.lock().await;
            if let Some(mut sidecar) = procs.remove(&instance_key) {
                println!(
                    "[IMGateway] replacing stale sidecar for {} (pid={:?})",
                    instance_key,
                    sidecar.child.id()
                );
                let _ = sidecar.child.kill().await;
            }
        }
        {
            let mut statuses = self.statuses.lock().await;
            statuses.remove(&instance_key);
        }

        // Determine sidecar type and command
        let (sidecar_path, env_vars) = self.build_sidecar_command(config)?;

        // Spawn process
        //
        // ⭐⭐ v1.0.34 plan 096 W2 — **不要**用 `Command::new("node")`。
        //
        // 裸名字只靠 `PATH` 解析 ⇒ 打包版 .app 从 Finder 启动时继承的是
        // `PATH=/usr/bin:/bin:/usr/sbin:/sbin`，这条 PATH 上**根本没有 node**
        // （用户的 node 在 nvm 里）⇒ `spawn()` 直接 ENOENT：
        //   `Failed to spawn sidecar: No such file or directory (os error 2)`
        //
        // 桌面端**本来就自带** bun 运行时（Resources/embedded/agent-server/bin/bun），
        // 所以正确做法是像 agent-server 那样解析运行时，而不是假设用户装了 node。
        // 解析不到时把**全部候选路径**报出来（`os error 2` 用户无从下手）。
        let runtime = crate::js_runtime::resolve_js_runtime(self.resource_dir.as_deref())
            .ok_or_else(|| {
                crate::js_runtime::js_runtime_diagnostic(self.resource_dir.as_deref())
            })?;

        let mut cmd = Command::new(&runtime.bin);
        cmd.arg(&sidecar_path)
            .envs(&env_vars)
            // **v1.0.25 fix — stdin must be `Stdio::null()`** for the same
            // reason as services/embedded.rs: macOS spawns a console child
            // with the GUI parent's tty inherited on stdin; node sidecar
            // init polls the tty and can hang forever. The parent's
            // `child.wait()` then blocks and the Tauri `setup()` closure
            // never returns. Detach stdin/stdout/stderr here too.
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // **v1.0.25 fix — put the child in its own process group on Unix**.
        // Tokio's `Command` doesn't expose `process_group` directly; go
        // through `as_std_mut()` to apply the same flag used for the
        // agent-server spawns. This both (1) lets us kill the
        // whole group on app exit, and (2) on macOS detaches the bare
        // node binary from the GUI parent's process group, suppressing
        // the "exec" placeholder launchd would otherwise register in
        // the Dock.
        #[cfg(unix)]
        cmd.as_std_mut().process_group(0);

        println!("[IMGateway] Spawning sidecar: {} {} with envs: {:?}", runtime.bin, sidecar_path, env_vars.keys().collect::<Vec<_>>());

        let child = cmd.spawn().map_err(|e| {
            format!(
                "Failed to spawn sidecar (runtime={} [{}], entry={}): {}\n{}",
                runtime.bin,
                runtime.origin,
                sidecar_path,
                e,
                crate::js_runtime::js_runtime_diagnostic(self.resource_dir.as_deref())
            )
        })?;
        let pid = child.id();
        println!("[IMGateway] Sidecar spawned, pid={:?}", pid);
        let started_at = chrono::Utc::now().to_rfc3339();

        // Store process
        let sidecar = SidecarProcess {
            platform: platform.clone(),
            child,
            started_at: started_at.clone(),
        };

        {
            let mut procs = self.processes.lock().await;
            procs.insert(instance_key.clone(), sidecar);
        }

        // Set initial status
        let status = IMGatewayRuntimeStatus {
            platform: platform.clone(),
            status: "starting".to_string(),
            pid,
            started_at: Some(started_at),
            last_error: None,
            account_info: None,
            qr_url: None,
            login_status: None,
            account_id: account_id.clone(),
        };

        {
            let mut statuses = self.statuses.lock().await;
            statuses.insert(instance_key.clone(), status.clone());
        }

        // Emit status update
        let _ = app_handle.emit("im:gateway:status", &status);

        // Start log monitoring
        self.monitor_logs(app_handle.clone(), instance_key.clone(), pid).await;

        // Startup timeout: if the sidecar doesn't transition out of
        // `starting` within STARTUP_TIMEOUT_SECS (no im:login:status=
        // logged_in, no im:platform:ready, no im:incoming:message, AND
        // no im:platform:ready — the last two prove the IM platform
        // itself is reachable even when the module bus is down and no
        // inbound message has arrived yet), flip to `error` with a
        // hint about the most common root cause (IP 白名单). The check
        // is a no-op if the sidecar has already reached `running` /
        // `stopped` / `stopping` by then, so the happy path is
        // unaffected.
        //
        // IMPORTANT: we also `kill()` the sidecar process here. Without
        // that, the status reads "error" but the sidecar child keeps
        // running zombie in the background — and any reply events that
        // arrive later get processed by a sidecar that the UI thinks is
        // dead, leading to "⏳发送中" badges that never resolve.
        let timeout_procs = self.processes.clone();
        let timeout_statuses = self.statuses.clone();
        let timeout_app_handle = app_handle.clone();
        let timeout_key = instance_key.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(STARTUP_TIMEOUT_SECS)).await;

            // Phase 1: only act if the status is still `starting` AND
            // the sidecar has made zero progress (no login, no
            // announce, no inbound messages). If the sidecar has
            // proved it can talk to the IM platform via an incoming
            // message (which flips status to `running` in the
            // `im:incoming:message` branch), we let it keep living
            // even though the bus is down — the user can keep sending
            // messages and buffered replies drain when the bus recovers.
            let should_kill = {
                let guard = timeout_statuses.lock().await;
                guard
                    .get(&timeout_key)
                    .map(|st| st.status == "starting")
                    .unwrap_or(false)
            };
            if !should_kill {
                return;
            }

            // Phase 2: kill the sidecar process. monitor_logs's
            // "stdout/stderr ended" branch will then run, set status to
            // `error` (with our last_error hint), and emit. We DON'T set
            // status here to avoid racing with monitor_logs.
            {
                let mut procs_guard = timeout_procs.lock().await;
                if let Some(mut sidecar) = procs_guard.remove(&timeout_key) {
                    println!("[IMGateway] startup timeout for {} — killing sidecar pid={:?}", timeout_key, sidecar.child.id());
                    let _ = sidecar.child.kill().await;
                }
            }

            // Phase 3: write the user-facing hint into last_error so
            // the monitor_logs "process exited unexpectedly" branch can
            // see it and use it (otherwise it overwrites with the
            // generic "进程异常退出" message).
            {
                let mut guard = timeout_statuses.lock().await;
                if let Some(st) = guard.get_mut(&timeout_key) {
                    if st.status == "starting" {
                        st.last_error = Some(format!(
                            "启动超时：{} 秒内未收到登录成功事件，请检查 Bot ID / Secret / 可调用 IP 白名单",
                            STARTUP_TIMEOUT_SECS
                        ));
                        let _ = timeout_app_handle.emit("im:gateway:status", st.clone());
                    }
                }
            }
        });

        Ok(status)
    }

    /// Stop a gateway sidecar for a specific account+platform
    pub async fn stop_gateway(
        &self,
        app_handle: &tauri::AppHandle,
        platform: &str,
        account_id: &Option<String>,
    ) -> Result<(), String> {
        let instance_key = Self::instance_key(account_id, platform);
        // Flip to `stopping` BEFORE kill so the UI shows the intermediate
        // state (otherwise the user sees `running` → `stopped` in one
        // frame, which is indistinguishable from a crash).
        {
            let mut statuses = self.statuses.lock().await;
            if let Some(st) = statuses.get_mut(&instance_key) {
                st.status = "stopping".to_string();
                let _ = app_handle.emit("im:gateway:status", st.clone());
            }
        }

        let mut procs = self.processes.lock().await;
        if let Some(mut sidecar) = procs.remove(&instance_key) {
            let _ = sidecar.child.kill().await;
        }

        let mut statuses = self.statuses.lock().await;
        if let Some(st) = statuses.get_mut(&instance_key) {
            st.status = "stopped".to_string();
            st.pid = None;
            let _ = app_handle.emit("im:gateway:status", st.clone());
        }

        Ok(())
    }

    /// Get status for a specific account+platform
    pub async fn get_status(
        &self,
        platform: &str,
        account_id: &Option<String>,
    ) -> Option<IMGatewayRuntimeStatus> {
        let instance_key = Self::instance_key(account_id, platform);
        let statuses = self.statuses.lock().await;
        statuses.get(&instance_key).cloned()
    }

    /// List all gateway statuses
    pub async fn list_statuses(&self) -> Vec<IMGatewayRuntimeStatus> {
        let statuses = self.statuses.lock().await;
        statuses.values().cloned().collect()
    }

    /// Update status and emit event for a specific account+platform
    pub async fn update_status(
        &self,
        app_handle: &tauri::AppHandle,
        platform: &str,
        account_id: &Option<String>,
        updater: impl FnOnce(&mut IMGatewayRuntimeStatus),
    ) {
        let instance_key = Self::instance_key(account_id, platform);
        let mut statuses = self.statuses.lock().await;
        if let Some(st) = statuses.get_mut(&instance_key) {
            updater(st);
            let _ = app_handle.emit("im:gateway:status", st.clone());
        }
    }

    // ── Internal ──

    fn build_sidecar_command(
        &self,
        config: &IMGatewayConfig,
    ) -> Result<(String, HashMap<String, String>), String> {
        let platform = config.platform.as_str();
        let mut env = HashMap::new();

        // Common env
        env.insert("AIRI_URL".to_string(), "ws://127.0.0.1:18790/ws".to_string());
        let account_suffix = config
            .account_id
            .as_ref()
            .map(|id| format!("-{}", id))
            .unwrap_or_default();
        env.insert(
            "DAOCALW_MODULE_NAME".to_string(),
            format!("im-{}{}", platform, account_suffix),
        );
        env.insert("DAOCALW_PLATFORM".to_string(), platform.to_string());
        if let Some(ref account_id) = config.account_id {
            env.insert("DAOCALW_ACCOUNT_ID".to_string(), account_id.clone());
        }

        // Credentials as JSON
        let creds_json =
            serde_json::to_string(&config.credentials).map_err(|e| e.to_string())?;
        env.insert("DAOCALW_CONFIG".to_string(), creds_json);

        // Platform-specific env
        match platform {
            "wechat" => {
                // WeChat uses iLink Bot API via generic sidecar
                let sidecar_path = self.resolve_sidecar_path("im-gateway-generic")?;
                Ok((sidecar_path, env))
            }
            "dingtalk" | "feishu" | "popo" | "yunxin" | "wechat-work" | "qq" | "xiaomifeng"
            | "lobster-mail" | "telegram" | "discord" | "twitter" => {
                // Generic sidecar
                let sidecar_path = self.resolve_sidecar_path("im-gateway-generic")?;
                Ok((sidecar_path, env))
            }
            _ => Err(format!("Unsupported platform: {}", platform)),
        }
    }

    fn resolve_sidecar_path(&self, package_name: &str) -> Result<String, String> {
        self.resolve_sidecar_path_with(package_name, crate::js_runtime::prefer_resource_dir())
    }

    /// ⭐ v1.0.34 plan 096 W4 — `prefer_resource_dir` 决定「打包资源」与
    /// 「仓库树」的优先级。
    ///
    /// * release（`tauri build`）→ `resource_dir()` = `.app/Contents/Resources`
    ///   ⇒ 用打包资源 ✓；
    /// * debug（`tauri dev`）→ `resource_dir()` = **cargo target 目录**，
    ///   那是**构建残留**（实测 dev 副本比仓库里那份旧两个月）
    ///   ⇒ 必须用仓库树，否则 dev 跑的是陈旧 sidecar。
    ///
    /// 判据用仓库既有的 `cfg!(debug_assertions)`（见 `gateway_port.rs`）。
    fn resolve_sidecar_path_with(
        &self,
        package_name: &str,
        prefer_resource_dir: bool,
    ) -> Result<String, String> {
        // Search order (mirrors `services/embedded.rs::find_manifest_path`):
        //   1. `<resource_dir>/sidecars/<name>/dist/<entry>`
        //      — production .app/Contents/Resources/. The bundler copies
        //      `apps/desktop/src-tauri/resources/sidecars/<name>/` here
        //      per `tauri.conf.json::bundle.resources`. `beforeBuildCommand`
        //      mirrors `packages/<name>/dist/` into
        //      `apps/desktop/src-tauri/resources/sidecars/<name>/dist/`,
        //      so the SAME relative path works in both dev and production.
        //      We use `sidecars/` (not `embedded/`) to keep this namespace
        //      separate from the bun-runtime `embedded/` services that
        //      `setup-embedded-services.cjs` scans (which requires a
        //      `manifest.json` per directory).
        //   2. Walk up from `cwd` looking for
        //      `<ancestor>/packages/<name>/dist/<entry>` and
        //      `<ancestor>/node_modules/@clawdao/<name>/dist/<entry>`.
        //      This is the dev fallback: `tauri dev` runs the binary
        //      from `apps/desktop/src-tauri/`, where cwd has no
        //      `packages/` of its own but the repo root does.
        //   3. Walk up from the running exe's parent directory — handles
        //      `cargo run --bin clawdao` from anywhere in the tree.
        let mut candidates: Vec<String> = Vec::new();

        // ⭐⭐ v1.0.34 plan 096 W3 — 入口优先用**自包含 bundle**。
        //
        // 生产 .app 的 `Resources/sidecars/<name>/` 里**只有 dist/**，
        // 全 app 范围没有任何 node_modules ⇒ tsc 产物（`dist/index.js`，
        // 裸 `import 'ws'` / `'express'`）在运行期必然
        // `ERR_MODULE_NOT_FOUND`。
        //
        // `dist/bundle.mjs` 是 esbuild 打出来的**零外部依赖**产物
        // （构建期自证：适配器全进包 + 无非内置 external import）。
        // `dist/index.js` 保留为兜底（dev 树里 bundle 还没生成时）。
        const ENTRIES: [&str; 2] = ["bundle.mjs", "index.js"];

        // ── 1. resource_dir (production) ──────────────────────────────
        if prefer_resource_dir {
            if let Some(ref rd) = self.resource_dir {
                for entry in ENTRIES {
                    candidates.push(
                        rd.join("sidecars")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
            }
        }

        // ── 2. cwd walk (dev) ──────────────────────────────────────────
        if let Ok(cwd) = std::env::current_dir() {
            let mut probe: Option<&std::path::Path> = Some(cwd.as_path());
            while let Some(dir) = probe {
                // ⭐ v1.0.39 跨平台口径（§13）：不再 `format!("{}/...")` 硬拼 `/`
                //   —— Windows 的 `dir` 是 `C:\...` ⇒ 混合串。用 PathBuf::join。
                for entry in ENTRIES {
                    candidates.push(
                        dir.join("packages")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                    candidates.push(
                        dir.join("node_modules")
                            .join("@clawdao")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
                probe = dir.parent();
            }
        }

        // ── 3. exe parent walk (cargo run from anywhere) ──────────────
        if let Some(exe) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        {
            let mut probe: Option<&std::path::Path> = Some(exe.as_path());
            while let Some(dir) = probe {
                // ⭐ v1.0.39 跨平台口径（§13）：不再 `format!("{}/...")` 硬拼 `/`
                //   —— Windows 的 `dir` 是 `C:\...` ⇒ 混合串。用 PathBuf::join。
                for entry in ENTRIES {
                    candidates.push(
                        dir.join("packages")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                    candidates.push(
                        dir.join("node_modules")
                            .join("@clawdao")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
                probe = dir.parent();
            }
        }

        // ── 4. resource_dir 最后兜底 ─────────────────────────────────
        // dev 模式下 resource_dir = cargo target 目录（构建残留）⇒ 放最后。
        if !prefer_resource_dir {
            if let Some(ref rd) = self.resource_dir {
                for entry in ENTRIES {
                    candidates.push(
                        rd.join("sidecars")
                            .join(package_name)
                            .join("dist")
                            .join(entry)
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
            }
        }

        for path in &candidates {
            if std::path::Path::new(path).exists() {
                return Ok(path.clone());
            }
        }

        Err(format!(
            "Sidecar not found for {}. Tried: {:?}",
            package_name, candidates
        ))
    }

    async fn monitor_logs(
        &self,
        app_handle: tauri::AppHandle,
        platform: String,
        pid: Option<u32>,
    ) {
        let procs = self.processes.clone();
        let statuses = self.statuses.clone();

        tokio::spawn(async move {
            println!("[IMGateway] monitor_logs started for {}", platform);

            // Get stdout/stderr handles
            let (stdout, stderr) = {
                let mut procs_guard = procs.lock().await;
                if let Some(sidecar) = procs_guard.get_mut(&platform) {
                    let out = sidecar.child.stdout.take();
                    let err = sidecar.child.stderr.take();
                    println!("[IMGateway] stdout={:?} stderr={:?}", out.is_some(), err.is_some());
                    (out, err)
                } else {
                    println!("[IMGateway] No sidecar process found for {}", platform);
                    return;
                }
            };

            // Monitor stdout and stderr concurrently
            let stdout_task = async {
                if let Some(stdout) = stdout {
                    let reader = BufReader::new(stdout);
                    let mut lines = reader.lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        println!("[im-gateway-{}-stdout] {}", platform, line);
                        Self::parse_and_emit_log(&app_handle, &platform, &line, &statuses).await;
                    }
                    println!("[IMGateway] stdout stream ended for {}", platform);
                }
            };

            let stderr_task = async {
                if let Some(stderr) = stderr {
                    let reader = BufReader::new(stderr);
                    let mut lines = reader.lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        eprintln!("[im-gateway-{}-stderr] {}", platform, line);
                        // Ponytail: forward stderr to React devtools so users
                        // running the packaged `.app` (no terminal) see the
                        // real cause of a sidecar crash instead of the
                        // generic "请查看终端日志" hint.
                        let _ = app_handle.emit(
                            "im:gateway:log",
                            serde_json::json!({
                                "platform": platform,
                                "level": "stderr",
                                "message": line,
                            }),
                        );
                    }
                    println!("[IMGateway] stderr stream ended for {}", platform);
                }
            };

            tokio::join!(stdout_task, stderr_task);

            // Process exited
            println!("[IMGateway] Sidecar process exited for {}", platform);

            // ⭐ plan 098 W3 —— 防止**旧进程的 monitor 覆盖新进程**。
            //   start_gateway 现在会对 error/stopped 的实例先 kill + 重新
            //   spawn；旧 monitor 随后才读到 EOF，如果无脑写 status / remove
            //   进程表，就会把刚起来的新实例标成 error 甚至 kill_on_drop。
            //   ⇒ 只有当映射里还是**我这个 pid** 时才收尾。
            let still_current = {
                let procs_guard = procs.lock().await;
                procs_guard
                    .get(&platform)
                    .map(|sidecar| sidecar.child.id() == pid)
                    .unwrap_or(false)
            };
            if !still_current {
                println!(
                    "[IMGateway] ignoring exit from stale monitor for {} (pid={:?})",
                    platform, pid
                );
                return;
            }

            let mut statuses_guard = statuses.lock().await;
            if let Some(st) = statuses_guard.get_mut(&platform) {
                // Distinguish user-initiated stop (`stopping` was set by
                // stop_gateway) from an unexpected crash. If the sidecar
                // was supposed to be running and the process died on its
                // own, surface the exit as `error` with a hint so the
                // user knows to check stderr / look at the sidecar logs.
                if st.status == "stopping" {
                    st.status = "stopped".to_string();
                } else {
                    st.status = "error".to_string();
                    if st.last_error.is_none() {
                        st.last_error = Some(
                            "Sidecar 进程异常退出，请查看终端日志 / stderr 输出来定位原因".to_string(),
                        );
                    }
                }
                st.pid = None;
                let _ = app_handle.emit("im:gateway:status", st.clone());
            }
            drop(statuses_guard);

            // 二次确认：期间可能已经有新实例接管了同一个 key。
            let mut procs_guard = procs.lock().await;
            let same = procs_guard
                .get(&platform)
                .map(|sidecar| sidecar.child.id() == pid)
                .unwrap_or(false);
            if same {
                procs_guard.remove(&platform);
            }
        });
    }

    async fn parse_and_emit_log(
        app_handle: &tauri::AppHandle,
        platform: &str,
        line: &str,
        statuses: &Arc<Mutex<HashMap<String, IMGatewayRuntimeStatus>>>,
    ) {
        // Try to find a JSON object in the line (handles both pure JSON and log-prefixed lines)
        let json_str = if line.starts_with('{') {
            line
        } else if let Some(start) = line.find('{') {
            &line[start..]
        } else {
            return; // Not a JSON line, skip
        };

        println!("[IMGateway] Parsing JSON from line: {}", json_str.chars().take(100).collect::<String>());

        // Try to parse as JSON event
        let mut event: serde_json::Value = match serde_json::from_str(json_str) {
            Ok(v) => v,
            Err(_) => return, // Not valid JSON, skip
        };

        let event_type = match event.get("type").and_then(|v| v.as_str()) {
            Some(t) => t,
            None => return,
        };

        match event_type {
            "im:qr:status" => {
                if let Some(data) = event.get("data") {
                    let mut statuses_guard = statuses.lock().await;
                    if let Some(st) = statuses_guard.get_mut(platform) {
                        st.qr_url = data.get("qrUrl").and_then(|v| v.as_str()).map(|s| s.to_string());
                        st.login_status = data.get("status").and_then(|v| v.as_str()).map(|s| s.to_string());
                        let _ = app_handle.emit("im:gateway:status", st.clone());
                    }
                }
            }
            "im:login:status" => {
                if let Some(data) = event.get("data") {
                    let mut statuses_guard = statuses.lock().await;
                    if let Some(st) = statuses_guard.get_mut(platform) {
                        st.login_status = data.get("status").and_then(|v| v.as_str()).map(|s| s.to_string());
                        if let Some(name) = data.get("accountName").and_then(|v| v.as_str()) {
                            st.account_info = Some(serde_json::json!({ "accountName": name }));
                        }
                        if data.get("status").and_then(|v| v.as_str()) == Some("logged_in") {
                            st.status = "running".to_string();
                        }
                        let _ = app_handle.emit("im:gateway:status", st.clone());
                    }
                }
            }
            "im:incoming:message" => {
                // Inject account_id into the event data so the frontend can
                // distinguish messages from different employees on the same platform.
                let account_id = {
                    let statuses_guard = statuses.lock().await;
                    statuses_guard.get(platform).and_then(|st| st.account_id.clone())
                };
                if let Some(data) = event.get_mut("data") {
                    if let Some(obj) = data.as_object_mut() {
                        if let Some(id) = account_id {
                            obj.insert("accountId".to_string(), serde_json::Value::String(id));
                        }
                    }
                }

                // Flip status from `starting` → `running` when the sidecar
                // receives its first IM message — even if the module bus
                // (`im:login:status=logged_in` / `im:platform:ready`) is
                // unreachable, receiving an IM message proves the sidecar
                // has a real connection to the platform and should NOT
                // be killed by the STARTUP_TIMEOUT_SECS watchdog.
                //
                // Without this, the bus being down (very common in dev /
                // packaged builds) caused the 30 s watchdog to kill the
                // sidecar just because no `logged_in` event arrived —
                // even though the sidecar could perfectly well receive
                // (and send, once the bus recovers) IM messages. The user
                // saw "Sidecar 进程异常退出" + ×失败 badges despite
                // Feishu/WeChat being fully functional.
                {
                    let mut statuses_guard = statuses.lock().await;
                    if let Some(st) = statuses_guard.get_mut(platform) {
                        if st.status == "starting" {
                            st.status = "running".to_string();
                            let _ = app_handle.emit("im:gateway:status", st.clone());
                        }
                    }
                }

                let _ = app_handle.emit("im:incoming:message", event);
            }
            "module:announce" => {
                // ⭐ plan 098 W3 —— bus announce ≠ 平台登录成功。
                //   旧实现把 starting 直接翻成 running ⇒ 扫码后的
                //   「已启动」是假的（适配器可能还没连上，凭证也可能错）。
                //   真实信号是适配器 ready 后的 `im:platform:ready`
                //   （Feishu 现在等 onReady 才返回），或收到第一条入站消息。
                println!(
                    "[IMGateway] module:announce received for {}; waiting for platform ready",
                    platform
                );
            }
            "im:platform:ready" => {
                // v1.0.31 — flip status from `starting` → `running` when
                // the sidecar has proved it can talk to the IM platform,
                // regardless of the module bus availability. This catches the
                // case the `im:incoming:message` branch missed: sidecars
                // that connect to the IM platform (Feishu WS handshake
                // done / WeChat Work WS handshake done) but sit idle
                // because no inbound message has arrived within
                // STARTUP_TIMEOUT_SECS (e.g. the user hasn't sent one
                // yet, or the module bus is down and we're waiting for it).
                //
                // Without this, the 30 s watchdog killed perfectly
                // healthy sidecars (subscription acknowledged, WS
                // heartbeat active, just no inbound traffic) whenever
                // the module bus was unreachable — even though `im:login:
                // status=logged_in` would have flipped to `running` in
                // the happy path.
                let mut statuses_guard = statuses.lock().await;
                if let Some(st) = statuses_guard.get_mut(platform) {
                    if st.status == "starting" {
                        st.status = "running".to_string();
                        let _ = app_handle.emit("im:gateway:status", st.clone());
                    }
                }
            }
            "im:reply:status" => {
                // Forward reply status events to the frontend for debugging
                let _ = app_handle.emit("im:reply:status", event);
            }
            "im:gateway:auth_error" => {
                // v1.0.29 — the sidecar detected an auth/protocol error
                // from the IM provider (e.g. WeChat Work errcode=853000
                // "invalid bot_id or secret"). Surface it as a status
                // update with last_error so the IM settings panel shows
                // the real reason — previously only the generic
                // "启动超时" hint was visible.
                if let Some(data) = event.get("data") {
                    let errcode = data.get("errcode").and_then(|v| v.as_i64()).unwrap_or(0);
                    let errmsg = data.get("errmsg").and_then(|v| v.as_str()).unwrap_or("未知鉴权错误");
                    let status_label = if errcode != 0 { format!("errcode={}", errcode) } else { String::new() };
                    let detail = if status_label.is_empty() { errmsg.to_string() } else { format!("{} {}", status_label, errmsg) };
                    let mut statuses_guard = statuses.lock().await;
                    if let Some(st) = statuses_guard.get_mut(platform) {
                        st.status = "error".to_string();
                        st.last_error = Some(format!("鉴权失败：{}", detail));
                        let _ = app_handle.emit("im:gateway:status", st.clone());
                        println!("[IMGateway] auth_error for {}: {}", platform, detail);
                    }
                }
            }
            _ => {}
        }
    }
}

// ── Tests ──
//
// `resolve_sidecar_path` is the only failure surface for the
// "Sidecar not found for im-gateway-generic" error users hit when
// starting the IM Gateway. These two tests pin the two paths:
//
//   1. dev — no `resource_dir` passed, manager falls back to walking
//      up from `cwd` looking for `<ancestor>/packages/<name>/dist/index.js`.
//      `tauri dev` runs the binary from `apps/desktop/src-tauri/` (cargo
//      target dir) so the walk has to reach the repo root.
//
//   2. production — `resource_dir` is set, the manager's **first** candidate
//      is `<resource_dir>/sidecars/<name>/dist/index.js`, which the Tauri
//      bundler populates from `bundle.resources` in `tauri.conf.json`.
//      `beforeBuildCommand` mirrors `packages/<name>/dist/` into
//      `src-tauri/resources/sidecars/<name>/` first, so the test exercises
//      the same shape the .app uses at runtime.

#[cfg(test)]
mod tests {
    use super::*;

    /// plan 098 W3 follow-up —— 孤儿清理判据：只杀 IM sidecar，且只杀
    /// 父进程已不在的；另一个正在运行的 ClawDao 实例的 sidecar 必须放过。
    #[cfg(unix)]
    #[test]
    fn reaps_only_orphaned_im_sidecars() {
        let cmd = "/Applications/ClawDao.app/Contents/Resources/embedded/agent-server/bin/bun /Applications/ClawDao.app/Contents/Resources/sidecars/im-gateway-generic/dist/bundle.mjs";
        assert!(should_reap_orphan_sidecar(cmd, false));
        assert!(!should_reap_orphan_sidecar(cmd, true));
        assert!(!should_reap_orphan_sidecar("/usr/bin/something-else", false));
    }

    /// Dev case: `IMGatewayManager::new()` is what `lib.rs` used to call
    /// before the resource_dir fix. From any cwd inside the repo, the
    /// walk should locate the yarn workspace package's bundled entry.
    ///
    /// ⭐ v1.0.34 plan 096 W3 — 入口可以是 `dist/bundle.mjs`（自包含
    /// bundle，**首选**）或 `dist/index.js`（tsc 产物，兜底）。
    #[test]
    fn resolve_sidecar_path_walks_up_cwd_in_dev() {
        let mgr = IMGatewayManager::new();
        // dev 形态（prefer_resource_dir = false）：走仓库树，
        // 不用 cargo target 目录里的构建残留。
        let path = mgr
            .resolve_sidecar_path_with("im-gateway-generic", false)
            .expect("resolve_sidecar_path should find im-gateway-generic from repo cwd");
        let p = std::path::PathBuf::from(&path);
        let s = p.to_string_lossy().replace('\\', "/");
        assert!(
            s.contains("packages/im-gateway-generic/dist/"),
            "expected fallback to repo packages/, got: {}",
            p.display()
        );
        assert!(
            s.ends_with("/dist/bundle.mjs") || s.ends_with("/dist/index.js"),
            "expected a known sidecar entry (bundle.mjs | index.js), got: {}",
            p.display()
        );
        assert!(p.exists(), "sidecar path does not exist: {}", p.display());
    }

    /// ⭐ v1.0.34 plan 096 W3 — **自包含 bundle 必须排在 tsc 产物前面**。
    ///
    /// 回归的是这条真实事故链：生产 .app 里没有 node_modules ⇒ 选到
    /// `dist/index.js`（裸 `import 'ws'`）必然运行期 ERR_MODULE_NOT_FOUND。
    #[test]
    fn resolve_sidecar_path_prefers_self_contained_bundle() {
        let tmp = std::env::temp_dir().join("clawdao-test-sidecar-bundle");
        let dist = tmp.join("sidecars").join("im-gateway-generic").join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("bundle.mjs"), "// self-contained\n").unwrap();
        std::fs::write(dist.join("index.js"), "// tsc output\n").unwrap();

        let mgr = IMGatewayManager::with_resource_dir(Some(tmp.clone()));
        let path = mgr
            .resolve_sidecar_path_with("im-gateway-generic", true)
            .expect("resolve_sidecar_path should succeed with resource_dir set");

        assert!(
            path.ends_with("bundle.mjs"),
            "expected the self-contained bundle to win, got: {}",
            path
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Production case: `IMGatewayManager::with_resource_dir(Some(...))`
    /// is what `lib.rs` calls after the fix. The first candidate must be
    /// the resource_dir path, even when cwd is something the dev walk
    /// would not have reached (we simulate a packaged-build cwd of `/`).
    /// We also seed a fake `packages/im-gateway-generic/dist/index.js`
    /// in `/tmp` to make sure the **resource_dir** path is what's chosen,
    /// not the cwd walk — i.e. the priority order is correct.
    #[test]
    fn resolve_sidecar_path_prefers_resource_dir_when_provided() {
        // Build a fake resource_dir tree that mirrors the bundler output.
        let tmp = std::env::temp_dir().join("clawdao-test-resource-dir");
        let sidecar_dir = tmp.join("sidecars").join("im-gateway-generic").join("dist");
        std::fs::create_dir_all(&sidecar_dir).unwrap();
        let bundled_index = sidecar_dir.join("index.js");
        std::fs::write(&bundled_index, "// fake sidecar for unit test\n").unwrap();

        // Make sure the cwd-walk fallback WOULD find the real package
        // (we know it does from the dev test above), so this test is
        // specifically about which candidate wins the priority race.
        let mgr = IMGatewayManager::with_resource_dir(Some(tmp.clone()));
        // 生产形态（prefer_resource_dir = true）：打包资源优先。
        // ⚠️ 不能用 `resolve_sidecar_path` —— 那是**按构建 profile** 选择的
        //    （debug 构建 ⇒ 仓库树优先，见 plan 096 W4）。
        let path = mgr
            .resolve_sidecar_path_with("im-gateway-generic", true)
            .expect("resolve_sidecar_path should succeed with resource_dir set");

        assert_eq!(
            std::path::PathBuf::from(&path).canonicalize().ok(),
            bundled_index.canonicalize().ok(),
            "expected resource_dir candidate, got: {}",
            path
        );

        // Cleanup so repeated test runs stay hermetic.
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
