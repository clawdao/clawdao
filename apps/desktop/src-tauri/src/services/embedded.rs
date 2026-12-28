//! services/embedded.rs — manifest-driven embedded-service launcher.
//!
//! Replaces the spawn + healthcheck logic that used to live in
//! `commands::gateway::GatewayService`.
//! A single `AgentServerService` now owns:
//!
//!   - reading the bundled `manifest.json` from `resource_dir/embedded/<name>/`
//!   - resolving the host-appropriate `bin/` path from
//!     `manifest.platforms.<os>.bin`
//!   - resolving the entry script (`manifest.entry`)
//!   - resolving the runtime (`manifest.runtime` — Bun today)
//!   - spawning the child process with the env vars the sidecar expects
//!     (`PORT`, `HOSTNAME`, `PI_GATEWAY_TOKEN`, ...) — ⚠️ P0-4：**LLM API keys
//!     不再走 spawn env**（会进 `/proc/<pid>/environ` 并被 Pi 的 shell 工具
//!     拷给 agent 的子进程）⇒ 改为写 0600 的 service env 文件，由 sidecar
//!     `loadServiceScopedEnv()` 启动时读进内存。继承的父进程 env 也只透传非敏感项。
//!   - waiting for the health-check endpoint (`manifest.healthcheck.path`)
//!     on `manifest.ports.default` to come up
//!   - persisting the auth token across restarts
//!
//! Back-compat: the public API mirrors the old
//! `GatewayService::start/stop/get_status/get_token` so the existing
//! renderer-side `gatewayService.ts` and the existing Tauri command
//! surface (`gateway_start` etc.) keep working unchanged.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use serde::{Deserialize, Serialize};

use crate::core::paths::clawdao_config_home;
use super::service_loader::{discover_bundled_services, ServiceManifest, ServiceRuntime};

// CREATE_NO_WINDOW (0x08000000) — on Windows, when a GUI process
// (clawdao.exe) spawns a console-subsystem child (bun.exe), Windows
// normally pops a new console window to host the child's stdout/stderr.
// The previous `Stdio::inherit()` on the child's stdout made the parent
// *want* the child to write to the parent's console, which Windows
// satisfies by creating a new one. Setting CREATE_NO_WINDOW tells the
// kernel "this child is fully detached from any console" and the
// spurious window disappears. The 0x08000000 constant is the
// documented value from Win32's CreateProcessW; rust std's
// `CommandExt::creation_flags` consumes it directly.
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Hostname the renderer is told to hit. Always loopback so the
/// renderer's CSP (`http://127.0.0.1:*` in `tauri.conf.json`) can
/// connect — Tauri's `connect-src` whitelist does NOT cover
/// `0.0.0.0` (the sidecar's bind interface) so we cannot pass that
/// through. The sidecar itself can still bind on `0.0.0.0` for LAN
/// access via `manifest.env.HOSTNAME`; only the URL we report back to
/// the renderer is forced to loopback.
const RENDERER_HOSTNAME: &str = "127.0.0.1";

/// Startup log directory for embedded services startup attempts.
/// Files are written to `<clawdao_config_home>/logs/<service-name>-startup.log`.
const STARTUP_LOG_DIR: &str = "logs";

// ── types (renderer-facing) ────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ServiceStatus {
    Stopped,
    Starting,
    Running,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub name: String,
    pub version: String,
    pub status: ServiceStatus,
    pub port: u16,
    pub hostname: String,
    pub pid: Option<u32>,
    pub token: Option<String>,
    pub started_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStartResult {
    pub success: bool,
    pub info: Option<ServiceInfo>,
    pub error: Option<String>,
}

// ── service ────────────────────────────────────────────────────────────

/// Single-service lifecycle owner.
///
/// One instance per embedded service. Currently `AgentServerService` is
/// the only embedded service (the openclaw-runtime on port 18790 stays
/// a separate `ServerRuntimeService` — different runtime, different
/// responsibility). Future `vision-worker`, `ocr-worker` etc. will
/// either share this struct or grow typed wrappers around it.
pub struct AgentServerService {
    name: String,
    /// Path of the `manifest.json` this service was built from. None
    /// means "not yet loaded".
    manifest_path: Mutex<Option<PathBuf>>,
    process: Mutex<Option<Child>>,
    info: Mutex<ServiceInfo>,
    /// Persistent auth token. Survives Tauri restarts on disk.
    token: Mutex<Option<String>>,
    /// Prevents concurrent `bun install` attempts across parallel
    /// `start()` callers.
    installing: AtomicBool,
    /// Counts consecutive failed `start()` attempts so we can give up
    /// after N retries instead of recursing forever (which used to
    /// block Tauri `setup()` and prevented the main window from
    /// appearing — the "exec 窗口" symptom on `yarn dev:desktop`).
    /// Reset on successful start.
    start_attempts: AtomicUsize,
    /// ⭐ v1.0.33 fix-33 —— **start 的并发锁**。
    ///
    /// 为什么要它：现在有**两个**调用方会调 `start()` ——
    ///   ① Tauri `setup()` 的后台自动启动线程（3 次重试）；
    ///   ② 渲染层的**启动闸门**（`packages/web/src/onboarding/serviceGate.ts`），
    ///      它在「状态明确是 stopped/error 且过了宽限期」时也会主动拉起一次。
    ///
    /// ⚠️ 没有这把锁 ⇒ 两次 `start()` 并发 ⇒ **可能 spawn 两个子进程**
    ///   ⇒ 第二个抢不到端口 ⇒ 健康检查失败 ⇒ 它把 `info.status` 写成
    ///   `Error` ⇒ **覆盖掉**第一个已经 `Running` 的状态
    ///   ⇒ 前端的启动闸门永远等不到 ready（界面卡在欢迎页）。
    ///
    /// ⇒ 加锁后：两次 start **串行** ⇒ 后到的那次在锁内看到
    ///   `process.is_some()` ⇒ 走「already running, reusing」分支
    ///   ⇒ 直接复用，**不会双开**。
    ///
    /// ⚠️ 锁**不可重入** ⇒ `start()` 的递归重试必须走 `start_locked()`
    ///   （不重新拿锁），否则自己把自己锁死。
    start_lock: Mutex<()>,
    /// ⭐ sidecar 的「运行阶段」，给 stdio 转发线程判断「输出流关闭」是不是**意外退出**：
    ///   `0` = 未运行、`1` = 运行中、`2` = 我方主动停止（`stop()` / 退出时的 Drop）。
    lifecycle: std::sync::Arc<std::sync::atomic::AtomicU8>,
}

