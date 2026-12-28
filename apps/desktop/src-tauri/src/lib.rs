// v2.11 module grouping (logical, not physical):
//   core:   agent_runtime, dao_bus, commands, core, port_allocator, process_registry, task
//   shell:  capture, shortcut, tray, voice, windows
//
// ⭐ plan 076 W6：`database`（Rust 的业务 DB 层）已**整族退役** ——
//   Rust 不再打开业务库，也不再拥有业务 DTO / schema。
//   业务库（`clawdao.db`）的唯一所有者是 sidecar（`packages/clawdao/`）。
//   本文件顶部（`core:` 那一行）原先列着 `database`，已随之删除。
//
// Business modules are physically inside src-tauri/src/ in v2.11. Future
// versions may move them to extensions/ subdirectories. See
// docs/development-plan.md §3.2 for boundary definitions.
pub mod agent_runtime;
pub mod dao_bus;
pub mod core;
pub mod capture;
// plan 197 §19 B 线 —— computer-use 原语（截屏 / 控件树 / 输入注入 / 采样验证）。
// ⭐ 只在 macOS 真实现，其它平台如实报「未实现」（见模块头 §19.0 #3）。
pub mod computer_use;
pub mod employee;
// 连接（端口 / 进程）监控与清理 —— 前端 src/features/endpoints/
pub mod endpoints;
mod commands;
mod docker;
// ⭐ v1.0.33：dev / prod 的 gateway 端口分离（生产 5291 / 开发 5292）。
//   详见本模块顶部的注释：dev 与生产共用端口 ⇒ dev 一启动就把生产实例杀了。
pub mod gateway_port;
pub mod panic_hook;
mod im_gateway;
// ⭐ v1.0.34 plan 096 W2 — 「用哪个 JS 运行时拉起 sidecar」的**唯一真相源**
//   （打包版 .app 自带 bun；裸 `node` 在生产 PATH 上根本不存在）。
pub mod js_runtime;
pub mod lifecycle;
pub mod permissions;
mod port_allocator;
mod process_registry;
pub mod rate_limit;
mod global_shortcuts;
mod services;
mod tray;
mod voice;
mod windows;

// v1.0.31 — auth loopback server（彻底取代 deep-link plugin 的 clawdao:// 路径）。
// 监听 127.0.0.1:0 随机端口，ddn-hub 登录成功 POST 回调走这里。
// 详见 auth_loopback.rs 顶部注释。
mod auth_loopback;

// MCP commands re-exported from plugins

// v2.12 will move biz modules to extensions/ subdirectory
// See docs/plans/v2/2.11-test/2026-06-06-001-audit-refactor-plan.md §11.5.5

// Re-export types for integration tests
pub use core::bus::EmployeeChannel;
pub use dao_bus::{DaoModuleBus, DaoEvent, ModuleInfo, BusHealth, BusState};
// ⭐ plan 076 W6：Rust 侧**不再拥有业务 schema**（`src/database/` 整族已退役）。
//   ⇒ 下面这组 `Record` 类型（`AgentRecord` / `MemoryV2Record` / …）也随它一起没了 ——
//   它们是「Rust 的 DTO」，而业务 DTO 现在只有一份：sidecar 的
//   `packages/clawdao/src/server/commands/*`。
//   ⇒ **建表 / 读写业务库的唯一执行者**是 sidecar（`getMainDb()` → `applySchema()`），
//   详见 `packages/clawdao/src/server/schema.ts` 顶部注释。
pub use agent_runtime::{AgentRuntime, AgentInstance, AgentStatus, LocalServiceInstance};
pub use process_registry::{ProcessRegistry, ProcessInfo, ProcessKind};

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use crate::core::security::PolicyEngine;

pub struct AppState {
    pub dao_bus: DaoModuleBus,
    pub agent_runtime: crate::agent_runtime::AgentRuntime,
    pub process_registry: std::sync::Arc<ProcessRegistry>,
    pub wake_word: voice::WakeWordService,
    pub employee_channel: EmployeeChannel,
    pub policy_engine: PolicyEngine,
    pub im_gateway: im_gateway::IMGatewayManager,
    pub gateway: std::sync::Arc<commands::gateway::GatewayService>,
    // ⭐ 2026-10-22：`audit` 字段已随 `audit` 模块整体退役
    //   （审计日志由 sidecar 写 `<config home>/audit/YYYY-MM-DD.jsonl`，
    //   Rust 侧那份**零写入方** ⇒ 纯重复实现 ⇒ A13 双实现清零）。
    /// Plan 051 W1.2 — per-actor rate limit, 60 ops/min default.
    pub rate_limiter: std::sync::Arc<crate::rate_limit::RateLimiter>,
    // v1.0.31 — auth_loopback 通过 handle.manage() 直接管理（不在 AppState），
    // 因为 get_desktop_auth_port 命令用 tauri::State<Option<Arc<...>>> 提取。
    // 见下方 setup() 里的 manage(auth_loopback.clone())。
    // ⭐ plan 076 S1.10：toolbox 进程已整体删除（端点并入 sidecar），
    // 这里原本给它留的 Child handle 位置一并消失 —— sidecar 走
    // `services::embedded` 那套统一的进程登记表。
}

