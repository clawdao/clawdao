//! commands/process_registry.rs — JS-facing wrapper around ProcessRegistry
//!
//! 给 renderer 一组命令管理「项目级进程登记表」：
//! - process_registry_list        — 列出所有登记过的进程
//! - process_registry_kill(name)  — 按名称杀一个
//! - process_registry_kill_all    — 全杀（重启前手动清理用）
//! - process_registry_find_pid    — 按 pid 找
//!
//! ponytail: async + State<'_, ...> + 非 Result 返回类型会有生命周期问题，
//! 这里一律返回 Result<T, String>，或者干脆写成 sync。

use crate::AppState;
use tauri::command;


#[command]
pub fn process_registry_kill(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<(), String> {
    state.process_registry.kill(&name)
}