/// Drop guard: kill the child process on exit so it doesn't become orphaned.
/// This is the safety net — covers window close, tray quit, crash, etc.
impl Drop for AgentServerService {
    fn drop(&mut self) {
        // 退出时杀子进程是预期行为 ⇒ 别让转发线程把它记成「意外退出」。
        self.lifecycle.store(2, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut process_lock) = self.process.try_lock() {
            if let Some(mut child) = process_lock.take() {
                eprintln!("[services::{}] Drop: killing child pid={}", self.name, child.id());
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

// ---------------------------------------------------------------------------
// plan 076：dev/release 运行时统一为 bun ⇒ 下面两个 node 专用的辅助函数
// (`which_node` / `strip_extended_length_prefix`) 随之删除。
//
// 它们只服务于「dev 走系统 node」那条已废止的路径：
//   - `which_node`：找 PATH 上的 node
//   - `strip_extended_length_prefix`：剥 Windows 的 `\\?\` 前缀
//     （node 的 CJS loader 遇到带该前缀的路径会 `lstat 'C:'` 报 EISDIR）
//
// 留着它们就是「两套实现并存」的残留 —— 每次有人读到都会以为
// 还有一条 node 运行时路径。删除即真相。
// ---------------------------------------------------------------------------

impl AgentServerService {
    /// Construct a new service, locating `manifest.json` under one of:
    ///
    ///   1. `<resource_dir>/embedded/<name>/manifest.json` — production
    ///      case. `tauri::path::resource_dir()` returns the .app's
    ///      `Contents/Resources/` in packaged builds, where the bundler
    ///      has copied `resources/embedded/` per `tauri.conf.json`'s
    ///      `bundle.resources` mapping.
    ///   2. Dev-mode walk-up from `cwd` and the running exe's parent,
    ///      looking for `<ancestor>/apps/desktop/src-tauri/resources/embedded/<name>/manifest.json`.
    ///      `tauri dev` runs the binary from `target/debug/`, where
    ///      `resource_dir()` points at the cargo target — not at the
    ///      repo's `src-tauri/resources/`. We have to walk the tree
    ///      ourselves, exactly like the original
    ///      `commands::gateway::find_sidecar_path` Strategy 4.
    ///   3. `None` — caller will surface "manifest.json not found" at
    ///      `start()` time. The error message names every path we tried.
    pub fn from_resource_dir(name: &str, resource_dir: Option<&Path>) -> Self {
        let manifest_path = find_manifest_path(name, resource_dir);
        // ⭐⭐⭐ v1.0.34 fix-54 —— **token 在构造期就落位**（不再等 `start()`）。
        //
        //   ## 为什么
        //
        //   `gateway_get_token` 是渲染层取 gateway 凭据的**唯一**通道
        //   （原生 IPC；HTTP 那条路由过 authMiddleware ⇒ 自依赖 ⇒ 不可用）。
        //
        //   以前 token 只在 `start()` 里落位 ⇒ **sidecar 还没起来的那段时间**，
        //   这条命令返回 `Ok(None)` ⇒ 渲染层拿到的是「没有 token」而不是「还没好」
        //   ⇒ 它要么裸奔（401），要么把「原生 IPC 不可用」记成永久状态。
        //
        //   ⇒ 构造期就落位 ⇒ `gateway_get_token` **从第一秒起**就有答案，
        //     而且**和 sidecar 真正用的那一份是同一个**（`start()` 里
        //     `get_or_create_token()` 会命中缓存，不会再生成新的）。
        //
        //   ⚠️ 副作用（可接受）：即使 sidecar 从没启动过，
        //     `~/.clawdao/services/<name>.token` 也会存在 —— 它就是**这个实例的
        //     身份**，跨重启稳定（`stop()` 会删它，见下）。
        let token = resolve_or_create_token(name);
        Self {
            name: name.to_string(),
            manifest_path: Mutex::new(manifest_path),
            process: Mutex::new(None),
            info: Mutex::new(ServiceInfo {
                name: name.to_string(),
                version: "0.0.0".to_string(),
                status: ServiceStatus::Stopped,
                // ⭐ v1.0.33：占位值 —— dev 构建是**开发端口**，release 是生产端口。
                //   真正的端口在 `start()` 里按 manifest 的 `ports` 解析
                //   （见 `crate::gateway_port::resolve_gateway_port`）。
                port: crate::gateway_port::build_default_port(),
                hostname: "127.0.0.1".to_string(),
                pid: None,
                token: Some(token.clone()),
                started_at: None,
                error: None,
            }),
            token: Mutex::new(Some(token)),
            installing: AtomicBool::new(false),
            start_attempts: AtomicUsize::new(0),
            start_lock: Mutex::new(()),
            lifecycle: std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0)),
        }
    }

    /// Read the on-disk manifest into a `ServiceManifest`. Returns
    /// `None` if no manifest was found at construct time, in which case
    /// the service was created in a "no-op" state (used by the shim).
    pub fn load_manifest(&self) -> Option<ServiceManifest> {
        let path = self.manifest_path.lock().unwrap().clone()?;
        super::service_loader::load_manifest_from_file(&path, true).ok()
    }


    /// Re-discover manifest at runtime (supports dev-mode path fallback).
    ///
    /// Called from `start()` when `load_manifest()` returns `None` at the
    /// first attempt — allows the service to recover if the resource dir
    /// was not available at construct time (dev mode: `resource_dir()` points
    /// at `target/debug/` without the bundled resources, and the cwd/exe
    /// walk-up fallback in `find_manifest_path` might also fail during early
    /// init only to succeed later).
    fn retry_load_manifest(&self, resource_dir: Option<&Path>) -> Option<ServiceManifest> {
        let path = find_manifest_path(&self.name, resource_dir)?;
        let result = super::service_loader::load_manifest_from_file(&path, true).ok();
        if result.is_some() {
            if let Ok(mut stored) = self.manifest_path.lock() {
                *stored = Some(path);
            }
        }
        result
    }

    /// Generate or retrieve the persisted auth token.
    fn get_or_create_token(&self) -> String {
        let mut token_guard = self.token.lock().unwrap();
        if let Some(t) = token_guard.as_ref() {
            return t.clone();
        }
        let token = resolve_or_create_token(&self.name);
        *token_guard = Some(token.clone());
        token
    }
    /// Resolve the (binary, entry) pair used to spawn the sidecar.
    ///
    /// ⭐⭐ v1.0.33 plan 076：**dev 与 release 同 runtime（一律 bun）**。
    ///
    /// 历史上 dev 走的是「系统 node + `bin/launcher.node.js`」，理由是
    /// macOS 15+ 对未公证的 bun 做 `com.apple.provenance` 在线 attestation，
    /// GUI 进程 fork+exec 时没有 UI 承接，子进程会卡在 `posix_spawn`。
    /// 这条 override 已**删除**，三个理由（每条都有实测证据）：
    ///
    /// 1. **sidecar 本来就是 Bun 应用**，不是"顺便能在 node 上跑"：
    ///    源码用了 `Bun.serve`（12 处）、`Bun.spawn`（9 处）、`Bun.file`
    ///    （3 处）与 `import.meta.dir`。要在 node 上跑就得**长期 shim**
    ///    这些 API ⇒ 两套运行时、两份行为，**每次新增 Bun API 都会再炸一次**。
    /// 2. **node bundle 从来没成功过**。`src/server/launcher.ts` 的
    ///    `isLauncherEntry()` 守卫用 `require('node:fs')`；esbuild 打成
    ///    ESM 后 `require` 在 node 的 ESM 里必然抛
    ///    `Dynamic require of "node:fs" is not supported` ⇒ 守卫恒返回
    ///    false ⇒ `main()` 从不执行 ⇒ **进程静默退出 0**。
    ///    自 `5864b121`（plan 076 W4 引入该守卫）起即如此；实测三次
    ///    `yarn dev:desktop` 全部落到
    ///    `agent-server failed health check (127.0.0.1:5291) within 15s`。
    /// 3. **Gatekeeper 那个顾虑已被 ad-hoc 签名化解**：setup 脚本给
    ///    `bin/bun` 做 ad-hoc 签名（见 setup-embedded-services.cjs），
    ///    且 release 的 `.app`（**GUI 上下文**）用同一个捆绑 bun 起 sidecar
    ///    实测成功（agent-server.log 里 `Bun.serve bound` + `Ready.`）。
    ///    ⇒ 既然发布形态早就接受了 bun，dev 再单开一条 node 路径
    ///    只会制造"两套实现并存"的分裂。
    ///
    /// ⇒ dev / release / npm 包三种形态现在**共用同一条运行时**：
    /// npm 包直接跑 `src/`（bun 原生跑 TS），Tauri 两种形态跑
    /// `bin/launcher.js`（`bun build --target bun` 出来的自包含 bundle）。
    fn resolve_runtime_paths(
        manifest_root: &Path,
        manifest_entry: Option<&String>,
        bun_bin: &Path,
    ) -> (PathBuf, PathBuf) {
        let entry = manifest_entry
            .map(|rel| manifest_root.join(rel))
            .unwrap_or_else(|| manifest_root.join("bin/launcher.js"));
        (bun_bin.to_path_buf(), entry)
    }

    /// Legacy thin wrapper. Kept so old call sites keep compiling;
    /// the actual binary used at spawn time now flows through
    /// `resolve_runtime_paths` (which prefers `node` in dev).
    #[allow(dead_code)]
    fn resolve_bun_path(bin_path: &Path) -> PathBuf {
        bin_path.to_path_buf()
    }




/// Write a structured startup log entry to `~/.clawdao/logs/<service-name>-startup.log`.
///
/// The Rust `eprintln!` output is often swallowed or truncated by Tauri's
/// stdio redirection (especially on Windows and in production builds).
/// This helper writes to a persistent file so startup failures can be
/// inspected without re-running with a debugger.

    /// ⭐ v1.0.33 fix-33 —— `start()` 的**并发闸门**。
    ///
    /// 现在有两个调用方会调 `start()`：Tauri `setup()` 的后台自动启动线程
    /// 和渲染层的启动闸门 ⇒ 必须串行，否则可能双开 sidecar
    /// （详见 `start_lock` 字段的注释）。
    ///
    /// ⚠️ 锁**不可重入** ⇒ 真正的活儿放在 `start_locked()` 里，
    ///   `start()` 的递归重试也调 `start_locked()`（不重新拿锁）。
    pub fn start(
        &self,
        resource_dir: Option<&Path>,
    ) -> ServiceStartResult {
        // ⚠️ 锁中毒（某个 start panic 了）时**照样往下走** ——
        //   否则一次 panic 会让这个服务永远起不来。
        let _guard = match self.start_lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        self.start_locked(resource_dir)
    }

    /// `start()` 的真正实现（**调用方必须已持有 `start_lock`**）。
    fn start_locked(
        &self,
        resource_dir: Option<&Path>,
    ) -> ServiceStartResult {
        eprintln!("[services::{}] start() called", self.name);

        // ── quick check: already running? ─────────────────────────────
        {
            let process_guard = self.process.lock().unwrap();
            if process_guard.is_some() {
                let info = self.info.lock().unwrap();
                eprintln!("[services::{}] already running, reusing", self.name);
                write_startup_log(&self.name, true, "already running, reused");
                return ServiceStartResult {
                    success: true,
                    info: Some(info.clone()),
                    error: None,
                };
            }
        }

        // ── load manifest ─────────────────────────────────────────────
        let manifest = match self.load_manifest() {
            Some(m) => m,
            None => {
                // Second attempt: re-discover with current resource_dir.
                // This handles dev-mode where `resource_dir()` at construct
                // time pointed at `target/debug/` (no bundled resources)
                // but the cwd/exe walk-up now succeeds.
                let retried = self.retry_load_manifest(resource_dir);
                if let Some(m) = retried {
                    eprintln!(
                        "[services::{}] manifest found on retry with resource_dir={:?}",
                        self.name,
                        resource_dir.map(|p| p.display().to_string()).unwrap_or_default(),
                    );
                    m
                } else {
                    let searched = format!(
                        "resource_dir={:?}; cwd={:?}; exe={:?}",
                        resource_dir.map(|p| p.display().to_string()),
                        std::env::current_dir().ok().map(|p| p.display().to_string()),
                        std::env::current_exe().ok().map(|p| p.display().to_string()),
                    );
                    let err = format!(
                        "manifest.json not found for service `{}`. Searched: {}",
                        self.name, searched,
                    );
                    eprintln!("[services::{}] {}", self.name, err);
                    let mut info = self.info.lock().unwrap();
                    info.status = ServiceStatus::Error;
                    info.error = Some(err.clone());
                    write_startup_log(&self.name, false, &err);
                    return ServiceStartResult {
                        success: false,
                        info: Some(info.clone()),
                        error: Some(err),
                    };
                }
            }
        };

        // ⭐ v1.0.33：dev / prod 用**不同端口**（生产 5291 / 开发 5292）。
        //   共用端口时，`tauri dev` 启动会走下面那段「端口被占 ⇒ 清掉占用者」
        //   的逻辑 ⇒ 生产实例的 sidecar 也是「自家进程」⇒ **被 dev 杀掉**。
        //   详见 `crate::gateway_port`。
        let port = crate::gateway_port::resolve_gateway_port(manifest.port, manifest.dev_port);
        eprintln!(
            "[services::{}] 端口解析：manifest.default={} manifest.dev={:?} ⇒ 实际用 {}",
            self.name, manifest.port, manifest.dev_port, port
        );

        // ── stale-process recovery: port in use? ──────────────────────
        if is_port_in_use(port) {
            // 只回收自家孤儿进程；别人的进程不会被动（归属校验在 port_allocator 里）
            if kill_process_on_port(port) {
                if wait_for_port_free(port, Duration::from_secs(5)) {
                    eprintln!("[services::{}] port {} freed after kill", self.name, port);
                } else {
                    eprintln!(
                        "[services::{}] WARNING — port {} still in use after kill, will attempt spawn anyway",
                        self.name, port
                    );
                }
            } else {
                eprintln!(
                    "[services::{}] port {} is held by a process that is not ClawDao's — not killing it",
                    self.name, port
                );
            }
        }

        // ── resolve binary + entry ────────────────────────────────────
        let host_os = host_os_string();
        let host_arch = host_arch_string();
        let bin_path = match manifest.resolve_bin(&host_os, &host_arch) {
            Some(p) if p.exists() => p,
            Some(p) => {
                let err = format!(
                    "manifest platforms.{}.{} declared bin at {} but the file is missing",
                    host_os, host_arch, p.display()
                );
                eprintln!("[services::{}] {}", self.name, err);
                let mut info = self.info.lock().unwrap();
                info.status = ServiceStatus::Error;
                info.error = Some(err.clone());
                return ServiceStartResult {
                    success: false,
                    info: Some(info.clone()),
                    error: Some(err),
                };
            }
            None => {
                let err = format!(
                    "manifest does not declare a binary for platforms.{}.{}",
                    host_os, host_arch
                );
                eprintln!("[services::{}] {}", self.name, err);
                let mut info = self.info.lock().unwrap();
                info.status = ServiceStatus::Error;
                info.error = Some(err.clone());
                return ServiceStartResult {
                    success: false,
                    info: Some(info.clone()),
                    error: Some(err),
                };
            }
        };

        // Resolve (binary, entry) at the right call site. dev 与 release
        // 一律用捆绑 bun + manifest 的 `entry`（`bin/launcher.js`）——
        // 见 `resolve_runtime_paths` 里 plan 076 的统一说明。
        let (resolved_bin, entry_path) = Self::resolve_runtime_paths(
            &manifest.root,
            manifest.entry.as_ref(),
            &bin_path,
        );
        if !entry_path.exists() {
            let err = format!("entry script missing: {}", entry_path.display());
            let mut info = self.info.lock().unwrap();
            info.status = ServiceStatus::Error;
            info.error = Some(err.clone());
            return ServiceStartResult {
                success: false,
                info: Some(info.clone()),
                error: Some(err),
            };
        }

        // ── plan 044 follow-up: fail fast on a stale sidecar bundle ──
        // The sidecar runs the compiled artifact (`bin/launcher.js`)
        // produced from `src/` by
        // `setup-embedded-services.cjs`, never the TypeScript sources
        // themselves. When the sources are newer than the bundle the
        // running code silently diverges — 2026-09-05 the CEO session
        // had no `update_plan` because plan 044 W1 only touched `src/`
        // while the sidecar kept running the Aug-28 bundle.
        // `dev-server.mjs` auto-rebuilds before `tauri dev` starts Vite;
        // this guard catches launches that bypass it (a direct `cargo
        // run`, or re-running a stale debug binary after editing
        // `agent-server/src/`).
        #[cfg(dev)]
        {
            let src_dir = manifest.root.join("src");
            if embedded_bundle_stale(&src_dir, &entry_path) {
                let err = format!(
                    "embedded sidecar `{}` bundle is stale: sources under {} are newer than {}; \
                     rebuild with `node apps/desktop/scripts/ci/setup-embedded-services.cjs` \
                     or restart via `yarn tauri dev` (which rebuilds automatically)",
                    self.name,
                    src_dir.display(),
                    entry_path.display(),
                );
                eprintln!("[services::{}] {}", self.name, err);
                let mut info = self.info.lock().unwrap();
                info.status = ServiceStatus::Error;
                info.error = Some(err.clone());
                write_startup_log(&self.name, false, &err);
                return ServiceStartResult {
                    success: false,
                    info: Some(info.clone()),
                    error: Some(err),
                };
            }
        }

        // ── ensure deps are installed (bun install) ───────────────────
        // ponytail: we only check for `deps/node_modules` rather than
        // running `bun install` here — that's the build pipeline's job
        // (see apps/desktop/scripts/ci/setup-embedded-services.cjs).
        // We *do* re-run it if the directory is missing in production,
        // because a corrupt user install is easier to recover from
        // than a startup failure.
        let deps_dir = manifest.root.join("deps");
        let nm = deps_dir.join("node_modules");
        if !nm.exists() && manifest.runtime == ServiceRuntime::Bun {
            // Try to acquire the install lock; if another caller is
            // already installing, wait until it finishes.
            let should_install = self
                .installing
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok();
            if should_install {
                eprintln!(
                    "[services::{}] deps/node_modules missing — running bun install in {:?}",
                    self.name, deps_dir
                );
                let mut install_cmd = Command::new(&bin_path);
                install_cmd.arg("install").current_dir(&deps_dir);
                // ponytail: bun.exe 是 console subsystem，加 CREATE_NO_WINDOW
                // 避免 GUI 父进程 spawn 时弹黑窗（生产理论上不跑这条线
                // ——node_modules 总是随 bundle 发 —— 但 recovery 路径要兜底）。
                #[cfg(target_os = "windows")]
                install_cmd.creation_flags(CREATE_NO_WINDOW);
                let _ = install_cmd.output();
                self.installing.store(false, Ordering::SeqCst);
            } else {
                eprintln!(
                    "[services::{}] waiting for concurrent bun install to finish...",
                    self.name
                );
                let wait_start = Instant::now();
                while self.installing.load(Ordering::SeqCst)
                    && wait_start.elapsed() < Duration::from_secs(120)
                {
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
        }

        // ── ensure <service_root>/node_modules link ──────────────────
        // See `ensure_node_modules_link` for the full rationale.
        // Without this, Tauri 2's resource bundler copies the source
        // resource tree into `target/debug/embedded/<name>/` (dev) or
        // `.app/Contents/Resources/embedded/<name>/` (release) WITHOUT
        // preserving the `node_modules -> deps/node_modules` symlink
        // that the build pipeline creates. Bun then fails to resolve
        // `hono` (and every other dep) at runtime.
        ensure_node_modules_link(&manifest.root, &deps_dir.join("node_modules"));

        // ── resolve token ─────────────────────────────────────────────
        let token = self.get_or_create_token();
        // ⭐⭐ P0-4 —— **父进程 env 不再整体下传**。
        //
        //   改造前是 `std::env::vars().collect()`：只要桌面端是从一个带
        //   `ANTHROPIC_API_KEY` 的 shell 里起的，密钥就原样进了 sidecar 的
        //   `/proc/<pid>/environ`，再被 Pi 的 shell 工具整个复制给 agent 的
        //   bash 子进程（agent 一条 `env` 就搬走）。
        //   ⇒ 现在只透传**非敏感**项（名字级白名单在 `is_secret_env_name`）。
        let mut env_vars: HashMap<String, String> = filter_inherited_env(std::env::vars());
        // Inject manifest-defined env vars first so the explicit PORT
        // and HOSTNAME from the manifest win.
        for (k, v) in &manifest.env {
            env_vars.insert(k.clone(), v.clone());
        }
        env_vars.insert("PORT".to_string(), port.to_string());
        env_vars.insert("HOSTNAME".to_string(), manifest.hostname.clone());
        env_vars.insert("PI_GATEWAY_TOKEN".to_string(), token.clone());
        // ⭐ plan 076 W2.6：release 构建标记 —— sidecar 据此**编译期剔除**
        //   `CLAWDAO_CWD_ALLOW_ANY` 逃生舱（它能关掉全部 cwd 边界检查）。
        //   dev 形态不设这个变量 ⇒ 逃生舱在开发时仍然可用。
        if !cfg!(debug_assertions) {
            env_vars.insert("CLAWDAO_RELEASE".to_string(), "1".to_string());
        }
        // Point the sidecar at the bundled skills directory shipped as a
        // Tauri resource (`embedded/skills`, sibling of `embedded/agent-server`).
        // Without this, Pi's skill discovery falls back to a cwd-relative
        // guess that resolves to a non-existent path in both dev and prod,
        // leaving the 250 bundled SKILL.md files invisible to the LLM.
        if manifest.name == "agent-server" {
            let skills_dir = manifest.root.join("..").join("skills");
            env_vars.insert(
                "CLAWDAO_SKILLS_DIR".to_string(),
                skills_dir.to_string_lossy().to_string(),
            );
            // ⭐⭐ v1.0.37 / plan 164 —— **客户端遥测（plan 099）的两个必备注入**。
            //
            // ⚠️ **为什么必须在这里注入（而不是让 sidecar 自己猜）**：
            //   ① `CLAWDAO_TELEMETRY_ENABLED` —— 上报器的**总闸门**。
            //      改造前它全仓**只被读、从未被写** ⇒ 任何形态的客户端都**不会**
            //      上报 ⇒ 平台「客户端数据」页恒为 0。
            //      闸门放在**桌面端 spawn 点**注入 ⇒ 只有**真实装机的客户端**会开，
            //      开发分支与 CLI 形态（`packages/clawdao/bin/clawdao.mjs`）不受影响。
            //   ② `CLAWDAO_APP_VERSION` —— 上报的**版本号**。
            //      改造前恒为字面量 `'unknown'` ⇒ 服务端按版本号反查产品归属
            //      （ddn-hub `service/analytics/client.js` 的 K1/K2 口径）时
            //      **归属不到任何产品** ⇒ 即便闸门打开，页面依旧查不出数据。
            //      ⇒ 闸门与版本号**必须同批修**，否则只开闸门仍是 0。
            //
            // ⭐ 版本号取 **`CARGO_PKG_VERSION`**（编译期常量）——
            //   `apps/desktop/scripts/lib/sync-version.mjs` 把根 `package.json`
            //   的 version 同步进 `Cargo.toml` ⇒ 此处拿到的就是**桌面端真实版本**。
            env_vars.insert(
                "CLAWDAO_APP_VERSION".to_string(),
                env!("CARGO_PKG_VERSION").to_string(),
            );
            env_vars.insert("CLAWDAO_TELEMETRY_ENABLED".to_string(), "1".to_string());
            // 采集端点：生产官网。`uploader.ts` 的 DEFAULT_BASE_URL 同值，
            // 这里显式注入 ⇒ 「客户端打到哪里」在 spawn 点一眼可见、可被覆盖。
            env_vars.insert(
                "CLAWDAO_HUB_URL".to_string(),
                "https://limschain.com".to_string(),
            );
        }
        // ── LLM API keys ──────────────────────────────────────────────
        //
        // ⭐⭐⭐ P0-4（根因修正）—— **密钥不再进 spawn 的 env**。
        //
        //   改造前：这里会把 `LLM_API_KEY_ENV_VARS` 逐条 `env_vars.insert(...)`
        //   ⇒ 密钥进了子进程 env ⇒ `/proc/<pid>/environ` 可读，且被 Pi 的
        //   `getShellEnv()`（`{...process.env}`）整体复制给 agent 的 shell 子进程。
        //   而同处注释写明的设计意图恰恰是「prefer service-scoped env file
        //   (0600 on disk) over process.env, so keys don't leak via
        //   `/proc/<pid>/environ`」—— 文件机制早就写好了，只是**没人读**。
        //
        //   ⇒ 现在：**只写文件**（首次迁移 + 保持 0600），由 sidecar 启动时
        //     `loadServiceScopedEnv()`（`packages/clawdao/src/server/service-env.ts`）
        //     读进**内存**。sidecar 自己照样能调模型，但它不再是「spawn env 里带着密钥」。
        //
        //   ⚠️ 迁移失败不再静默：以前失败也照样从 env 透传（等于泄露兜底），
        //     现在只写文件 ⇒ 必须把失败**说出来**，否则用户只会看到「模型 401」
        //     而不知道怎么修。
        let persisted_env = load_persisted_env(&self.name);
        for key in LLM_API_KEY_ENV_VARS {
            if persisted_env.contains_key(*key) {
                // 已在 0600 文件里 ⇒ sidecar 启动时自己读，不需要我们再做什么。
                continue;
            }
            if let Ok(val) = std::env::var(key) {
                // First-time migration: persist process.env into the file so
                // keys survive a parent-env change and never touch spawn env.
                if let Err(err) = persist_env_var(&self.name, key, &val) {
                    eprintln!(
                        "[services::{}] WARN: failed to persist {} into the service env file: {}",
                        self.name, key, err
                    );
                    eprintln!(
                        "[services::{}]       the sidecar will NOT see this key (spawn env no longer carries keys); \
                         fix the permissions on <clawdao_config_home>/services/",
                        self.name
                    );
                }
            }
        }

        // ── acquire spawn-lock, re-check ─────────────────────────────
        let mut process_lock = self.process.lock().unwrap();
        if process_lock.is_some() {
            let info = self.info.lock().unwrap();
            return ServiceStartResult {
                success: true,
                info: Some(info.clone()),
                error: None,
            };
        }
        if is_port_in_use(port) {
            // v1.0.30 (2026-09-27) — strict refusal to adopt, with
            // extended wait + ownership-aware retry.
            //
            // Original behaviour (pre-fix): ANY process listening on
            // `port` was blindly adopted (`success: true`, `pid: None`,
            // `version` left at default `"0.0.0"`). When the listener
            // was a stale bun from a previous clawdao run — a race
            // where line 481 saw the port as free but line 701 caught
            // it mid-bind after the new spawn attempt — we claimed
            // success, then the orphan died (SIGCHLD handling lost
            // when its parent clawdao exited), port 5291 went back
            // to free, but our cached state said "running". FE polled
            // `/api/sessions`, got `Could not connect to the server`
            // forever, and the user had no diagnostic besides
            // `pid: null, version: "0.0.0"` in the status payload
            // (the exact fingerprint of this bug — observed
            // 2026-09-27 on macOS 13.0–13.2 / Safari 16.0–16.3 dev
            // session; cached `startedAt: "2026-09-27T15:16:20"` with
            // the listener dying seconds later).
            //
            // New behaviour: list the pids actually listening on
            // `port`, wait up to 3s for the port to free (handles
            // TIME_WAIT after our own SIGKILL), and:
            //
            //   (a) every listener is OUR (ClawDao-owned binary path)
            //       → do nothing here, fall through to the spawn
            //       path below. The earlier kill_process_on_port
            //       (line 483) couldn't have succeeded (the listener
            //       would be gone), so this is genuinely a race we
            //       don't want to inherit ownership of without
            //       re-spawning.
            //   (b) at least one listener is FOREIGN — refuse to
            //       adopt, surface a structured error so the caller's
            //       retry loop / FE `<GatewayStatusChip />` gets a
            //       real signal instead of "running" with no PID.
            //
            // The empty `listening_pids` case (e.g. `lsof` missing on
            // the host) falls into (b) — fail closed. Better to
            // require user intervention than silently assume control
            // of an unknown listener.
            let listener_pids = crate::port_allocator::listening_pids(port);
            let all_ours = !listener_pids.is_empty()
                && listener_pids
                    .iter()
                    .all(|&pid| crate::endpoints::ownership::is_own_process(pid));

            if !all_ours {
                // Re-probe for up to 3s in case the listener is our
                // own previous bun in TIME_WAIT — kill_process_on_port
                // already SIGKILL'd it at line 483, but the kernel may
                // still hold the port briefly.
                if wait_for_port_free(port, Duration::from_secs(3)) {
                    eprintln!(
                        "[services::{}] port {} freed after ownership-refused wait",
                        self.name, port
                    );
                    // Loop continues to the spawn block below.
                } else {
                    let mut info = self.info.lock().unwrap();
                    info.status = ServiceStatus::Error;
                    info.port = port;
                    info.hostname = RENDERER_HOSTNAME.to_string();
                    info.error = Some(format!(
                        "port {} is held by a foreign or unidentifiable process \
                         (listening_pids={:?}); refusing to adopt",
                        port, listener_pids,
                    ));
                    write_startup_log(
                        &self.name,
                        false,
                        &format!(
                            "refused adoption: port {port} held by {:?} \
                             (not all marked ClawDao-owned)",
                            listener_pids
                        ),
                    );
                    return ServiceStartResult {
                        success: false,
                        info: Some(info.clone()),
                        error: Some(format!(
                            "port {port} held by foreign process; refused to adopt"
                        )),
                    };
                }
            } else {
                // All listeners are OUR — same race as before, just
                // it's our own bun that hasn't fully released yet.
                // Wait briefly for the port to free; if it doesn't,
                // fail closed rather than adopting an orphan.
                if wait_for_port_free(port, Duration::from_secs(3)) {
                    eprintln!(
                        "[services::{}] port {} freed after our-own-listener wait",
                        self.name, port
                    );
                    // Loop continues to the spawn block below.
                } else {
                    let mut info = self.info.lock().unwrap();
                    info.status = ServiceStatus::Error;
                    info.port = port;
                    info.hostname = RENDERER_HOSTNAME.to_string();
                    info.error = Some(format!(
                        "port {} still held by our own process {:?} after 3s wait; \
                         refusing to adopt (kill_process_on_port at line ~483 should \
                         have cleared this)",
                        port, listener_pids,
                    ));
                    write_startup_log(
                        &self.name,
                        false,
                        &format!(
                            "refused adoption: port {port} still held by own process {:?}",
                            listener_pids
                        ),
                    );
                    return ServiceStartResult {
                        success: false,
                        info: Some(info.clone()),
                        error: Some(format!(
                            "port {port} still held by own process after kill; refused to adopt"
                        )),
                    };
                }
            }
        }

        {
            let mut info = self.info.lock().unwrap();
            info.status = ServiceStatus::Starting;
            info.port = port;
            info.hostname = RENDERER_HOSTNAME.to_string();
            info.version = manifest.version.clone();
            info.error = None;
        }

        let child_res = match manifest.runtime {
            ServiceRuntime::Bun | ServiceRuntime::Node => {
                eprintln!(
                    "[services::{}] Spawn: bin={} entry={} port={} host={}",
                    self.name, resolved_bin.display(), entry_path.display(), port, manifest.hostname,
                );
                eprintln!(
                    "[services::{}] Spawn env: PORT={} HOSTNAME={} TOKEN={}.. HOME={:?}",
                    self.name, port, manifest.hostname, &token[..token.len().min(8)],
                    std::env::var("HOME").ok(),
                );
                let mut cmd = Command::new(&resolved_bin);
                cmd.arg(&entry_path)
                    .current_dir(&manifest.root)
                    .envs(&env_vars)
                    // Both stdout and stderr are piped (not null).
                    // The launcher's pino logger writes to a file in
                    // ~/.clawdao/logs/ regardless; piping here lets us
                    // dump the actual failure cause (e.g. "Failed to
                    // start server. Is port 5291 in use?" —
                    // EADDRINUSE from a stale bun.exe TIME_WAIT) into
                    // agent-server-startup.log when healthcheck fails.
                    // CREATE_NO_WINDOW below keeps the Windows
                    // GUI-subsystem binary from allocating a console
                    // for the child.
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                // On Windows, also pass CREATE_NO_WINDOW so the kernel
                // doesn't allocate a console for the child at all. The
                // .stderr(Stdio::piped()) above gives us a handle to
                // the child's stderr without needing a console.
                #[cfg(target_os = "windows")]
                cmd.creation_flags(CREATE_NO_WINDOW);

                cmd.spawn()
            }
            ServiceRuntime::Remote => {
                // Remote services don't spawn; the Rust proxy handles them.
                let mut info = self.info.lock().unwrap();
                info.status = ServiceStatus::Running;
                info.pid = None;
                info.token = Some(token);
                info.started_at = Some(chrono::Local::now().to_rfc3339());
                info.error = None;
                return ServiceStartResult {
                    success: true,
                    info: Some(info.clone()),
                    error: None,
                };
            }
        };

        let mut child = match child_res {
            Ok(c) => c,
            Err(e) => {
                let err = format!("Failed to spawn {}: {}", bin_path.display(), e);
                let mut info = self.info.lock().unwrap();
                info.status = ServiceStatus::Error;
                info.error = Some(err.clone());
                write_startup_log(&self.name, false, &err);
                return ServiceStartResult {
                    success: false,
                    info: Some(info.clone()),
                    error: Some(err),
                };
            }
        };
        let pid = child.id();
        eprintln!("[services::{}] spawned pid={}", self.name, pid);

        // ponytail: drain child stdout/stderr continuously so console.log lines
        // from the sidecar reach the parent stdout (visible in `yarn dev:desktop`).
        // Without these threads, Stdio::piped() above (line 649-650) fills the
        // pipe buffer (~64KB on macOS) and the child blocks forever on every
        // console.log — silently swallowing ALL diagnostics (incl. plan-first
        // log lines and tool-gating traces). Symptom: dev session appears to
        // run cleanly but produces zero log output. `read.lines()` returns
        // None on EOF when the child exits, so the threads terminate cleanly.
        // The `healthcheck failed` path's `drain_child_stdio` (line 736) still
        // works because we already `take()`'d the handles here.
        if let Some(stdout_h) = child.stdout.take() {
            let name = self.name.clone();
            let _ = std::thread::Builder::new()
                .name(format!("{}-stdout-drain", self.name))
                .spawn(move || {
                    use std::io::{BufRead, BufReader};
                    let mut lines = BufReader::new(stdout_h).lines();
                    while let Some(Ok(line)) = lines.next() {
                        println!("[{}:stdout] {}", name, line);
                    }
                });
        }
        if let Some(stderr_h) = child.stderr.take() {
            let name = self.name.clone();
            let lifecycle = std::sync::Arc::clone(&self.lifecycle);
            let _ = std::thread::Builder::new()
                .name(format!("{}-stderr-drain", self.name))
                .spawn(move || {
                    use std::io::{BufRead, BufReader};
                    let mut lines = BufReader::new(stderr_h).lines();
                    // ⭐ 末尾 stderr 的环形缓冲：主进程从 Dock / Finder 启动时，转发到
                    //   自己 stdout/stderr 的内容直接丢弃 ⇒ sidecar 运行中死掉时
                    //   「最后一句报错」永远看不到（真机 2026-12-28：就绪 2 分钟后进程消失，
                    //   agent-server.log 与启动日志都没有任何记录）⇒ EOF 时落盘取证。
                    let mut tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
                    while let Some(Ok(line)) = lines.next() {
                        eprintln!("[{}:stderr] {}", name, line);
                        if tail.len() == 40 {
                            tail.pop_front();
                        }
                        tail.push_back(line);
                    }
                    // 只有「运行中」这一种情况下的断流才是意外退出
                    //（启动失败路径自己会写健康检查失败；我方 stop / 退出是预期行为）。
                    if lifecycle
                        .compare_exchange(
                            1,
                            0,
                            std::sync::atomic::Ordering::SeqCst,
                            std::sync::atomic::Ordering::SeqCst,
                        )
                        .is_ok()
                    {
                        write_startup_log(
                            &name,
                            false,
                            &format!(
                                "sidecar 进程已退出（pid={pid}，输出流关闭）—— 末尾 stderr：{}",
                                if tail.is_empty() {
                                    "（空）".to_string()
                                } else {
                                    tail.into_iter().collect::<Vec<_>>().join(" ⏎ ")
                                }
                            ),
                        );
                    }
                });
        }

        let healthcheck_path = manifest
            .raw
            .get("healthcheck")
            .and_then(|h| h.get("path"))
            .and_then(|v| v.as_str())
            .unwrap_or("/api/health");
        let healthcheck_timeout = manifest
            .raw
            .get("healthcheck")
            .and_then(|h| h.get("timeoutMs"))
            .and_then(|v| v.as_u64())
            .map(|n| Duration::from_millis(n))
            .unwrap_or_else(|| Duration::from_secs(10));

        let port_ready = wait_for_health(port, healthcheck_path, healthcheck_timeout);

        let mut info = self.info.lock().unwrap();
        if port_ready {
            self.lifecycle
                .store(1, std::sync::atomic::Ordering::SeqCst);
            self.start_attempts
                .store(0, std::sync::atomic::Ordering::SeqCst);
            info.status = ServiceStatus::Running;
            info.pid = Some(pid);
            info.token = Some(token);
            info.started_at = Some(chrono::Local::now().to_rfc3339());
            info.error = None;
            process_lock.replace(child);
            write_startup_log(&self.name, true, &format!("pid={}, port={}", pid, port));
            ServiceStartResult {
                success: true,
                info: Some(info.clone()),
                error: None,
            }
        } else {
            // ── healthcheck failed: capture sidecar stderr ────────────
            // Detached threads drain both pipes with a short deadline
            // so the captured diagnostic always reflects whatever the
            // child printed (the previous read_to_string-on-main-
            // thread variant returned empty whenever the child stayed
            // alive long enough to keep its write end open - common
            // when the launcher hit EADDRINUSE and burned a few ms
            // printing the trace before exiting).
            let (stderr_dump, stdout_dump) = drain_child_stdio(&mut child);
            let stderr_info = format_sidecar_diag(&stderr_dump, &stdout_dump);
            let _ = child.kill();
            let err = format!(
                "{} failed health check ({}:{}) within {:?}{}",
                self.name, manifest.hostname, port, healthcheck_timeout, stderr_info,
            );
            info.status = ServiceStatus::Error;
            info.error = Some(err.clone());
            write_startup_log(&self.name, false, &err);

            // ── retry once after 2s delay ────────────────────────────
            // Port may still be in TIME_WAIT from a previous instance,
            // or the sidecar may have started but not yet bound.
            // One retry covers 95%+ of transient failures without
            // creating an infinite loop.
            let cloned_info = info.clone();
            drop(child);
            drop(info);
            drop(process_lock);
            std::thread::sleep(Duration::from_secs(2));
            if is_port_in_use(port) {
                eprintln!("[services::{}] port {} still in use after retry delay, giving up", self.name, port);
                ServiceStartResult {
                    success: false,
                    info: Some(cloned_info),
                    error: Some(err),
                }
            } else {
                // Cap the recursion. The previous version was unbounded
                // and stalled Tauri setup() indefinitely, which surfaced
                // as the "exec window" symptom on `yarn dev:desktop`
                // (cargo tauri dev console was visible, the GUI main
                // window never came up). After 3 consecutive failed
                // attempts we surface the error to the renderer
                // (<GatewayStatusChip /> retry) and stop blocking
                // setup().
                let attempts = self
                    .start_attempts
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if attempts >= 2 {
                    eprintln!(
                        "[services::{}] giving up after {} retries; user can retry from UI",
                        self.name, attempts,
                    );
                    return ServiceStartResult {
                        success: false,
                        info: Some(cloned_info),
                        error: Some(err),
                    };
                }
                eprintln!("[services::{}] retrying start after 2s delay", self.name);
                // ⚠️ 递归重试必须走 `start_locked()`（**不重新拿锁**）——
                //   `start_lock` 是不可重入的 Mutex，自己再拿一次就死锁。
                return self.start_locked(resource_dir);
            }
        }
    }

    pub fn stop(&self) -> Result<(), String> {
        let mut process_lock = self.process.lock().map_err(|e| e.to_string())?;
        let mut info = self.info.lock().map_err(|e| e.to_string())?;

        // 预期中的停止 ⇒ 先标记，再杀（转发线程据此不记「意外退出」）。
        self.lifecycle.store(2, std::sync::atomic::Ordering::SeqCst);
        if let Some(mut child) = process_lock.take() {
            let _ = child.kill();
        }
        {
            let mut token_guard = self.token.lock().map_err(|e| e.to_string())?;
            *token_guard = None;
        }
        let _ = delete_persisted_token(&self.name);
        // v1.0.30 W3 风险 17 — drop persisted env file alongside the
        // token so a service removal also wipes any keys the sidecar
        // was using.
        delete_persisted_env(&self.name);

        info.status = ServiceStatus::Stopped;
        info.pid = None;
        info.token = None;
        info.started_at = None;

        Ok(())
    }

    pub fn get_info(&self) -> ServiceInfo {
        self.info.lock().unwrap().clone()
    }

    pub fn get_token(&self) -> Option<String> {
        self.token.lock().unwrap().clone()
    }
}


pub(crate) fn write_startup_log(service_name: &str, success: bool, detail: &str) {
    let log_dir = clawdao_config_home().join(STARTUP_LOG_DIR);
    let _ = std::fs::create_dir_all(&log_dir);
    let log_file = log_dir.join(format!("{}-startup.log", service_name));
    let timestamp = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.3f");
    let status = if success { "OK" } else { "FAILED" };
    let line = format!("[{}] {} {} {}\n", timestamp, service_name, status, detail);
    // Append — never truncate, so multiple attempts are visible.
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_file)
        .and_then(|mut f| std::io::Write::write_all(&mut f, line.as_bytes()));
    // Also log via eprintln so the dev console sees it too.
    if !success {
        eprintln!("[services::{}] STARTUP FAILED: {}", service_name, detail);
    }
}

const LLM_API_KEY_ENV_VARS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_CLOUD_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "GROQ_API_KEY",
    "CEREBRAS_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "AI_GATEWAY_API_KEY",
    "ZAI_API_KEY",
    "MISTRAL_API_KEY",
    "MINIMAX_API_KEY",
    "MINIMAX_CN_API_KEY",
    "MOONSHOT_API_KEY",
    "HF_TOKEN",
    "FIREWORKS_API_KEY",
    "TOGETHER_API_KEY",
    "OPENCODE_API_KEY",
    "KIMI_API_KEY",
    "CLOUDFLARE_API_KEY",
    "XIAOMI_API_KEY",
];

// ── P0-4: secret-aware env inheritance ───────────────────────────────
//
// 为什么要在**父进程下传 env 这一刻**就过滤：
//   1. 子进程的 env 会进 `/proc/<pid>/environ`（同 uid 可读）；
//   2. 子进程就是 sidecar，而 Pi 的 shell 工具会把 sidecar 的 `process.env`
//      **整个**复制给 agent 的 bash 子进程。
// ⇒ 所以两道防线都要做：这里（不进 spawn env）+ sidecar 侧
//   `packages/clawdao/src/server/shell-env.ts`（不进 shell 子进程 env）。
//
// ⚠️ 两份敏感名词表必须同步：Rust 侧 `is_secret_env_name` ↔ TS 侧
//   `SECRET_ENV_NAME_PATTERNS`。

/// 环境变量名是否**敏感**（`*_API_KEY` / `*TOKEN*` / `*SECRET*` / `*PASSWORD*` …）。
fn is_secret_env_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    const NEEDLES: &[&str] = &[
        "API_KEY",
        "APIKEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "CREDENTIAL",
        "PRIVATE_KEY",
        "ACCESS_KEY",
        "SESSION_KEY",
    ];
    NEEDLES.iter().any(|needle| upper.contains(needle))
}

/// 只透传**非敏感**的继承环境变量。
///
/// ⚠️ 刻意只做「名字级」过滤（不看值）—— 看值不可靠
/// （密钥可以长得完全像普通字符串），而且会产生「为什么这个被拦了」的误判。
fn filter_inherited_env<I>(vars: I) -> HashMap<String, String>
where
    I: IntoIterator<Item = (String, String)>,
{
    vars.into_iter()
        .filter(|(k, _)| !is_secret_env_name(k))
        .collect()
}

// ── registry ──────────────────────────────────────────────────────────

/// Owns N `AgentServerService` instances (one per bundled service).
#[allow(dead_code)] // exposed for the future Phase 1.5 wiring
pub struct ServiceRegistry {
    services: Mutex<HashMap<String, std::sync::Arc<AgentServerService>>>,
}

impl Default for ServiceRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ServiceRegistry {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self {
            services: Mutex::new(HashMap::new()),
        }
    }