// Plan 062 W1.1 A2 — 18790 server-runtime (`@proj-airi/server-runtime`) 子进程
// owner 从 dev-server.mjs §4.5 转到 Tauri setup。dev 时探查
// `node_modules/@proj-airi/server-runtime/dist/bin/run.mjs`，用 system `node` 启动；
// production 当前不打包 server-runtime，预期 None（DaoModuleBus 的 retry 已兼容）。
//
// best-effort：失败不阻塞 app 启动；dev IM sidecar 在 hub 缺位时会停在
// `starting`，30s watchdog 兜底 kill；用户可手动 `tauri dev` 重启补救。
//
// ⭐⭐ v1.0.34 plan 096 W4 —— **production 现在也打包总线了**。
//
// 原来的注释「production 当前不打包 server-runtime，预期 None」是 IM 功能
// 在打包版**从来没能真正工作**的根因之一：出站方向（ClawDao → IM）必须经���
// 总线 ⇒ 打包版没有总线 ⇒ 「能收消息但回不回得去」。
//
// 现在有两条入口：
//   1. `<resource_dir>/embedded/server-runtime/run.mjs` —— 生产 .app 里的
//      **自包含 bundle**（由 `scripts/bundle-server-runtime.mjs` 生成）；
//   2. `node_modules/@proj-airi/server-runtime/dist/bin/run.mjs` —— dev 树。
//
// 运行时用 `js_runtime::resolve_js_runtime()` —— 与 IM sidecar **同一个**
// 解析器（打包版用自带 bun；dev 优先仓库里的 bun，再退系统 node）。
// ⭐ 顺带修掉原来的 `Command::new("which")`：Unix-only，且违反本仓 Rust 规范。
fn try_start_server_runtime(
    resource_dir: Option<&std::path::Path>,
) -> Option<(std::process::Child, String, String)> {
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    #[cfg(target_os = "windows")]
    use std::os::windows::process::CommandExt;
    #[cfg(unix)]
    use std::os::unix::process::CommandExt as _;

    // CREATE_NO_WINDOW (0x08000000) — 与其余 sidecar spawn 一致：
    // GUI-subsystem parent (clawdao.exe) spawn console-subsystem child (node.exe)
    // 不加这个 flag 会让 Windows materialize 新 console window。
    #[cfg(target_os = "windows")]
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // ── 入口候选 ────────────────────────────────────────────────────
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1. 生产 .app 里的自包含 bundle（plan 096 W4）
    if let Some(rd) = resource_dir {
        candidates.push(rd.join("embedded").join("server-runtime").join("run.mjs"));
    }

    // 2. dev 树：`node_modules/@proj-airi/server-runtime/dist/bin/run.mjs`
    //    从 cwd 与 exe 各自向上 walk parent 直到根。
    const REL_NM_FROM_REPO: &str =
        "node_modules/@proj-airi/server-runtime/dist/bin/run.mjs";
    let mut probes: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        probes.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            probes.push(parent.to_path_buf());
        }
    }
    for probe in probes {
        let mut dir: Option<&std::path::Path> = Some(probe.as_path());
        while let Some(d) = dir {
            candidates.push(d.join(REL_NM_FROM_REPO));
            dir = d.parent();
        }
    }

    let bin = candidates.into_iter().find(|p| p.exists());
    let bin = match bin {
        Some(p) => p,
        None => {
            eprintln!(
                "[server-runtime] entry not found; searched {:?} \
                 (production bundle is built by scripts/bundle-server-runtime.mjs)",
                REL_NM_FROM_REPO
            );
            return None;
        }
    };

    // ── 运行时 ──────────────────────────────────────────────────────
    // 与 IM sidecar 共用同一个解析器（打包版用 app 自带的 bun）。
    let runtime = match crate::js_runtime::resolve_js_runtime(resource_dir) {
        Some(rt) => rt,
        None => {
            eprintln!(
                "[server-runtime] no JS runtime found:\n{}",
                crate::js_runtime::js_runtime_diagnostic(resource_dir)
            );
            return None;
        }
    };

    eprintln!("[server-runtime] starting: {} {}", runtime.bin, bin.display());
    let mut cmd = Command::new(&runtime.bin);
    cmd.arg(&bin)
        .env("PORT", "18790")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    // process_group(0) 让 registry kill_process_group 时能杀整棵子树。
    #[cfg(unix)]
    cmd.process_group(0);

    match cmd.spawn() {
        Ok(child) => {
            eprintln!("[server-runtime] spawned pid={:?}", child.id());
            Some((
                child,
                runtime.bin.clone(),
                bin.to_string_lossy().into_owned(),
            ))
        }
        Err(e) => {
            eprintln!("[server-runtime] spawn failed: {}", e);
            None
        }
    }
}

