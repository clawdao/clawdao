//! core/reset.rs —— **应用重启**（plan 076 W6 之后的剩余部分）。
//!
//! ## ⭐ plan 076 W6（Rust 退役第五批）
//!
//! 本文件原来实现 plan 028 §10 的**三档 reset**
//! （`reset_app_state` / `reset_workspace` / `purge_workspace` + `clear_log_files`）
//! —— 它们**已全部由 sidecar 接管**
//! （`packages/clawdao/src/server/commands/app-reset.ts`，浏览器形态同源可用），
//! ⇒ Rust 侧只保留 `restart_app`。
//!
//! ## 为什么 `restart_app` 必须留在 Rust
//!
//! ⭐ 它调的是 **Tauri 2 内建的 `app.restart()`**
//! （重新 exec 整个进程 ⇒ 内存里的 Redux slice / sidecar 状态 / localStorage
//! 全部干净回来）⇒ sidecar 那边**没有这个能力**（它重启不了宿主进程）。
//!
//! ⚠️ dev 模式（`tauri dev`）下 `app.restart()` 会把整个 dev 会话带走
//! （tauri CLI 会把它当成应用终止 ⇒ 杀掉 vite dev server ⇒ 重启后的进程
//! 没有 dev server 可用 ⇒ webview 报「Failed to fetch dynamically imported module」）
//! ⇒ debug 构建改成**就地重启**（bounce sidecar + reload webview）。

/// Tauri command: restart the whole app so every in-memory cache
/// (Redux slices, sidecar state, localStorage hydration) comes back clean.
/// Tauri 2 built-in — no plugin needed.
#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) {
    // Dev mode (`tauri dev`): `app.restart()` re-execs the binary and the
    // old process exits — the tauri CLI treats that exit as the app
    // terminating, kills the vite dev server and ends the whole dev
    // session. The relaunched binary then has no dev server to serve
    // modules from, so the webview dies with
    // "Failed to fetch dynamically imported module".
    // In debug builds we instead do an in-place restart: bounce the
    // agent-server sidecar and reload the webviews — JS/Redux/localStorage
    // state comes back clean while the dev server stays alive.
    #[cfg(debug_assertions)]
    {
        use tauri::Manager;
        if let Some(gw) =
            app.try_state::<std::sync::Arc<crate::commands::gateway::GatewayService>>()
        {
            let _ = gw.stop();
            let resource_dir = app.path().resource_dir().ok().map(|p| p.to_path_buf());
            let _ = gw.start(resource_dir.as_deref());
        }
        for window in app.webview_windows().values() {
            let _ = window.eval("location.reload()");
        }
    }
    #[cfg(not(debug_assertions))]
    app.restart();
}