    /// Discover every bundled manifest under
    /// `resource_dir/embedded/*/manifest.json` and instantiate a
    /// service for each.
    #[allow(dead_code)] // exposed for the future Phase 1.5 wiring
    pub fn from_bundled_manifests(resource_dir: &Path) -> Self {
        let reg = Self::new();
        for manifest in discover_bundled_services(resource_dir) {
            // ⭐⭐⭐ v1.0.34 fix-54 —— token 在**构造期**落位（与
            // `from_resource_dir` 同一个口径 ⇒ 两条构造路径行为一致）。
            // ⚠️ **只解析一次**：解析函数在「文件不存在」时会生成并落盘 ⇒
            //   调两次有可能拿到两个不同的值（并发进程竞争）。
            let token = resolve_or_create_token(&manifest.name);
            let svc = AgentServerService {
                name: manifest.name.clone(),
                manifest_path: Mutex::new(Some(manifest.root.join("manifest.json"))),
                process: Mutex::new(None),
                info: Mutex::new(ServiceInfo {
                    name: manifest.name.clone(),
                    version: manifest.version.clone(),
                    status: ServiceStatus::Stopped,
                    // ⭐ v1.0.33：按 dev/prod 解析（dev ⇒ 开发端口）。
                    port: crate::gateway_port::resolve_gateway_port(
                        manifest.port,
                        manifest.dev_port,
                    ),
                    hostname: manifest.hostname.clone(),
                    pid: None,
                    token: Some(token.clone()),
                    started_at: None,
                    error: None,
                }),
                token: Mutex::new(Some(token)),
                installing: AtomicBool::new(false),
                start_attempts: AtomicUsize::new(0),
                start_lock: Mutex::new(()),
                lifecycle: std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0)),
            };
            reg.services
                .lock()
                .unwrap()
                .insert(manifest.name.clone(), std::sync::Arc::new(svc));
        }
        reg
    }

    #[allow(dead_code)]
    pub fn get(&self, name: &str) -> Option<std::sync::Arc<AgentServerService>> {
        self.services.lock().unwrap().get(name).cloned()
    }

    #[allow(dead_code)]
    pub fn add(&self, name: &str, svc: std::sync::Arc<AgentServerService>) {
        self.services
            .lock()
            .unwrap()
            .insert(name.to_string(), svc);
    }

    #[allow(dead_code)]
    pub fn list(&self) -> Vec<ServiceInfo> {
        self.services
            .lock()
            .unwrap()
            .values()
            .map(|s| s.get_info())
            .collect()
    }

    /// Start every bundled service that has `autoStart: true`.
    /// Failures are logged and skipped — one service failing should not
    /// prevent the others from starting.
    #[allow(dead_code)]
    pub fn start_all(&self, resource_dir: Option<&Path>) {
        for (name, svc) in self.services.lock().unwrap().iter() {
            let manifest = svc.load_manifest();
            let auto_start = manifest.as_ref().map(|m| m.auto_start).unwrap_or(true);
            if !auto_start {
                eprintln!("[services::registry] {} has autoStart=false, skipping", name);
                continue;
            }
            let result = svc.start(resource_dir);
            if !result.success {
                eprintln!(
                    "[services::registry] {} failed to start: {}",
                    name,
                    result.error.unwrap_or_default()
                );
            } else {
                eprintln!("[services::registry] {} started", name);
            }
        }
    }
}