pub fn run() {
    // ⭐⭐ v1.0.33 plan 061 W1 / P-1：**同步**把 panic 写进审计日志。
    //   必须**第一个**装：release profile 是 `panic = "abort"` ⇒ 任何异步 /
    //   fire-and-forget 的落盘都会丢事件 ⇒ hook 里同步写（见 panic_hook.rs）。
    //   装在 `run()` 的最前面 ⇒ 之后任何一次 panic 都会被记下。
    panic_hook::install();

    // v1.0.31 fixup (after 15271ff1 rustls-no-provider + ring pin) —
    // rustls 0.23 requires the application to install a crypto provider
    // before any Client is built. reqwest's `rustls-no-provider` feature
    // deliberately skips the install so we can pin ring (vs aws_lc_rs,
    // which fails on Windows ARM64). Without this call, the first
    // reqwest::Client::new() panics with "No provider set" and the
    // packaged app exits immediately on launch (windows / macOS / linux).
    // See Cargo.toml §"rustls = 0.23 ring" for the build-side rationale.
    let _ = rustls::crypto::ring::default_provider().install_default();

    // ⭐ 2026-12-28 —— bundle id 变更后的旧数据迁移，必须**先于** `tauri::Builder`：
    //   Tauri 2 在 `setup` 之前就已建好配置里的窗口，届时 WebView 已打开新的（空的）
    //   WebKit 目录、前端也可能已把空的 `store.bin` 读进内存 ⇒ 再搬盘就被覆写
    //   （真机：`store.bin` 从 77 KB / 25 key 变成 3 KB / 5 key）。
    //   永不 panic：失败只记日志，启动照常继续（旧目录原样保留）。
    let migration = core::bundle_migration::run_before_launch();
    migration.log_summary();

    let builder = tauri::Builder::default();

    // WebDriver support for E2E tests (macOS) — debug builds only.
    // The plugin starts an HTTP server inside the app; never ship it in release.
    #[cfg(debug_assertions)]
    let builder = builder.plugin(tauri_plugin_webdriver_automation::init());

    let builder = builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ));
    // Dev mode: skip the updater plugin entirely. Reason: `tauri dev`
    // launches the binary from `target/debug/clawdao` (or
    // `target/<triple>/<profile>/clawdao` when the monorepo's
    // `.cargo/config.toml` redirects target-dir). The plugin's
    // `extract_path_from_executable` then resolves to `target/debug/`
    // — NOT `/Applications/ClawDao.app` — so `install_inner` would
    // try to rename the cargo build output directory. Worse, if a
    // dev binary (Cargo.toml `1.0.30-rc1`) and a release binary
    // (`/Applications/ClawDao.app`, `1.0.30`) run side-by-side, both
    // register `net.clawdao` with LaunchServices, share the dock
    // icon, and the dev binary's update dialog keeps re-firing
    // forever because its `get_app_version` is `1.0.30-rc1` while
    // the server serves 1.0.30.
    //
    // Release builds still get the updater; `cfg!(debug_assertions)`
    // is `true` for `cargo run` / `cargo tauri dev` and `false` for
    // `cargo tauri build` / `cargo build --release`.
    //
    // ⭐⭐⭐ v1.0.34 / plan 120 —— **哨兵与插件注册在同一处**。
    //   `tauri_plugin_updater::UpdaterExt::updater()` 内部是
    //   `self.state::<UpdaterState>()` ⇒ **插件没注册时直接 panic**
    //   （`state() called before manage() for tauri_plugin_updater::UpdaterState`）。
    //   真机 2026-11-14 09:43:43 就崩在这里（审计日志 `kind=rust_panic`）：
    //   前端挂载后无条件 `invoke('check_app_update')` ⇒ debug 构建没有插件 ⇒ panic。
    //   ⇒ 命令侧用 `try_state::<UpdaterPluginMarker>()` **不 panic 地**探测
    //   插件是否在场（探针类型在插件里是私有的 ⇒ 用我们自己的哨兵）。
    #[cfg(not(debug_assertions))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::updater::UpdaterPluginMarker);
    // rustc 1.83+ sometimes flags the `let builder = builder` rebind
    // (the fluent chain start) as unused when the prior binding is
    // cfg-gated above — false positive, the binding is used by
    // `.setup()` / `.on_window_event()` / `.invoke_handler()` / `.run()`
    // further down. Suppress locally.
    #[allow(unused_variables)]
    let builder = builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    // ⭐ v1.0.37 / plan 157 —— 这里原来比的是 `shortcut.to_string()`
                    //   （mac 上是 "shift+super+KeyA"）与硬编码的 "CmdOrCtrl+Shift+A"
                    //   ⇒ **永远匹配不上** ⇒ 那 4 个全局快捷键注册了却从来没触发过。
                    //   现在改成按 `Shortcut` **值**查表（表在 managed state 里）。
                    global_shortcuts::emit_for_shortcut(
                        app,
                        shortcut,
                        event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed,
                    );
                })
                .build(),
        )
        // ⭐ v1.0.37 / plan 157 —— 全局快捷键绑定表（managed state）：
        //   启动时写默认四键；前端改键后用 `apply_global_shortcut_bindings` 覆盖。
        .manage(global_shortcuts::GlobalShortcutBindings::default())
        // v1.0.27 — Plan 36: 应用市场 deep link
        // 注册 clawdao:// scheme；macOS 写入 Info.plist CFBundleURLTypes
        // (tauri.conf.json plugins.deep-link.desktop.schemes + Info.plist 显式声明)，
        // dev 模式 Windows / Linux 运行时 register_all() 让 OS 找到 ClawDao。
        .plugin(tauri_plugin_deep_link::init())
        // MCP Bridge module for Model Context Protocol stdio servers
        // Note: MCP state is managed in plugins::mcp module
        .setup(|app| {
            let handle = app.handle();
            let app_dir = handle.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
            eprintln!("[App] app_data_dir: {:?}", app_dir);

            // ── Bootstrap: ensure all required directories exist ──────
            let bootstrap_report = core::bootstrap::run(&app_dir);
            bootstrap_report.log_summary();

            // Initialize server-runtime service

            // Initialize wake word service
            let model_dir = app_dir.join("models").join("wakeword");
            let wake_word = voice::WakeWordService::new(Some(&model_dir))
                .unwrap_or_else(|e| {
                    eprintln!("[WakeWord] Failed to initialize with models ({}), falling back to simulation mode", e);
                    voice::WakeWordService::new(None).expect("Failed to create wake word service")
                });
            wake_word.set_app_handle(handle.clone());

            // resource_dir is .app/Contents/Resources/ in production and
            // Used for embedded service resolution.
            // and gateway can resolve their bundled manifests/binaries.
            // ponytail: previously `GatewayService::new()` stored
            // `resource_dir = None`, so production launches (where cwd is
            // `/` and the exe sits under `.app/Contents/MacOS/`) couldn't
            // locate `embedded/agent-server/manifest.json`.
            let resource_dir = handle
                .path()
                .resource_dir()
                .ok()
                .map(|p| p.to_path_buf());
            let resource_dir_for_gateway = resource_dir.clone();

            // Plan 062 W1.1 A2 — owner 转移：18790 server-runtime 子进程
            // 由 Tauri setup 拉起（替代 dev-server.mjs §4.5）。同步 spawn 后
            // 立即返回 child，ready probe 在 block_on 内的 tokio 上下文做。
            // ⭐ v1.0.34 plan 096 W4：production 现在也打包总线了
            // （`Resources/embedded/server-runtime/run.mjs` 自包含 bundle），
            // 所以这里不再是"预期 None"—— 见 `try_start_server_runtime` 注释。
            let server_runtime_child = try_start_server_runtime(resource_dir.as_deref());

            tauri::async_runtime::block_on(async move {
                // ⭐ plan 076 W6：Rust 侧**不再打开业务库**（`Database::new` 及其
                //   `expect("Failed to initialize database")` 已随 `src/database/` 整族退役）。
                //   ⇒ 业务表由 **sidecar** 建：它启动时 `getMainDb()` → `applySchema()`
                //     → `cleanupMemoriesV2LegacyRows()`，失败即**启动中止**（语义与旧 Rust 一致）。
                //   ⇒ 路径完全一致（两边都指向 `app_data_dir()/clawdao.db`），
                //     见 `packages/clawdao/src/server/paths.ts`。
                let dao_bus = DaoModuleBus::new();

                // Plan 062 W1.1 A2 — server-runtime ready probe.
                // best-effort：失败仅 log，不阻塞；DaoModuleBus retry loop 仍负责
                // connect 重试。child 在 shared_registry 创建后再 register。
                let server_runtime_handle = if let Some((child, runtime_bin, entry)) = server_runtime_child {
                    let mut ready = false;
                    for _ in 0..10 {
                        if tokio::net::TcpStream::connect("127.0.0.1:18790")
                            .await
                            .is_ok()
                        {
                            ready = true;
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    }
                    if ready {
                        eprintln!("[server-runtime] ready on :18790");
                    } else {
                        eprintln!(
                            "[server-runtime] not ready after 5s; \
                             DaoBus retry will continue to probe."
                        );
                    }
                    Some((child, runtime_bin, entry))
                } else {
                    None
                };

                // v1.0.25 bug 005 — connect the module bus at startup so write_tx is set.
                // Retry loop: if the bus (ws://127.0.0.1:18790) is not running yet,
                // keep trying every 3s until connected. The cloned dao_bus shares
                // the same Arc<BusInner>, so connect() updates the single instance.
                {
                    let bus = dao_bus.clone();
                    tokio::spawn(async move {
                        // v1.0.25 bug 005/007 — retry up to 3 times then give up.
                        // The bus (ws://127.0.0.1:18790) is only available in dev mode;
                        // in production it won't be running, so endless retries just
                        // spam the console. User can manually reconnect via UI.
                        let max_attempts = 3;
                        for attempt in 1..=max_attempts {
                            match bus.connect("ws://127.0.0.1:18790/ws", "clawdao-desktop").await {
                                Ok(()) => {
                                    println!("[DaoBus] Connected to module bus at ws://127.0.0.1:18790/ws");
                                    return;
                                }
                                Err(e) => {
                                    if attempt == 1 {
                                        eprintln!("[DaoBus] module bus not available: {}. Giving up after {} attempts.", e, max_attempts);
                                    }
                                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                                }
                            }
                        }
                    });
                }

                // ponytail: 一个 registry 实例包成 Arc，AgentRuntime 和 AppState 都拿到
                // 同一个 Arc — 任何一边 register 的进程，另一边的 kill_all 也能看见。
                let shared_registry = std::sync::Arc::new(ProcessRegistry::new());

                // Plan 062 W1.1 A2 — register server-runtime child for unified
                // kill on app exit. ready 不强制要求（bus 启动后仍可能 listen），
                // 这里 best-effort register；Child 在 shared_registry Drop 时 kill。
                if let Some((child, runtime_bin, entry)) = server_runtime_handle {
                    shared_registry.register(
                        "server-runtime",
                        ProcessKind::Other,
                        Some(18790),
                        runtime_bin,
                        vec![entry],
                        child,
                    );
                }

                // Plan 062 W1.1 B — 进程信号兜底清理。
                // vscode 关 terminal / Ctrl+C / kill -TERM 时，外部信号可能让 Tauri
                // 来不及走 Destroyed → process_registry.kill_all() → spawn 的子进程
                // （server-runtime 等）变孤儿。拦截 SIGINT/SIGTERM/SIGHUP 后主动
                // kill_all，再让 Tauri 自然退出。SIGKILL 不可拦截（OS ceiling）。
                // ponytail: 不调 process::exit() — 让 destroy handler 继续清理 DB /
                // tray / 其它子 runtime；signal handler 只是子进程兜底。
                #[cfg(unix)]
                {
                    let registry_for_signal = shared_registry.clone();
                    let app_for_signal = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        use tokio::signal::unix::{signal, SignalKind};
                        let (Ok(mut term), Ok(mut int), Ok(mut hup)) = (
                            signal(SignalKind::terminate()),
                            signal(SignalKind::interrupt()),
                            signal(SignalKind::hangup()),
                        ) else {
                            eprintln!("[signal] failed to install unix signal handlers");
                            return;
                        };
                        let reason = tokio::select! {
                            _ = term.recv() => "SIGTERM",
                            _ = int.recv()  => "SIGINT",
                            _ = hup.recv()  => "SIGHUP",
                        };
                        eprintln!("[signal] {reason} received — killing children + exiting");
                        // ⭐ v1.0.41 follow-up：统一清理（含 sidecar —— 它的 Child 在
                        // GatewayService 内部，不在 registry；旧 kill_all 漏掉它）。
                        // 信号若在 setup 期间到达（AppState 尚未 manage）⇒ 兜底只杀 registry。
                        if let Some(state) = app_for_signal.try_state::<AppState>() {
                            lifecycle::shutdown_child_processes(
                                &state.process_registry,
                                &state.agent_runtime,
                                &state.gateway,
                            );
                        } else {
                            registry_for_signal.kill_all();
                        }
                        // std::process::exit 跳 Drop 与 RunEvent::Exit ⇒ 清理必须在本
                        // task 内完成；SIGKILL 不可拦截（OS ceiling）。
                        std::process::exit(0);
                    });
                }
                #[cfg(target_os = "windows")]
                {
                    let registry_for_signal = shared_registry.clone();
                    let app_for_signal = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = tokio::signal::ctrl_c().await;
                        eprintln!("[signal] Ctrl+C received — killing children + exiting");
                        if let Some(state) = app_for_signal.try_state::<AppState>() {
                            lifecycle::shutdown_child_processes(
                                &state.process_registry,
                                &state.agent_runtime,
                                &state.gateway,
                            );
                        } else {
                            registry_for_signal.kill_all();
                        }
                        std::process::exit(0);
                    });
                }

                let agent_runtime = crate::agent_runtime::AgentRuntime::with_registry(shared_registry.clone());
                let employee_channel = EmployeeChannel::new();
                let mut policy_engine = PolicyEngine::new();
                // Plan 056 §6.2 — load the inline default policy at
                // startup so the engine actually has rules. Previously
                // this was empty → every operation returned Allow.
                policy_engine.load_inline_default();
                let im_gateway = im_gateway::IMGatewayManager::with_resource_dir(
                    resource_dir_for_gateway.clone(),
                );
                let gateway = commands::gateway::GatewayService::from_resource_dir(resource_dir_for_gateway.as_deref());

                let rate_limiter = std::sync::Arc::new(crate::rate_limit::RateLimiter::default());

                // v1.0.31 — auth loopback：spawn TCP listener → AppState 持有。
                // 端口是运行时确定的，前端通过 get_desktop_auth_port 命令拉取。
                // 启动失败时降级（None）— 前端会看到 port=0，登录按钮 fallback 到
                // 老的 deep-link 路径（即便 macOS 仍可能崩，至少 Windows/Linux 还能用）。
                let auth_loopback = match auth_loopback::AuthLoopbackService::start(handle.clone()).await {
                    Ok(svc) => {
                        eprintln!("[auth-loopback] serving on 127.0.0.1:{}", svc.port());
                        Some(std::sync::Arc::new(svc))
                    }
                    Err(e) => {
                        eprintln!("[auth-loopback] FAILED to start: {e} — login callback via deep-link fallback");
                        None
                    }
                };

                handle.manage(AppState {
                    dao_bus,
                    agent_runtime,
                    process_registry: shared_registry.clone(),
                    wake_word,
                    employee_channel,
                    policy_engine,
                    im_gateway,
                    gateway: Arc::new(gateway.clone()),
                    rate_limiter,
                });

                // Also manage gateway directly so commands can use tauri::State directly
                handle.manage(Arc::new(gateway));

                // v1.0.31 — 同上，让 get_desktop_auth_port 命令能 tauri::State<Option<Arc<...>>> 拿到。
                // Option 是为了让 Rust 启动失败时优雅降级（前端拿 port=0）。
                handle.manage(auth_loopback.clone());

                // 应用 Project 进程运行时（spawn/kill/pid/端口探测/状态事件）
            });
            
            // Initialize system tray
            if let Err(e) = tray::init_tray(handle) {
                eprintln!("[Tray] Failed to initialize: {}", e);
            }

            // Start ClawDao server-runtime in background
            let state = handle.state::<AppState>();

            // ponytail: auto-start the Pi HTTP Gateway (5291).
            // Until this call existed, the renderer
            // hit `127.0.0.1:5291` dead-on-arrival on every fresh
            // launch — see screenshot 2026-07-18 from
            // `ceo-chat` reporting "处理失败: Load failed" with no
            // log info, because the gateway boot was never wired to
            // Tauri `setup()`. `ServiceRegistry::start_all` is
            // `#[allow(dead_code)]`; the explicit instance below is
            // the only path that actually runs.
            //
            // Best-effort: a sidecar crash must NEVER block app launch.
            // The renderer's
            // <GatewayStatusChip /> (added 2026-07-18 alongside this
            // call) gives the user a manual retry affordance when
            // boot fails.
            // Best-effort, **non-blocking**: the previous version called
            // `pi_state.start()` directly on the setup() thread, and
            // a failed health-check had unbounded recursive retries
            // that stalled setup() indefinitely — `yarn dev:desktop`
            // surfaced as an "exec window" (the cargo tauri dev
            // console hung, the GUI main window never opened). After
            // v1.0.27 the embedded retry recursion is capped, but the
            // 3-attempt window is still ~45s; we still want the GUI up
            // immediately. Move the start into a background thread.
            //
            // Note: `handle` itself is `&AppHandle` (borrowed for the
            // lifetime of the setup closure), so we cannot move it
            // into the thread. `AppHandle: Clone` and the clone is
            // `'static`, so we materialise the owning copy here and
            // re-resolve the `State` *inside* the thread.
            let pi_app_handle = handle.clone();
            let pi_resource_dir = resource_dir.clone();
            std::thread::spawn(move || {
                // v1.0.30 (2026-09-27) — detached auto-start hardening.
                //
                // Symptom guarded against: user runs `yarn dev:desktop`,
                // 18790 server-runtime prints "ready", but no `[Agent
                // Server] sidecar auto-started on port 5291` line ever
                // appears AND `~/.clawdao/logs/agent-server-startup.log`
                // gets no entry past the previous successful launch.
                // Renderer sits with "Could not connect to the server"
                // on /api/sessions forever.
                //
                // Root cause: this closure's first statement was
                //   app_handle.state::<Arc<GatewayService>>().clone()
                // Tauri 2's `state()` panics when the type isn't yet
                // managed (the sister `try_state()` returns Option).
                // On a clean start `handle.manage(Arc::new(gateway))`
                // runs first inside the block_on() async block and the
                // detached spawn runs after — so the State is registered.
                // But cargo incremental rebuild + Tauri's restart
                // watcher can race in dev mode, and the panic happens
                // before the closure body has a chance to eprintln
                // anything. Rust runtime prints the panic to stderr but
                // `cargo tauri dev` swallows it silently — user just sees
                // a dead sidecar and zero diagnostic.
                //
                // Three-layer fix:
                //   1. `try_state` instead of `state` — missing-State
                //      returns None, not panic. We log + retry.
                //   2. `catch_unwind(AssertUnwindSafe(...))` — even if
                //      some other call inside the closure panics
                //      (Tauri internal mutation lock, a future unwrap
                //      in AgentServerService, etc.), we don't lose the
                //      thread silently. Panic payload is downcast to
                //      `&'static str` / `String` and surfaced.
                //   3. 3-attempt retry with 3s spacing — covers the
                //      cargo rebuild race window. After 3 failures we
                //      log and let the renderer's <GatewayStatusChip />
                //      take over.
                //
                // The existing 3-attempt retry inside `start()`
                // (health-check based) is independent — it handles the
                // case where spawn succeeds but the sidecar is slow
                // to bind. This OUTER loop handles "the thread itself
                // never reached start()".
                const MAX_ATTEMPTS: u32 = 3;
                const RETRY_DELAY: std::time::Duration =
                    std::time::Duration::from_secs(3);

                for attempt in 1..=MAX_ATTEMPTS {
                    eprintln!(
                        "[Agent Server] auto-start attempt {}/{} \
                         (thread=std::thread::spawn)",
                        attempt, MAX_ATTEMPTS,
                    );

                    // catch_unwind requires UnwindSafe. AppHandle and
                    // PathBuf are Send + 'static but the borrow checker
                    // can't prove UnwindSafe through `Arc` /
                    // `try_state` plumbing, so we wrap explicitly.
                    let outcome = catch_unwind(AssertUnwindSafe(|| {
                        let pi_state_opt = pi_app_handle
                            .try_state::<std::sync::Arc<commands::gateway::GatewayService>>();

                        match pi_state_opt {
                            Some(state) => {
                                let pi_arc: std::sync::Arc<
                                    commands::gateway::GatewayService,
                                > = state.inner().clone();
                                pi_arc.start(pi_resource_dir.as_deref())
                            }
                            None => {
                                // State not yet managed — synthesize
                                // the same shape as a real spawn
                                // failure so the outer match sees
                                // one uniform error path.
                                let info = crate::services::embedded::ServiceInfo {
                                    name: "agent-server".to_string(),
                                    version: "0.0.0".to_string(),
                                    status: crate::services::embedded::ServiceStatus::Error,
                                    // ⭐ v1.0.33：dev 构建用开发端口 / release 用生产端口
                                    //   （与 sidecar 实际监听的那个端口一致）。
                                    port: crate::gateway_port::build_default_port(),
                                    hostname: "127.0.0.1".to_string(),
                                    pid: None,
                                    token: None,
                                    started_at: None,
                                    error: Some(format!(
                                        "GatewayService State not yet managed at \
                                         attempt {attempt}; \
                                         `handle.manage(Arc::new(gateway))` must run \
                                         before this thread spawns"
                                    )),
                                };
                                crate::services::embedded::ServiceStartResult {
                                    success: false,
                                    info: Some(info),
                                    error: Some(
                                        "GatewayService State not managed".to_string(),
                                    ),
                                }
                            }
                        }
                    }));

                    match outcome {
                        Ok(pi_result) => {
                            if pi_result.success {
                                let port = pi_result
                                    .info
                                    .as_ref()
                                    .map(|i| i.port)
                                    .unwrap_or_else(crate::gateway_port::build_default_port);
                                println!(
                                    "[Agent Server] sidecar auto-started on port {} \
                                     (attempt {})",
                                    port, attempt,
                                );
                                // ⭐ A12：主窗口切到 **gateway 托管的前端**
                                //   （带 IPC 自检 + 自动回退 ⇒ 最坏情况只是多刷一次页面，
                                //    **不会**出现「桌面端失去原生能力」）。
                                //   详见 `windows::gateway_frontend`。
                                let attach_handle = pi_app_handle.clone();
                                tauri::async_runtime::spawn(async move {
                                    crate::windows::gateway_frontend::attach_frontend_to_gateway(
                                        attach_handle,
                                        port,
                                    )
                                    .await;
                                });
                                return;
                            } else {
                                eprintln!(
                                    "[Agent Server] auto-start attempt {} FAILED: {}",
                                    attempt,
                                    pi_result
                                        .error
                                        .unwrap_or_else(|| "unknown error".to_string()),
                                );
                            }
                        }
                        Err(panic_payload) => {
                            // Box<dyn Any + Send>; downcast to common
                            // string payloads. Any non-string payload
                            // is rendered as a placeholder so we never
                            // drop the diagnostic on the floor.
                            let msg = if let Some(s) =
                                panic_payload.downcast_ref::<&'static str>()
                            {
                                (*s).to_string()
                            } else if let Some(s) = panic_payload.downcast_ref::<String>() {
                                s.clone()
                            } else {
                                "<non-string panic payload>".to_string()
                            };
                            eprintln!(
                                "[Agent Server] auto-start attempt {} PANICKED: {}",
                                attempt, msg,
                            );
                        }
                    }

                    if attempt < MAX_ATTEMPTS {
                        eprintln!("[Agent Server] retrying in {:?}", RETRY_DELAY);
                        std::thread::sleep(RETRY_DELAY);
                    }
                }

                eprintln!(
                    "[Agent Server] auto-start giving up after {} attempts; \
                     renderer can retry via <GatewayStatusChip />",
                    MAX_ATTEMPTS,
                );
            });

            // Register global shortcuts (best-effort: skip on conflict).
            // ⭐ v1.0.37 / plan 157 —— 改为「按默认绑定表注册」，
            //   这样前端改键后下发新表时，旧的能被准确注销。
            global_shortcuts::register_defaults(handle);

            // v1.0.27 — Plan 36: deep link scheme 注册（`clawdao://`）。
            //
            // ⚠️⚠️ **Rust 侧不要再注册 `on_open_url` 转发事件** —— 2026-11-16
            // 真机 SIGABRT（11297 层递归，incident 328A49E4-…）的根因就是
            // v1.0.27 起这里做过的那件事，**不是** tauri-plugin-deep-link 2.4.9
            // 的 bug（v1.0.31 的归因已错，见 tmp/bugs/login.md 末尾复盘）：
            //
            //   · 插件在 macOS 的 `RunEvent::Opened` 里**已经** emit
            //     `deep-link://new-url`（plugin lib.rs 的 `.on_event`）；
            //   · `on_open_url` 监听的就是这个事件名 ⇒ 在它的回调里再
            //     `emit` 同一个事件 = **自己在自己的 listener 里再 emit 自己**；
            //   · Tauri 的 emit 是同步的：reentrant 时 handlers 锁拿不到 ⇒
            //     进 pending 队列，外层 `emit_filter` 再 `flush_pending` ⇒
            //     `emit_filter → flush_pending → emit → listener → emit …`
            //     无界递归，每层还 evaluate_js ⇒ 栈溢出。
            //   · v1.0.31 只看住 `clawdao://auth/*` 一个触发面；**任何**别的
            //     被交付给本 app 的 URL 仍会命中（`clawdao://install/...` /
            //     `clawdao://employee-templates` 这类正常业务 deep link 一样）。
            //     崩溃报告不含 URL，但修复前用任意 `clawdao://` URL 都能复现
            //     同一 11297 层指纹（A/B 复现见 tmp/bugs/login.md 末尾）。
            //   · 而且那次转 emit 本来就是**重复投递**：前端
            //     （MarketplaceInstallHandler / DesktopAuthCallbackHandler）
            //     直接听插件那一次 emit 就够，v1.0.27 之前没有任何消费者
            //     依赖「Rust 再发一遍」。
            //
            // ⇒ 只保留 scheme 注册；事件由 plugin 单点 emit，前端单点消费。
            // 守卫：`apps/desktop/scripts/__tests__/deep-link-self-emit.test.mjs`。
            //
            // dev 模式: 把 clawdao:// scheme 运行时注册到 OS，让 NSAppleEventManager /
            // Windows 注册表 / Linux xdg-open 能找到 ClawDao。
            // 生产模式打包时 macOS 通过 Info.plist CFBundleURLTypes + Launch Services
            // 注册，Windows 通过 NSIS installer 注册，无需重复；register_all() 在
            // 打包模式是 no-op。三个平台都跑一次最稳妥。
            use tauri_plugin_deep_link::DeepLinkExt;
            if let Err(e) = app.deep_link().register_all() {
                eprintln!("[warn] Failed to register deep link schemes: {}", e);
            }

            Ok(())
        })
        // ── Graceful shutdown: ask the renderer before killing children ────
        //
        // Plan 045 (v1.0.29) — when the user clicks the X button we no
        // longer drop straight to `process_registry.kill_all()`. The
        // user may have in-flight chat tasks (CEO stream, employee
        // tool call) that they expect to keep running. The new flow
        // is:
        //
        //   1. prevent_close() — halt the OS-level close
        //   2. emit `app://close-requested` to the renderer
        //   3. the renderer (lifecycle/window-close.ts) shows a
        //      3-option dialog: 取消 / 确认退出 / 停止所有任务并退出
        //   4. the renderer calls the `confirm_close_window` command
        //      with `allow: bool` (and `stopTasks: bool` if it
        //      already aborted everything)
        //   5. this handler re-runs the existing child-process
        //      cleanup and `window.destroy()` (NOT `close()` —
        //      destroy bypasses CloseRequested so we don't recurse)
        //
        // The old single-shot child cleanup is still wired in
        // `Destroyed` (the hard "the OS / Cmd-Q is killing us" case
        // — we never get a chance to ask). On `CloseRequested` we
        // only emit the event and let the renderer drive the
        // teardown via the new command.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Only intercept the main window. Secondary webviews
                // (overlay, capture, etc.) should close immediately
                // — they don't host the chat UI and the user closing
                // them doesn't risk losing in-flight tasks.
                if window.label() != "main" {
                    return;
                }
                eprintln!("[App] main window close requested — asking renderer to confirm");
                api.prevent_close();
                if let Err(e) = window.emit("app://close-requested", ()) {
                    eprintln!("[App] failed to emit close-requested: {e}");
                }
                // ⭐⭐ v1.0.34 / plan 085 W2 —— **武装兜底**：10s 内前端没回答
                //   （React 崩了 / 弹窗画不出来 / 向导分支漏挂）⇒ 允许关闭。
                //   ⚠️ 旧实现这里没有兜底 ⇒ 窗口**永远关不掉**，只能强杀
                //   （080 事故的现场）。默认动作 = 「后台继续并退出」。
                lifecycle::arm_close_fallback(window.app_handle().clone());
                return;
            }
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                eprintln!("[App] Window destroyed — shutting down child processes...");

                // ⭐ v1.0.41 follow-up：统一清理函数（与 confirm_close_window /
                // RunEvent::Exit / 信号路径同源）—— registry + agent runtime +
                // sidecar（它的 Child 在 GatewayService 内部，不在 registry）。
                if let Some(state) = app.try_state::<AppState>() {
                    lifecycle::shutdown_child_processes(
                        &state.process_registry,
                        &state.agent_runtime,
                        &state.gateway,
                    );
                }

                eprintln!("[App] Child process cleanup complete");
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Plan 045 (v1.0.29) — graceful close handshake. The
            // `on_window_event` handler above intercepts
            // CloseRequested and emits `app://close-requested`; the
            // renderer answers via this command.
            lifecycle::confirm_close_window,
            // Plan 13 — tool video pages
            // v3 — GPU resource detection (stub)
            // v1.0.27 — Plan 36: URL 导入 git clone 授权命令（带主机白名单 + 路径沙箱）
            // v1.0.33 / fix-09 — 应用市场安装的原生实现：
            // 有 Git 走 clone，没 Git 直接下载源码包解压（Windows 无 shell / 无 Git 也能装）。
            // Project-wide process registry (Plan 13+ 进程统一登记表)
            commands::process_registry::process_registry_kill,
            // Sub-Plan E (U7): the following session/message
            //   Tauri commands were removed. The renderer now
            //   talks to JSONL files directly via
            //   `services/pi/sessionJsonl.ts`.
            //   - db_create_session
            //   - db_list_sessions
            //   - db_delete_session
            //   - db_update_session_knowledge_bases
            //   - db_add_message
            //   - db_get_messages
            //   - db_update_message
            //   - db_delete_message
            //   - db_list_all_messages
            //   - db_clear_messages
            //   - db_clear_sessions
            // Memory v2 (2026-06-13 memory system redesign)
            // v1.0.24 — A4 attemptState engine
            // v1.0.26 — B2/C3 改归属 clawdao-live-studio（ADR-028），liveact 命令已移除；
            // 薄壳走 TS services/livestudio/ 直连 live-studio HTTP。
            // v1.0.26 — Goal System（plan 29 §5.1）
            // v1.0.26 — 数字员工编排（plan 31 Stage A）
            // v1.0.28 — Dreaming 记忆巩固（plan 2026-08-27-001 U1）
            // v1.0.28 U6 — 待确认队列裁决按 runId 定位
            // ⭐ 安全审计 2026-12-07：`execute_agent_command` 已移除（任意命令执行面）。
            commands::system::get_app_version,
            // ⭐ plan 076 W3/W4：`proxy_http_request` / `proxy_http_request_binary`
            //   已迁到 sidecar（`commands/proxy.ts`，含 SSRF 白名单的同源判据）。
            //   `proxy_http_request_stream` **留在 Rust** —— 它用 Tauri 的
            //   `Channel` 流式回传，**没有** HTTP 等价物。
            commands::system::proxy_http_request_stream,
            commands::system::edge_tts_list_voices,
            commands::system::edge_tts_synthesize,
            // plan 197 A 线 —— 端侧 MiniCPM-o 4.5 全双工语音运行时（[DESKTOP-ONLY]）。
            commands::omni_voice::omni_voice_probe,
            commands::omni_voice::omni_voice_start,
            commands::omni_voice::omni_voice_stop,
            commands::omni_voice::omni_voice_release,
            commands::omni_voice::omni_voice_prewarm,
            // plan 197 §18.2.2 ①③④ —— 硬件探测 + 一键流式下载器。
            commands::omni_setup::omni_hardware_probe,
            commands::omni_setup::omni_download_status,
            commands::omni_setup::omni_download_start,
            commands::omni_setup::omni_download_cancel,
            commands::omni_setup::omni_cloud_config_get,
            commands::omni_setup::omni_cloud_config_set,
            commands::system::get_system_info,
            commands::system::ensure_directory,
            commands::system::path_exists,
            // ⭐ 安全审计 2026-12-07：`write_binary_file` 已移除（任意路径写入面）。
            commands::system::remove_directory,
            commands::system::toggle_devtools,
            commands::updater::check_app_update,
            commands::updater::download_app_update,
            commands::updater::install_app_update,
            commands::updater::get_update_settings,
            commands::updater::set_update_settings,
            capture::capture_screen,
            capture::capture_area,
            // plan 197 §19 B 线 —— computer-use（macOS 真实现；其它平台如实报错）。
            computer_use::computer_use_capabilities,
            computer_use::computer_use_screen_capture,
            computer_use::computer_use_ui_tree,
            computer_use::computer_use_pointer,
            computer_use::computer_use_keyboard,
            computer_use::computer_use_sample_region,
            permissions::screen_recording_permission,
            permissions::request_screen_recording,
            permissions::open_screen_recording_settings,
            permissions::reset_screen_recording_permission,
            // ⭐ v1.0.37 / plan 157 —— 原生全局快捷键的**动态绑定**
            //   （前端「系统设置 › 快捷键」改键后下发）。
            //   旧的 `shortcut::register_shortcut_cmd` / `unregister_shortcut_cmd`
            //   **没有任何调用方**且语义有误（CmdOrCtrl 被解析成 ⌘+Ctrl）⇒ 已删除，
            //   不留第二套机制。
            global_shortcuts::apply_global_shortcut_bindings,
            windows::overlay::get_overlay_visible,
            windows::overlay::toggle_overlay,
            windows::overlay::show_overlay,
            windows::overlay::hide_overlay,
            windows::overlay::move_overlay,
            windows::overlay::save_overlay_position,
            windows::overlay::load_overlay_position,
            windows::overlay::move_overlay_by_delta,
            windows::overlay::resize_overlay,
            windows::overlay::reset_overlay,
            windows::overlay::get_overlay_bounds,
            windows::overlay::set_avatar_state,
            windows::overlay::get_avatar_state,
            windows::overlay::show_main_window,
            // Multi-overlay support (per-character windows)
            windows::overlay::toggle_character_overlay,
            windows::overlay::show_character_overlay,
            windows::overlay::hide_character_overlay,
            windows::overlay::move_character_overlay_by_delta,
            windows::overlay::resize_character_overlay,
            windows::overlay::set_character_avatar_state,
            windows::overlay::get_character_avatar_state,
            windows::overlay::get_character_overlay_bounds,
            tray::update_tray_menu,
            commands::real_avatar::get_real_avatar_prerequisites,
            commands::real_avatar::start_real_avatar_service,
            commands::real_avatar::stop_real_avatar_service,
            commands::real_avatar::get_real_avatar_service_status,
            commands::real_avatar::train_real_avatar_model,
            commands::real_avatar::synthesize_real_avatar_video,
            commands::real_avatar::query_real_avatar_synthesis,
            // Voice Library — Phase 0
            // TTS History
            // Knowledge Base RAG — v1.0.3
            // Voice Wake Word — v1.0.5
            commands::voice::voice_start_wake_word_listening,
            commands::voice::voice_stop_wake_word_listening,
            commands::voice::voice_is_wake_word_listening,
            commands::voice::voice_load_keyword_model,
            commands::voice::voice_set_wake_word_threshold,
            commands::voice::voice_set_wake_word_text,
            // Voice clone history — v1.0.14
            // Voice Session State — v2.2
            commands::voice::voice_session_get_state,
            commands::voice::voice_session_get_source,
            commands::voice::voice_session_set_state,
            // v2 — Employee
            // v2 — Org
            // v2 — Stage
            // v2 — Scene
            // v2 — Bus
            core::bus::bus_send_employee_message,
            core::bus::bus_notify_turn_state,
            // v2 — Security
            core::security::policy_check_operation,
            core::security::policy_reload,
            // v1.0.25-pi Plan 28 — ClawDao user data root
            core::paths::get_clawdao_home,
            // v1.0.31-pi — system config root (~/.clawdao/)
            core::paths::get_clawdao_config_home,
            // v1.0.31 Plan 28 Stage 6 — legacy ~/.clawdao/ → ~/ClawDao/ migration
            // v1.0.31-pi §10 — three-tier reset (L1 config / L2 workspace / L3 purge)
            // 2026-08-26 — DataTab 清除修复:真实日志文件清理 + 重置后重启
            core::reset::restart_app,
            // v2.6 — IM Gateway Sidecar
            commands::im::im_gateway_start,
            commands::im::im_gateway_stop,
            commands::im::im_gateway_get_status,
            commands::im::im_gateway_list_statuses,
            // v2.6 — Legacy IM (QR + connectivity)
            // v2.6 — WeChat iLink QR Login
            // v2.6 — WeChat Work QR Login
            // v2.6 — Applications
            // File Management
            // ⭐ plan 076 W3/W4：`commands/fs.rs` 整族已迁到 sidecar
            //   （`packages/clawdao/src/server/commands/fs.ts` + `fs-path.ts`），
            //   前端按 `/api/tauri/commands` 的路由表自动改走 gateway
            //   ⇒ Rust 侧这一族**整族删除**（899 行）。
            // v1.0.30 收尾 — 运行时把用户自己的项目目录加入 plugin-fs scope。
            // 静态 `fs:scope` 白名单不含项目目录时，拖图片进输入框 / 拖动
            // 移动文件 / 读 README 全被 ACL 静默拒掉（deny list 优先判定，
            // 安全意图不变）。见 commands/fs.rs 同名函数的注释。
            // File Watcher — Phase 2
            commands::watcher::start_file_watcher,
            commands::watcher::stop_file_watcher,
            // Sub-Plan F-2 U2 — SKILL.md loader (user-editable skills).
            // 多文件技能（SKILL.md + scripts/references）——
            // 只装 SKILL.md 的话带脚本的技能根本跑不起来
 // v2.4 — 组织编排
            // v2.5 — 画布持久化
            // v1.0.33：整组织覆盖保存（修正「显示保存成功但关系没保存」）
            // v2.10 — 调度任务
            // v2.4 — Agent 预设模板
            // Virtual Camera — Phase 3
            // MCP Bridge — Model Context Protocol servers
            // Sub-Plan F-3 U1 — Pi HTTP Gateway (Bun sidecar)
            commands::gateway::gateway_stop,
            commands::gateway::gateway_restart,
            // ⭐⭐⭐ v1.0.34 / plan 119 —— **显式拉起 sidecar**（原生能力）。
            //   sidecar 注册表里也有 `gateway_start`（浏览器形态用）⇒ 前端
            //   的「gateway 托管」路由表把它标成走 HTTP ⇒ **sidecar 没起来
            //   的时候这条命令发不出去** ⇒ 状态芯片上的「离线 · 重试」永远
            //   点不动。生命周期归 Rust ⇒ 这里补一条原生命令。
            commands::gateway::gateway_start,
            // ⭐⭐⭐ 取 token 必须走**原生 IPC**（plan 076 W3 注销过它 ⇒ 前端
            //   掉进「用 token 的通道去取 token」的自依赖循环 ⇒ 渲染进程 OOM
            //   ⇒ 桌面端白屏）。详见 commands/gateway.rs 的注释。
            commands::gateway::gateway_get_token,
            // ⭐⭐⭐ v1.0.34 / plan 105 W6 —— **附件落盘的 IPC 通道**。
            //   落盘原先走渲染进程的 `fetch` ⇒ 与 SSE 共享 WKWebView 每主机
            //   6 条连接池 ⇒ 长跑进程里连接池占满 ⇒ 落盘排队超时 ⇒ FE 把
            //   base64 内联进正文 ⇒ 788KB prompt ⇒ 压死 sidecar。
            //   ⇒ 让落盘也走 IPC（Rust 自己的连接池，SSE 挤不到）。
            commands::gateway::gateway_upload_file,
            // ⭐⭐⭐ v1.0.33 fix-18 —— **本地服务状态**（原生能力）。
            //   2026-10-23 实测：端口 18791 被另一个 ClawDao 实例占着 ⇒
            //   桌面端起不来自己的 sidecar ⇒ 它仍发自己那套 token ⇒
            //   gateway 回 **403 Invalid token** —— 真因（端口被占）被
            //   伪装成**鉴权错误**，用户完全看不懂。
            //   ⇒ 前端要能问「我的 sidecar 起来了吗」⇒ `ServiceInfo.error`
            //   里存着 Rust 侧写的**真因**。
            commands::gateway::gateway_get_status,
            // ⭐⭐⭐ v1.0.34 / plan 082 —— **短 POST 的独立通道**。
            //   渲染进程的 `fetch` 与 SSE 长连接共用 WKWebView 的每主机连接池
            //   （6 条上限）⇒ 池满时 `fetch` 不报错、不超时、Promise 永不 settle
            //   ⇒ 审批决定 / 用户答案 / 用户的「停止」/ 桌面命令回填**送不到**。
            //   ⇒ 本命令用 Rust 自己的 `reqwest` 连接池打 sidecar
            //   ⇒ **与渲染进程的池无关**。
            //   ⚠️ 前端侧必须把它排除在「gateway 托管」路由表之外
            //   （`scripts/gen-gateway-commands.mjs` 的 denylist），
            //   否则 `invoke` 又会落回浏览器的 fetch。详见 commands/gateway.rs。
            commands::gateway::gateway_post,
            // ⭐⭐ v1.0.34 / plan 082 —— **长回合代理**（plan 067 的形态）。
            //   CEO 回合实测 101s~566s（最长 ~9 分钟），而 WKWebView 对 `fetch`
            //   施加约 **60s** 上限 ⇒ 渲染进程先放弃 ⇒ 空气泡 +「不执行」。
            //   ⚠️ plan 076 W3/W4 把它搬回 sidecar 时，前端路由表把它收进
            //   「gateway 托管」⇒ 又落回浏览器的 fetch ⇒ **plan 067 被静默撤销**。
            //   ⇒ 现在它与 `gateway_post` 一样走**原生 IPC**（denylist）。
            commands::gateway::gateway_prompt,
            // ⭐⭐⭐ v1.0.36 / plan 135 —— **通用命令转发**（fs 族走这条）。
            //   真机 2026-11-20：桌面端 webview 对 `127.0.0.1:5291` 恰好 6 条
            //   ESTABLISHED（= WKWebView 每主机上限），逐连接字节差分显示**全是
            //   SSE 常驻流** ⇒ 池 6/6 占满 ⇒ 走渲染进程 `fetch` 的 fs 命令
            //   （列目录 / 读文本 / 写文本 …）**排队等一个永不到来的 socket**
            //   ⇒ 右栏「空间」的目录树永远转圈、零报错。
            //   ⇒ 本命令用 Rust 自己的 `reqwest` 连接池代发 ⇒ **与渲染进程的池无关**。
            //   ⚠️ 前端侧靠生成器的「原生旁路表」改道（`GATEWAY_NATIVE_BYPASS_COMMANDS`），
            //   否则 `invoke` 仍会落回浏览器的 fetch。详见 commands/gateway.rs。
            commands::gateway::gateway_cmd,
            // ⭐ A12 诊断：主窗口当前加载的是哪个 origin（切到 gateway 后会变成
            //   `http://127.0.0.1:5291/`；IPC 自检失败回退后是 `tauri://localhost/`）。
            windows::gateway_frontend::get_main_window_url,
            // ⭐⭐ A12 自检探针（应用命令）：页面在 gateway origin 上回报
            //   「IPC 通道通不通 + 核心插件命令放不放行」⇒ 两项都成立才留在 gateway。
            //   详见 `windows::gateway_frontend`。
            windows::gateway_frontend::gateway_frontend_ipc_probe,
            // Plan 24 — project metadata (.clawdao/project.json)
            // 应用 Project 进程运行时（真实 pid / 端口探测 / 状态事件）
            // v1.0.29 (fix-01 / ADR-039 / W5) — App Right Dock
            // "终端" tab. 4 commands behind portable-pty.
            // Plan 006 — embedded-services-architecture: third-party
            // service registry (add/remove/list/probe/start/stop).
            // v1.0.31 — 把 127.0.0.1 随机端口告诉它，ddn-hub 登录页用它 POST 回调。
            auth_loopback::get_desktop_auth_port,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // ⭐ v1.0.41 follow-up（2026-12-27 隔离实证）：macOS Cmd+Q / quit Apple
            // event / app.restart() 走 NSApp terminate ⇒ tao windowShouldClose 恒返
            // NO ⇒ Destroyed 永不触发 ⇒ 唯一到达的退出事件是 RunEvent::Exit
            // （tao LoopDestroyed）。不在这挂清理 ⇒ sidecar + server-runtime 双孤儿。
            // 清理函数幂等 ⇒ Destroyed 已清理过再跑也无副作用。
            if let tauri::RunEvent::Exit = event {
                eprintln!("[App] RunEvent::Exit — shutting down child processes...");
                if let Some(state) = app.try_state::<AppState>() {
                    lifecycle::shutdown_child_processes(
                        &state.process_registry,
                        &state.agent_runtime,
                        &state.gateway,
                    );
                }
            }
        });
}
