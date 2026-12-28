//! commands/im.rs —— **IM Gateway 运行时的 4 个 Tauri 命令**。
//!
//! ## ⭐ plan 076 W6（Rust 退役第五批）留下的部分
//!
//! 本文件原来有 **20** 条命令：
//! - `im_test_connection`（1 条）—— 已由 sidecar 的 `im-test.ts` 接管 ⇒ 退役；
//! - `im_connect` / `im_disconnect` / `im_get_status`（3 条）—— **前端从不调用**
//!   ⇒ 死代码 ⇒ 退役；
//! - 12 条 `*_qr_login_start` / `*_qr_login_poll`（钉钉 / 飞书 / 朴朴 / Nim /
//!   微信 / 企业微信）—— 已由 sidecar 的 `im-login.ts` 接管 ⇒ 退役；
//! - `im_gateway_start` / `im_gateway_stop` / `im_gateway_get_status` /
//!   `im_gateway_list_statuses`（4 条）—— ⭐ **原生能力，必须留在 Rust**：
//!   它们操作的是 **Rust 托管的 IM Gateway 侧车进程**
//!   （`crate::im_gateway::IMGatewayManager`）—— sidecar 那边没有这个进程。
//!
//! ⇒ 本文件现在只剩这 4 条命令 + 它们的入参类型。

use crate::im_gateway::IMGatewayConfig;
use tauri::Manager;

/// Start the IM Gateway sidecar process.
#[tauri::command]
pub async fn im_gateway_start(
    app_handle: tauri::AppHandle,
    config: IMGatewayConfig,
) -> Result<crate::im_gateway::IMGatewayRuntimeStatus, String> {
    let state = app_handle.state::<crate::AppState>();
    state.im_gateway.start_gateway(&app_handle, &config).await
}

/// Stop an IM Gateway sidecar process.
#[tauri::command]
pub async fn im_gateway_stop(
    app_handle: tauri::AppHandle,
    platform: String,
    account_id: Option<String>,
) -> Result<(), String> {
    let state = app_handle.state::<crate::AppState>();
    state.im_gateway.stop_gateway(&app_handle, &platform, &account_id).await
}

/// Get status of a specific gateway.
#[tauri::command]
pub async fn im_gateway_get_status(
    app_handle: tauri::AppHandle,
    platform: String,
    account_id: Option<String>,
) -> Result<Option<crate::im_gateway::IMGatewayRuntimeStatus>, String> {
    let state = app_handle.state::<crate::AppState>();
    Ok(state.im_gateway.get_status(&platform, &account_id).await)
}

/// List all gateway statuses.
#[tauri::command]
pub async fn im_gateway_list_statuses(
    app_handle: tauri::AppHandle,
) -> Result<Vec<crate::im_gateway::IMGatewayRuntimeStatus>, String> {
    let state = app_handle.state::<crate::AppState>();
    Ok(state.im_gateway.list_statuses().await)
}