// ── helpers ────────────────────────────────────────────────────────────

/// Locate the manifest.json for a bundled embedded service.
///
/// ⭐ plan 076 S1.7 —— **Rust 不再认识源码位置**。
///
/// 核心主程序在 plan 076 里从
/// `apps/desktop/src-tauri/resources/embedded/agent-server/` 迁到了
/// `packages/clawdao/`（= npm 包 `@clawdao/clawdao`，源码即发布物）。
/// 原来第 2 步「从 cwd 向上找 `<ancestor>/apps/desktop/src-tauri/resources/embedded/<name>`」
/// 是一种**认源码位置**的 hack —— 它把「源码树布局」硬编码进了运行时。
///
/// 现在的搜索顺序：
///   1. `<resource_dir>/embedded/<name>/manifest.json` — 生产形态。
///      Tauri's resource_dir points at `.app/Contents/Resources/`
///      where the bundler has copied `resources/embedded/`.
///   2. `<ancestor>/node_modules/@clawdao/clawdao/manifest.json` —
///      ⭐ **已安装的 npm 包**。这是「不认源码位置」的关键形态：
///      消费者机器上装的是包，dev 下 yarn v1 workspace 也把 `packages/clawdao`
///      软链进根 `node_modules/`，**两条路命中的是同一个文件**。
///   3. `<ancestor>/packages/clawdao/manifest.json` — 仓库内直连兜底
///      （workspace 还没 `yarn install` 过的开发态）。
///   4. 同样这两条相对路径，从运行中的 exe 所在目录再 walk-up 一遍
///      （`cargo run --bin clawdao` 从任意目录启动的场景）。
fn find_manifest_path(name: &str, resource_dir: Option<&Path>) -> Option<PathBuf> {
    // 服务名 → 它在「仓库内」与「已安装 npm 包」里的相对位置。
    //
    // `manifest.json` 放在**包根**而不是包内的子目录里，是因为 npm 包的
    // `files` 白名单是按包根写的（`packages/clawdao/manifest.json`）。
    const SERVICE_LAYOUT: &[(&str, &str, &str)] = &[
        // (服务名, 仓库内相对路径, 已安装 npm 包相对路径)
        ("agent-server", "packages/clawdao", "node_modules/@clawdao/clawdao"),
    ];

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(rd) = resource_dir {
        candidates.push(rd.join("embedded").join(name).join("manifest.json"));
    }

    let layout = SERVICE_LAYOUT.iter().find(|(svc, _, _)| *svc == name);
    let rel_roots: Vec<&str> = match layout {
        Some((_, repo_rel, npm_rel)) => vec![npm_rel, repo_rel],
        // 未登记的服务：保持旧行为（只有打包资源这一条），不猜源码位置。
        None => Vec::new(),
    };

    let probe_from = |start: &Path, candidates: &mut Vec<PathBuf>| {
        let mut probe: Option<&Path> = Some(start);
        while let Some(dir) = probe {
            for rel in &rel_roots {
                candidates.push(dir.join(rel).join("manifest.json"));
            }
            probe = dir.parent();
        }
    };

    if let Some(cwd) = std::env::current_dir().ok() {
        probe_from(&cwd, &mut candidates);
    }
    if let Some(exe) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        probe_from(&exe, &mut candidates);
    }

    for p in &candidates {
        if p.exists() {
            return Some(p.clone());
        }
    }
    eprintln!(
        "[services::{}] manifest.json not found. Searched: {:?}",
        name,
        candidates.iter().map(|p| p.display().to_string()).collect::<Vec<_>>()
    );
    None
}

/// Wait for `port` to be reachable and respond to a GET on
/// `healthcheck_path` with any HTTP status (sidecars usually return
/// 200 but auth-free probes may return 401, which is still "running").
fn wait_for_health(port: u16, path: &str, timeout: Duration) -> bool {
    let start = Instant::now();
    let addr = format!("127.0.0.1:{}", port);
    eprintln!("[healthcheck] Starting: {}:{}{} (timeout={:?})", "127.0.0.1", port, path, timeout);
    while start.elapsed() < timeout {
        let elapsed = start.elapsed();
        eprintln!("[healthcheck] Attempt at {:?}: connecting to {}", elapsed, addr);
        if let Ok(mut stream) = std::net::TcpStream::connect_timeout(
            &addr.parse().unwrap(),
            Duration::from_millis(300),
        ) {
            eprintln!("[healthcheck] Connected to {}, writing GET request", addr);
            // Issue a minimal HTTP/1.1 request — any response is good.
            use std::io::Write;
            let req = format!(
                "GET {} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
                path
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                // Read enough to confirm there's an HTTP response, then
                // bail out (we don't care about the body).
                let mut buf = [0u8; 64];
                if let Ok(_) = std::io::Read::read(&mut stream, &mut buf) {
                    return true;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

// Ensure `<service_root>/node_modules` exists and points to
// `deps/node_modules` so Bun/Node can resolve the service's own deps when
// spawned.
//
// ── What Tauri 2 actually does (measured 2026-10-21) ────────────────────
//
// This function used to carry the claim "Tauri's resource bundler does NOT
// preserve symlinks", and used that claim to justify "a real directory at
// `node_modules` is fine — leave it alone". **The claim is wrong, and the
// "leave it alone" is exactly where the bug lived.** Measured facts:
//
//   * dev (`target/<profile>/embedded/<name>/`): tauri-build 2.6.0's
//     `copy_resources` walks the source tree and copies **files**; a
//     symlinked directory is neither walked into nor copied (verified: the
//     staged `node_modules` never appears in the build script's
//     `cargo:rerun-if-changed` list). So the staged `node_modules` is
//     whatever it was before — and when the source tree switched from a
//     real directory to the `node_modules -> deps/node_modules` link, the
//     staged copy kept the OLD real directory (351 MB, pi 0.80.10)
//     **forever**. Bun/Node resolve `node_modules` first, so the fossil
//     shadowed the fresh `deps/node_modules` (pi 1.3.0) staged right next
//     to it → `SyntaxError: ... does not provide an export named
//     'createPowerShellTool'` at sidecar start (2026-10-21).
//   * release (`.app/Contents/Resources/embedded/<name>/`): the bundler
//     DOES preserve the symlink (verified in an installed 1.0.32 app:
//     `node_modules -> deps/node_modules`).
//
// ⇒ A real directory at `node_modules` is **not** trustworthy: it may be a
// fossil of an older install that silently shadows the current deps. This
// helper therefore compares the service's direct dependencies (declared in
// its own `package.json`) between the staged tree and the authoritative
// `deps/node_modules`, and rebuilds the link when they disagree.
//
// This helper is called from `start()` before the spawn. It is:
//   - **self-healing**: a stale staged tree is replaced by the link.
//   - **idempotent**: an in-sync tree (or an already-correct link) is left
//     untouched, so there is no per-start churn.
//   - **platform-correct**: Unix uses `std::os::unix::fs::symlink`
//     (relative target so the link still works after a copy); Windows
//     uses `fs_extra::dir::copy` because creating symlinks on Windows
//     requires admin / developer-mode.
//   - **non-fatal**: a failure here is logged but does NOT block
//     `start()`. If the symlink can't be created, Bun will fail with
//     a clear "Cannot find package" error and the caller can decide
//     what to do.
fn ensure_node_modules_link(service_root: &Path, deps_node_modules: &Path) {
    if !deps_node_modules.exists() {
        return; // no deps to link to; nothing we can do
    }
    let link = service_root.join("node_modules");
    let expected_target = relative_link_target(&link, deps_node_modules);

    match std::fs::symlink_metadata(&link) {
        Ok(meta) if meta.file_type().is_symlink() => {
            // Already a link. It is good enough when it *resolves* to the
            // deps tree — comparing the resolved paths (not the raw
            // target string) accepts a relative link, an absolute link
            // and a Windows junction alike, while still rejecting a link
            // that points somewhere else or dangles.
            if resolves_to(&link, deps_node_modules) {
                return;
            }
            let current = std::fs::read_link(&link).unwrap_or_default();
            eprintln!(
                "[services::ensure_node_modules_link] {} points at {:?}, expected {:?} — relinking",
                link.display(),
                current,
                expected_target
            );
            let _ = remove_path(&link);
        }
        Ok(meta) if meta.is_dir() => {
            // A real directory here is NOT necessarily the deps tree — see
            // the module comment. Only trust it when it agrees with
            // `deps/node_modules` on every declared direct dependency.
            match deps_version_diff(&link, deps_node_modules, service_root) {
                Some(reason) => {
                    eprintln!(
                        "[services::ensure_node_modules_link] staged {} is stale ({}) — replacing it with a link to deps/node_modules",
                        link.display(),
                        reason
                    );
                    let _ = remove_path(&link);
                }
                None => return, // in sync (or undecidable) — leave it alone
            }
        }
        Ok(_) => {
            // A non-symlink, non-directory file (rare): drop it and
            // re-create as a link/dir.
            let _ = std::fs::remove_file(&link);
        }
        Err(_) => {}
    }
    // Platform-specific link creation. We use `#[cfg]` (compile-time)
    // rather than `cfg!` (run-time) because `std::os::unix::*` does
    // not exist on Windows — referencing it from a Windows build
    // fails at compile time even inside a `cfg!` branch.
    #[cfg(target_os = "windows")]
    let result: io::Result<()> = {
        // Windows: symlinks require admin / dev mode. Fall back to a
        // real directory copy. This is the only "slow" branch
        // (deps/node_modules can be 200+ MB) and only runs on first
        // launch in a fresh `.app` — subsequent launches find the
        // real directory and short-circuit at the lstat check above.
        fs_extra::dir::copy(
            deps_node_modules,
            &link,
            &fs_extra::dir::CopyOptions {
                overwrite: true,
                skip_exist: false,
                copy_inside: true,
                ..Default::default()
            },
        )
        .map(|_bytes| ())
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))
    };
    #[cfg(not(target_os = "windows"))]
    let result: io::Result<()> = {
        // Unix: prefer a symlink (cheap, no disk space). The relative
        // target keeps the link valid even if the resource dir is
        // moved (e.g. copied to a different machine).
        std::os::unix::fs::symlink(&expected_target, &link)
    };
    if let Err(e) = result {
        eprintln!(
            "[services::ensure_node_modules_link] failed to create {}: {} (Bun will fail to resolve deps)",
            link.display(),
            e
        );
    }
}

/// The link target to use for `<link>` → `<deps_node_modules>`.
///
/// Relative when the deps tree lives under the link's parent (the normal
/// layout: `<service>/node_modules` → `<service>/deps/node_modules`), so
/// the link keeps working after the whole resource dir is copied elsewhere.
/// Absolute otherwise (unusual layout).
fn relative_link_target(link: &Path, deps_node_modules: &Path) -> PathBuf {
    match link.parent() {
        Some(parent) => match deps_node_modules.strip_prefix(parent) {
            Ok(r) => r.to_path_buf(),
            // deps/node_modules lives outside the service root
            // (unusual). Use the absolute path so the link still works.
            Err(_) => deps_node_modules.to_path_buf(),
        },
        None => deps_node_modules.to_path_buf(),
    }
}

/// True when `link` resolves to the same real path as `target`.
///
/// Both sides are canonicalized, so a relative link, an absolute link and
/// a Windows junction all compare equal to the tree they point at. A
/// dangling link fails to canonicalize → `false` → it gets repaired.
fn resolves_to(link: &Path, target: &Path) -> bool {
    match (std::fs::canonicalize(link), std::fs::canonicalize(target)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Remove a path that may be a file, a directory, or a symlink/junction.
///
/// `remove_file` handles files and symlinks; on a real directory it fails,
/// so we fall back to `remove_dir_all` — which does NOT follow symlinks
/// (it removes the link itself), so a junction on Windows is unlinked
/// rather than having its target tree deleted.
fn remove_path(p: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                return Ok(());
            }
            std::fs::remove_dir_all(p)
        }
    }
}

/// The direct dependencies declared in `<service_root>/package.json`.
///
/// Empty when the file is missing or unreadable — in that case we have no
/// basis to judge a staged tree, and callers treat "unknown" as "trust it".
fn declared_dependencies(service_root: &Path) -> Vec<String> {
    let Ok(raw) = std::fs::read_to_string(service_root.join("package.json")) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    value
        .get("dependencies")
        .and_then(|d| d.as_object())
        .map(|obj| obj.keys().cloned().collect())
        .unwrap_or_default()
}

/// The `version` field of `<dir>/package.json`, if readable.
fn pkg_version(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join("package.json")).ok()?;
    let value = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    value
        .get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// Compare the declared direct dependencies between a staged tree and the
/// authoritative deps tree.
///
/// Returns `Some(reason)` when the two **disagree** — i.e. the staged tree
/// is a fossil of an older install and must not be trusted. Returns `None`
/// when they agree, or when there is not enough information to tell (no
/// declared dependencies, or a package missing from both sides).
fn deps_version_diff(link: &Path, deps_nm: &Path, service_root: &Path) -> Option<String> {
    for dep in declared_dependencies(service_root) {
        let staged = pkg_version(&link.join(&dep));
        let fresh = pkg_version(&deps_nm.join(&dep));
        match (staged, fresh) {
            (Some(a), Some(b)) if a == b => {}
            (Some(a), Some(b)) => return Some(format!("{}: staged v{} != deps v{}", dep, a, b)),
            (Some(a), None) => return Some(format!("{}: staged v{} but absent from deps", dep, a)),
            (None, Some(b)) => {
                return Some(format!("{}: absent from staged tree, deps v{}", dep, b))
            }
            // Absent from both — nothing to compare, keep looking.
            (None, None) => {}
        }
    }
    None
}

fn is_port_in_use(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port).parse().unwrap(),
        Duration::from_millis(300),
    )
    .is_ok()
}

fn wait_for_port_free(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if !is_port_in_use(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

// v1.0.30 — uses `crate::port_allocator::kill_process_on_port` so the
// same SIGTERM → grace → SIGKILL sequence is shared with
// `project_runtime::start` (stale-recovery) and any future caller.
// 2026-09-12 — 返回值透传：false = 端口上不是自家进程，没动手。
// The local `is_port_in_use` / `wait_for_port_free` stay because
// they pre-date the port_allocator extraction and changing every
// call site is out of scope for the v1.0.30 stale-recovery fix.
fn kill_process_on_port(port: u16) -> bool {
    crate::port_allocator::kill_process_on_port(port)
}

fn host_os_string() -> String {
    if cfg!(target_os = "macos") {
        "darwin".to_string()
    } else if cfg!(target_os = "windows") {
        "win32".to_string()
    } else {
        "linux".to_string()
    }
}

fn host_arch_string() -> String {
    if cfg!(target_arch = "aarch64") {
        "aarch64".to_string()
    } else if cfg!(target_arch = "x86_64") {
        "x86_64".to_string()
    } else {
        "x64".to_string()
    }
}

// ── token persistence (per service, not global) ───────────────────────

fn token_file_path(service_name: &str) -> Option<PathBuf> {
    Some(
        clawdao_config_home()
            .join("services")
            .join(format!("{}.token", service_name)),
    )
}

fn load_persisted_token(service_name: &str) -> Option<String> {
    let path = token_file_path(service_name)?;
    let raw = fs::read_to_string(&path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// ⭐⭐⭐ v1.0.34 fix-54 —— **token 的唯一解析口**（读盘 → 没有就生成并落盘）。
///
/// 以前这段逻辑长在 `AgentServerService::get_or_create_token()` 里，
/// 只有 `start()` 会调用它 ⇒ **sidecar 起来之前** `gateway_get_token`
/// 只能返回 `Ok(None)`。
///
/// ⇒ 现在它是**自由函数**，构造期（`from_resource_dir`）也能调
/// ⇒ `gateway_get_token` 从第一秒起就有答案。
///
/// ⚠️ 落盘位置与 sidecar 的 `~/.clawdao/agent-server.token` **不是同一个**
///   （sidecar 那份是 Bun 侧自己生成的，见 `packages/clawdao/src/server/auth.ts`）——
///   **以 Rust 这份为准**：它是 `PI_GATEWAY_TOKEN` 注入的值，
///   环境变量优先于落盘文件 ⇒ sidecar 认的就是它。
fn resolve_or_create_token(service_name: &str) -> String {
    if let Some(persisted) = load_persisted_token(service_name) {
        return persisted;
    }
    let token = uuid::Uuid::new_v4().to_string();
    let _ = persist_token(service_name, &token);
    token
}

fn persist_token(service_name: &str, token: &str) -> Result<(), std::io::Error> {
    let path = token_file_path(service_name).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::Other, "home directory not found")
    })?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, token)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = fs::metadata(&path)?.permissions();
        perm.set_mode(0o600);
        let _ = fs::set_permissions(&path, perm);
    }
    Ok(())
}

fn delete_persisted_token(service_name: &str) -> Result<(), std::io::Error> {
    if let Some(path) = token_file_path(service_name) {
        let _ = fs::remove_file(&path);
    }
    Ok(())
}

// ── env file persistence (v1.0.30 W3 风险 17, plan 058 §3) ─────────────
//
// Service-scoped dotenv file: `~/.clawdao/services/<name>.env`.
//
// Why this exists: previously the parent's `process.env` (which may
// contain LLM API keys from a dev shell) was passed straight through
// to the sidecar child. That:
//   (a) leaks keys into `/proc/<pid>/environ` for any process that
//       can read our pid (same uid only, but the sidecar and clawdao
//       are both same-uid),
//   (b) makes the keys non-portable — they vanish on reboot and
//       aren't visible to the renderer for the settings UI,
//   (c) is invisible to the audit log (we never know when a key was
//       used).
//
// This module replaces that with a file-scoped dotenv: keys are
// written once, restricted to 0600 (Unix) / DACL-restricted (Windows),
// and read by `load_persisted_env` on every spawn. The renderer's
// settings UI can read it via the `services/<name>/env` API.

fn env_file_path(service_name: &str) -> Option<PathBuf> {
    Some(
        clawdao_config_home()
            .join("services")
            .join(format!("{}.env", service_name)),
    )
}

/// Parse a simple dotenv file. Supports `KEY=VALUE` per line, `#`
/// comments, blank lines. No quoting / escaping / multiline — these
/// are LLM API keys, not user-authored config. Returns the keys
/// that were *actually* present (missing file is `Some(empty_map)`).
fn parse_dotenv(contents: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            out.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    out
}

/// Render a key→value map as a dotenv file. Existing keys not in
/// `entries` are dropped (the file becomes the canonical source).
fn render_dotenv(entries: &HashMap<String, String>) -> String {
    let mut out = String::new();
    out.push_str("# Auto-generated by clawdao. Do not edit — run `clawdao services env set`.\n");
    // Stable order: alphabetical by key.
    let mut keys: Vec<&String> = entries.keys().collect();
    keys.sort();
    for k in keys {
        out.push_str(k);
        out.push('=');
        out.push_str(&entries[k]);
        out.push('\n');
    }
    out
}

fn load_persisted_env(service_name: &str) -> HashMap<String, String> {
    let Some(path) = env_file_path(service_name) else {
        return HashMap::new();
    };
    match fs::read_to_string(&path) {
        Ok(raw) => parse_dotenv(&raw),
        Err(_) => HashMap::new(),
    }
}

/// Write a single key/value to the service env file (0600). Re-reads
/// the existing file first so other keys are preserved. Idempotent:
/// setting the same key twice is a no-op semantically.
fn persist_env_var(
    service_name: &str,
    key: &str,
    value: &str,
) -> Result<(), std::io::Error> {
    let path = env_file_path(service_name).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::Other, "home directory not found")
    })?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut entries = load_persisted_env(service_name);
    entries.insert(key.to_string(), value.to_string());
    fs::write(&path, render_dotenv(&entries))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = fs::metadata(&path)?.permissions();
        perm.set_mode(0o600);
        let _ = fs::set_permissions(&path, perm);
    }
    Ok(())
}

fn delete_persisted_env(service_name: &str) {
    if let Some(path) = env_file_path(service_name) {
        let _ = fs::remove_file(&path);
    }
}

/// Newest modification time found anywhere under `dir`, or `None` when
/// the directory does not exist / cannot be read. Used by the dev
/// stale-bundle guard (plan 044 follow-up).
#[cfg_attr(not(dev), allow(dead_code))]
fn newest_mtime_under(dir: &Path) -> Option<std::time::SystemTime> {
    let mut newest: Option<std::time::SystemTime> = None;
    let read_dir = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return None,
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        let candidate = if file_type.is_dir() {
            newest_mtime_under(&path)
        } else if file_type.is_file() {
            match fs::metadata(&path).and_then(|m| m.modified()) {
                Ok(t) => Some(t),
                Err(_) => continue,
            }
        } else {
            continue;
        };
        if let Some(candidate) = candidate {
            newest = Some(match newest {
                Some(cur) => cur.max(candidate),
                None => candidate,
            });
        }
    }
    newest
}

/// True when any file under `src_dir` is newer than the compiled
/// `entry` artifact (or `entry` is missing while a source tree ships).
/// Mirrors the whole-`src/` comparison in
/// `setup-embedded-services.cjs::setupServiceSource`.
#[cfg_attr(not(dev), allow(dead_code))]
fn embedded_bundle_stale(src_dir: &Path, entry: &Path) -> bool {
    if !src_dir.is_dir() {
        // Remote-only / source-less service layout: nothing to compare.
        return false;
    }
    if !entry.exists() {
        return true;
    }
    let entry_mtime = match fs::metadata(entry).and_then(|m| m.modified()) {
        Ok(t) => t,
        Err(_) => return true,
    };
    newest_mtime_under(src_dir)
        .map(|src| src > entry_mtime)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Helper: synthesize a fake `<service>/{deps,node_modules}` tree
    /// under a temp dir. Returns (root, deps_nm_path).
    ///
    /// ⚠️ `tag` 必须是**每个测试各自唯一**的（v1.0.33 修 flaky）：
    /// 此前路径只按进程 ID 命名，同进程内所有调用者共用一个目录，
    /// 而本函数开头就 `remove_dir_all(&root)`。Rust 默认多线程跑测试 ⇒
    /// 两个测试并发时，B 会把 A 正在用的目录整个删掉，A 随后的
    /// `read_to_string(link.join("hono"))` 报 `NotFound`。
    /// 实测约 1/4 概率随机失败（`cargo test --lib` 连跑三次才复现一次），
    /// 与业务代码无关 —— 但它让"全量回归"这个验证手段本身不可信。
    fn make_fake_service_tree(tag: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "clawdao-test-ensure-link-{}-{}",
            std::process::id(),
            tag,
        ));
        let deps_nm = root.join("deps").join("node_modules");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&deps_nm).unwrap();
        std::fs::write(deps_nm.join("hono"), b"fake hono").unwrap();
        (root, deps_nm)
    }

    #[test]
    fn ensure_node_modules_link_creates_symlink_on_unix() {
        if cfg!(target_os = "windows") {
            return; // symlink branch is Unix-only
        }
        let (root, deps_nm) = make_fake_service_tree("creates_symlink");
        ensure_node_modules_link(&root, &deps_nm);
        let link = root.join("node_modules");
        let meta = std::fs::symlink_metadata(&link).expect("link should exist");
        assert!(meta.file_type().is_symlink(), "expected symlink, got something else");
        // The link target should be the relative `deps/node_modules`.
        let target = std::fs::read_link(&link).unwrap();
        assert_eq!(target, std::path::PathBuf::from("deps/node_modules"));
        // Walking through the link should let us read the `hono` file.
        let hono = std::fs::read_to_string(link.join("hono")).unwrap();
        assert_eq!(hono, "fake hono");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_node_modules_link_is_idempotent() {
        if cfg!(target_os = "windows") {
            return;
        }
        let (root, deps_nm) = make_fake_service_tree("idempotent");
        // First call creates the symlink.
        ensure_node_modules_link(&root, &deps_nm);
        // Capture the link target.
        let link = root.join("node_modules");
        let original = std::fs::read_link(&link).unwrap();
        // Second call must not change the target (no error, no overwrite).
        ensure_node_modules_link(&root, &deps_nm);
        let after = std::fs::read_link(&link).unwrap();
        assert_eq!(original, after);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_node_modules_link_noop_when_deps_missing() {
        if cfg!(target_os = "windows") {
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "clawdao-test-ensure-link-nodeps-{}",
            std::process::id(),
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        // deps/node_modules intentionally absent
        ensure_node_modules_link(&root, &root.join("deps/node_modules"));
        // No link / no error — function must be a no-op.
        assert!(!root.join("node_modules").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Helper: synthesize a fake service tree that ALSO declares a
    /// dependency in its own `package.json`, so the staleness comparison
    /// has something to compare.
    ///
    /// Layout:
    ///   <root>/package.json            → declares `hono`
    ///   <root>/deps/node_modules/hono/ → package.json with `version`
    fn make_fake_service_tree_with_declared_dep(
        tag: &str,
        deps_version: &str,
    ) -> (std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "clawdao-test-ensure-link-dep-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = std::fs::remove_dir_all(&root);
        let deps_nm = root.join("deps").join("node_modules");
        std::fs::create_dir_all(deps_nm.join("hono")).unwrap();
        std::fs::write(
            deps_nm.join("hono").join("package.json"),
            format!(r#"{{"name":"hono","version":"{}"}}"#, deps_version),
        )
        .unwrap();
        std::fs::write(
            root.join("package.json"),
            br#"{"name":"@clawdao/agent-server","dependencies":{"hono":"2.0.0"}}"#,
        )
        .unwrap();
        (root, deps_nm)
    }

    /// The 2026-10-21 regression: Tauri's dev resource copy does not carry
    /// the source tree's `node_modules -> deps/node_modules` link over, so
    /// the staged tree keeps whatever real directory it had before (pi
    /// 0.80.10) and that fossil shadows the freshly staged
    /// `deps/node_modules` (pi 1.3.0) → sidecar dies with
    /// `SyntaxError: ... does not provide an export named
    /// 'createPowerShellTool'`.
    ///
    /// The runtime must therefore detect the drift and rebuild the link.
    #[test]
    fn ensure_node_modules_link_replaces_stale_staged_tree() {
        if cfg!(target_os = "windows") {
            return; // the symlink branch is Unix-only
        }
        let (root, deps_nm) = make_fake_service_tree_with_declared_dep("stale", "2.0.0");
        // Stage a fossil: a real directory holding an OLDER version.
        let staged = root.join("node_modules");
        std::fs::create_dir_all(staged.join("hono")).unwrap();
        std::fs::write(
            staged.join("hono").join("package.json"),
            br#"{"name":"hono","version":"0.1.0"}"#,
        )
        .unwrap();

        ensure_node_modules_link(&root, &deps_nm);

        let meta = std::fs::symlink_metadata(&staged).expect("node_modules should exist");
        assert!(
            meta.file_type().is_symlink(),
            "a stale staged tree must be replaced by a link, got {:?}",
            meta.file_type()
        );
        assert_eq!(
            std::fs::read_link(&staged).unwrap(),
            std::path::PathBuf::from("deps/node_modules")
        );
        // Walking through the link now sees the CURRENT version.
        let version = pkg_version(&staged.join("hono")).expect("hono should resolve");
        assert_eq!(version, "2.0.0");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The counterpart guard: a staged tree that already agrees with
    /// `deps/node_modules` must be left alone. Without this, every start
    /// would delete and rebuild a 200+ MB tree.
    #[test]
    fn ensure_node_modules_link_keeps_in_sync_staged_tree() {
        let (root, deps_nm) = make_fake_service_tree_with_declared_dep("in-sync", "2.0.0");
        let staged = root.join("node_modules");
        std::fs::create_dir_all(staged.join("hono")).unwrap();
        std::fs::write(
            staged.join("hono").join("package.json"),
            br#"{"name":"hono","version":"2.0.0"}"#,
        )
        .unwrap();

        ensure_node_modules_link(&root, &deps_nm);

        let meta = std::fs::symlink_metadata(&staged).expect("node_modules should exist");
        assert!(
            meta.is_dir() && !meta.file_type().is_symlink(),
            "an in-sync staged tree must be left as-is (no churn per start)"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A link that points somewhere else (e.g. an absolute path left over
    /// from another machine, or a tree that has since been replaced) must
    /// be re-pointed at the current deps tree.
    #[test]
    fn ensure_node_modules_link_repoints_wrong_link() {
        if cfg!(target_os = "windows") {
            return;
        }
        let (root, deps_nm) = make_fake_service_tree("repoint");
        let link = root.join("node_modules");
        // A link to a directory that exists but is NOT the deps tree.
        let elsewhere = root.join("somewhere-else");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &link).unwrap();

        ensure_node_modules_link(&root, &deps_nm);

        assert!(
            resolves_to(&link, &deps_nm),
            "the link must end up resolving to deps/node_modules"
        );
        assert_eq!(
            std::fs::read_link(&link).unwrap(),
            std::path::PathBuf::from("deps/node_modules")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A package missing from one side only also counts as drift.
    #[test]
    fn deps_version_diff_detects_drift() {
        let (root, deps_nm) = make_fake_service_tree_with_declared_dep("diff", "2.0.0");
        let staged = root.join("node_modules");
        std::fs::create_dir_all(&staged).unwrap();

        // Nothing staged → the dep is missing on one side → drift.
        assert!(deps_version_diff(&staged, &deps_nm, &root).is_some());

        // Same version on both sides → no drift.
        std::fs::create_dir_all(staged.join("hono")).unwrap();
        std::fs::write(
            staged.join("hono").join("package.json"),
            br#"{"name":"hono","version":"2.0.0"}"#,
        )
        .unwrap();
        assert!(deps_version_diff(&staged, &deps_nm, &root).is_none());

        // Different version → drift.
        std::fs::write(
            staged.join("hono").join("package.json"),
            br#"{"name":"hono","version":"1.0.0"}"#,
        )
        .unwrap();
        assert!(deps_version_diff(&staged, &deps_nm, &root).is_some());

        // No declared dependencies → nothing to judge → no drift.
        let bare = std::env::temp_dir().join(format!(
            "clawdao-test-ensure-link-bare-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&bare);
        std::fs::create_dir_all(&bare).unwrap();
        assert!(deps_version_diff(&bare, &deps_nm, &bare).is_none());

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&bare);
    }

    #[test]
    fn host_os_string_is_known_value() {
        let s = host_os_string();
        assert!(["darwin", "linux", "win32"].contains(&s.as_str()));
    }

    #[test]
    fn host_arch_string_is_known_value() {
        let s = host_arch_string();
        assert!(["aarch64", "x86_64", "x64"].contains(&s.as_str()));
    }

    #[test]
    fn is_port_in_use_returns_false_for_unbound_high_port() {
        // Pick a port that's almost certainly free. If something happens
        // to be listening on it (highly unlikely on a CI runner), the
        // test fails honestly instead of being silently skipped.
        assert!(!is_port_in_use(39111));
    }

    #[test]
    fn wait_for_port_free_returns_immediately_when_unused() {
        let start = Instant::now();
        assert!(wait_for_port_free(39112, Duration::from_secs(1)));
        assert!(start.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn service_registry_empty_list_initially() {
        let reg = ServiceRegistry::new();
        assert!(reg.list().is_empty());
    }

    #[test]
    fn service_info_serializes_to_camel_case() {
        let info = ServiceInfo {
            name: "test".to_string(),
            version: "0.0.1".to_string(),
            status: ServiceStatus::Running,
            port: 5291,
            hostname: "127.0.0.1".to_string(),
            pid: Some(42),
            token: Some("abc".to_string()),
            started_at: None,
            error: None,
        };
        let s = serde_json::to_string(&info).unwrap();
        assert!(s.contains("\"port\":5291"), "got: {}", s);
        assert!(s.contains("\"startedAt\":null"), "got: {}", s);
    }

    /// In dev mode `cargo tauri dev` runs the binary from
    /// `target/debug/`, so `tauri::path::resource_dir()` points at the
    /// cargo target (which has no `embedded/` dir). `find_manifest_path`
    /// must therefore fall back to the **installed npm package path**
    /// (`node_modules/@clawdao/clawdao/manifest.json`) or the repo copy
    /// (`packages/clawdao/manifest.json`).
    /// This test pins that behavior: when `resource_dir = None` and the
    /// test is run from anywhere inside the repo, the `agent-server`
    /// manifest should be found — and it must be one of those two
    /// locations, **never** the old `resources/embedded/agent-server/`
    /// (that path no longer exists after plan 076 S1.1).
    #[test]
    fn find_manifest_path_walks_up_cwd_in_dev() {
        let path = find_manifest_path("agent-server", None);
        assert!(
            path.is_some(),
            "find_manifest_path failed to locate agent-server manifest from cwd {:?}",
            std::env::current_dir().ok()
        );
        let p = path.unwrap();
        let s = p.to_string_lossy().replace('\\', "/");
        assert!(
            s.contains("node_modules/@clawdao/clawdao/manifest.json")
                || s.contains("packages/clawdao/manifest.json"),
            "expected the npm-package path or the repo copy, got: {}",
            p.display()
        );
        assert!(p.exists(), "manifest path does not exist: {}", p.display());
    }

    /// Same fallback but for the `Some(resource_dir)` case where the
    /// resource_dir is the cargo target dir (dev case). The cwd walk
    /// should still succeed.
    #[test]
    fn find_manifest_path_falls_back_when_resource_dir_is_cargo_target() {
        let target_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("target")
            .join("debug");
        let path = find_manifest_path("agent-server", Some(&target_dir));
        assert!(
            path.is_some(),
            "expected cwd walk to find the manifest when resource_dir points at cargo target. target={:?}",
            target_dir
        );
    }

    // ── embedded_bundle_stale (plan 044 dev-loop guard) ─────────────
    fn make_bundle_tree(tag: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "clawdao-test-bundle-stale-{}-{}",
            tag,
            std::process::id(),
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src").join("extensions")).unwrap();
        std::fs::create_dir_all(root.join("bin")).unwrap();
        root
    }

    #[test]
    fn embedded_bundle_stale_true_when_src_newer() {
        let root = make_bundle_tree("src-newer");
        let entry = root.join("bin").join("launcher.js");
        let src = root.join("src").join("extensions").join("plan.ts");
        std::fs::write(&entry, b"entry").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        std::fs::write(&src, b"src").unwrap();
        assert!(embedded_bundle_stale(&root.join("src"), &entry));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn embedded_bundle_stale_false_when_entry_newer() {
        let root = make_bundle_tree("entry-newer");
        let entry = root.join("bin").join("launcher.js");
        let src = root.join("src").join("extensions").join("plan.ts");
        std::fs::write(&src, b"src").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        std::fs::write(&entry, b"entry").unwrap();
        assert!(!embedded_bundle_stale(&root.join("src"), &entry));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn embedded_bundle_stale_true_when_entry_missing() {
        let root = make_bundle_tree("entry-missing");
        let entry = root.join("bin").join("launcher.js");
        assert!(embedded_bundle_stale(&root.join("src"), &entry));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn embedded_bundle_stale_false_when_src_tree_absent() {
        let root = std::env::temp_dir().join(format!(
            "clawdao-test-bundle-stale-nosrc-{}",
            std::process::id(),
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        // No src/ shipped (remote-style layout) → nothing to compare.
        assert!(!embedded_bundle_stale(
            &root.join("src"),
            &root.join("bin").join("launcher.js")
        ));
        let _ = std::fs::remove_dir_all(&root);
    }

    // ── v1.0.30 W3 风险 17 — env file persistence tests ───────────

    #[test]
    fn parse_dotenv_basic() {
        let m = parse_dotenv("FOO=bar\nBAZ=qux\n");
        assert_eq!(m.get("FOO"), Some(&"bar".to_string()));
        assert_eq!(m.get("BAZ"), Some(&"qux".to_string()));
        assert_eq!(m.len(), 2);
    }

    #[test]
    fn parse_dotenv_skips_comments_and_blanks() {
        let m = parse_dotenv(
            "# top comment\n\nFOO=bar\n   \n  # indented comment\nBAZ=qux\n",
        );
        assert_eq!(m.get("FOO"), Some(&"bar".to_string()));
        assert_eq!(m.get("BAZ"), Some(&"qux".to_string()));
        assert_eq!(m.len(), 2);
    }

    #[test]
    fn parse_dotenv_overrides_on_duplicate() {
        // ponytail: last write wins, matches dotenv convention.
        let m = parse_dotenv("FOO=first\nFOO=second\n");
        assert_eq!(m.get("FOO"), Some(&"second".to_string()));
    }

    #[test]
    fn render_dotenv_stable_order() {
        let mut m = HashMap::new();
        m.insert("B_KEY".to_string(), "b".to_string());
        m.insert("A_KEY".to_string(), "a".to_string());
        let rendered = render_dotenv(&m);
        let a_pos = rendered.find("A_KEY").unwrap();
        let b_pos = rendered.find("B_KEY").unwrap();
        assert!(a_pos < b_pos, "A_KEY should come before B_KEY");
        assert!(rendered.starts_with("# Auto-generated"));
    }

    #[test]
    fn render_then_parse_roundtrip() {
        let mut m = HashMap::new();
        m.insert("OPENAI_API_KEY".to_string(), "sk-test-123".to_string());
        m.insert("ANTHROPIC_API_KEY".to_string(), "sk-ant-456".to_string());
        let rendered = render_dotenv(&m);
        let parsed = parse_dotenv(&rendered);
        assert_eq!(parsed.get("OPENAI_API_KEY"), Some(&"sk-test-123".to_string()));
        assert_eq!(parsed.get("ANTHROPIC_API_KEY"), Some(&"sk-ant-456".to_string()));
    }

    #[test]
    fn persist_env_var_writes_0600_on_unix() {
        // Override CLAWDAO_HOME (not HOME — polluting HOME breaks
        // parallel tests that read /tmp via std::env::temp_dir()
        // semantics; see ensure_node_modules_link for the colliding
        // case). clawdao_config_home() respects CLAWDAO_HOME.
        // env::set_var is not thread-safe; serialize with a Mutex.
        #[cfg(unix)]
        {
            use std::sync::Mutex;
            static CLAWDAO_HOME_LOCK: Mutex<()> = Mutex::new(());
            let _g = CLAWDAO_HOME_LOCK.lock().unwrap();
            let tmp = std::env::temp_dir().join(format!(
                "clawdao-env-test-{}-{}",
                std::process::id(),
                chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ));
            std::fs::create_dir_all(&tmp).unwrap();
            let prev = std::env::var_os("CLAWDAO_HOME");
            std::env::set_var("CLAWDAO_HOME", &tmp);
            persist_env_var("test-svc", "MY_KEY", "v1").unwrap();
            persist_env_var("test-svc", "OTHER_KEY", "v2").unwrap();
            let raw =
                std::fs::read_to_string(env_file_path("test-svc").unwrap()).unwrap();
            let parsed = parse_dotenv(&raw);
            assert_eq!(parsed.get("MY_KEY"), Some(&"v1".to_string()));
            assert_eq!(parsed.get("OTHER_KEY"), Some(&"v2".to_string()));
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(env_file_path("test-svc").unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "env file must be 0600, got {mode:o}");
            if let Some(prev) = prev {
                std::env::set_var("CLAWDAO_HOME", prev);
            } else {
                std::env::remove_var("CLAWDAO_HOME");
            }
            let _ = std::fs::remove_dir_all(&tmp);
        }
    }
}
fn drain_child_stdio(child: &mut Child) -> (String, String) {
    use std::io::Read;
    use std::sync::Arc;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    let stderr_h = child.stderr.take();
    let stdout_h = child.stdout.take();

    let stderr_buf = Arc::new(Mutex::new(String::new()));
    let stdout_buf = Arc::new(Mutex::new(String::new()));

    let s_buf = stderr_buf.clone();
    let _s_join = stderr_h.map(|mut f| {
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = f.read_to_string(&mut s);
            if let Ok(mut g) = s_buf.lock() {
                *g = s;
            }
        })
    });

    let o_buf = stdout_buf.clone();
    let _o_join = stdout_h.map(|mut f| {
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = f.read_to_string(&mut s);
            if let Ok(mut g) = o_buf.lock() {
                *g = s;
            }
        })
    });

    // 500ms ceiling on the drain. After child.kill() closes pipes
    // the readers' read_to_string calls return on EOF. The poll loop
    // is purely a watchdog — we explicitly do NOT join() so the cap
    // is enforced even if the child somehow holds an FD open past
    // SIGKILL.
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(500) {
        std::thread::sleep(Duration::from_millis(50));
    }

    let stderr_dump = stderr_buf.lock().map(|s| s.clone()).unwrap_or_default();
    let stdout_dump = stdout_buf.lock().map(|s| s.clone()).unwrap_or_default();

    (stderr_dump, stdout_dump)
}

fn format_sidecar_diag(stderr: &str, stdout: &str) -> String {
    // Trim heavy startup chatter to a tail-800 snippet so the diag line
    // stays under a few hundred chars; the full version is in the
    // child's own log file (~/.clawdao/logs/agent-server.log).
    let trim = |s: &str| -> String {
        let last = s.trim();
        if last.len() > 800 {
            format!("…{}", &last[last.len() - 800..])
        } else {
            last.to_string()
        }
    };
    let mut parts = Vec::new();
    if !stderr.trim().is_empty() {
        parts.push(format!("stderr=\"{}\"", trim(stderr)));
    }
    if !stdout.trim().is_empty() {
        parts.push(format!("stdout=\"{}\"", trim(stdout)));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" Sidecar output: {}", parts.join("; "))
    }
}

// ── P0-4：密钥不进 sidecar / shell 子进程 env ──────────────────
#[cfg(test)]
mod p0_4_secret_env_tests {
    use super::{filter_inherited_env, is_secret_env_name, LLM_API_KEY_ENV_VARS};

    fn vars(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    /// ⭐ 每一个 `LLM_API_KEY_ENV_VARS` 都必须被判为敏感 ——
    /// 否则「不再逐条 insert」这个修正就只是修了一半
    /// （漏掉的那个仍会从父进程继承进 sidecar 的 env）。
    #[test]
    fn every_llm_key_env_var_is_secret() {
        for key in LLM_API_KEY_ENV_VARS {
            assert!(
                is_secret_env_name(key),
                "{key} 必须被判为敏感项（否则它会从父进程继承进 sidecar 的 env）"
            );
        }
    }

    #[test]
    fn gateway_token_is_secret() {
        assert!(is_secret_env_name("PI_GATEWAY_TOKEN"));
        assert!(is_secret_env_name("HF_TOKEN"));
        assert!(is_secret_env_name("aws_secret_access_key"));
        assert!(is_secret_env_name("DB_PASSWORD"));
    }

    #[test]
    fn non_secret_vars_are_kept() {
        for key in [
            "PATH",
            "HOME",
            "LANG",
            "CLAWDAO_HOME",
            "CLAWDAO_SKILLS_DIR",
            "PORT",
            "HOSTNAME",
        ] {
            assert!(!is_secret_env_name(key), "{key} 不应被判为敏感项");
        }
    }

    #[test]
    fn filter_inherited_env_drops_only_secrets() {
        let out = filter_inherited_env(vars(&[
            ("PATH", "/usr/bin:/bin"),
            ("HOME", "/Users/x"),
            ("ANTHROPIC_API_KEY", "sk-ant-leak"),
            ("PI_GATEWAY_TOKEN", "tok-leak"),
            ("OPENAI_API_KEY", "sk-leak"),
        ]));
        assert_eq!(out.get("PATH"), Some(&"/usr/bin:/bin".to_string()));
        assert_eq!(out.get("HOME"), Some(&"/Users/x".to_string()));
        for leaked in ["ANTHROPIC_API_KEY", "PI_GATEWAY_TOKEN", "OPENAI_API_KEY"] {
            assert!(
                !out.contains_key(leaked),
                "{leaked} 不得从父进程下传给 sidecar"
            );
        }
    }
}
