//! endpoints — 连接（端口 / 进程）**归属判定**
//!
//! ## 为什么只剩 `ownership`
//!
//! ⭐ plan 076 W6（Rust 退役第三批）：本模块原来的 3 个 tauri command
//! （`endpoints_snapshot` / `endpoints_probe` / `endpoints_clean_orphan`）
//! 与 `probe.rs` / `snapshot.rs` 已**全部由 sidecar 接管**
//! （`packages/clawdao/src/server/commands/endpoints.ts`，浏览器形态同源可用），
//! ⇒ Rust 侧只保留 `ownership.rs`。
//!
//! ## 为什么要留下 `ownership`
//!
//! ⭐ 它是**全应用唯一的「哪些进程算 ClawDao 自家」白名单**，被两处**杀进程**闸门共用：
//!   - `port_allocator::kill_process_on_port`（启动预检时盲杀端口占用者）
//!   - `services/embedded.rs`（关窗时清理自家子进程）
//!
//! ⇒ 这两处**必须**共用同一份判定，否则就会出现「A 说是我家的、B 说不认」
//! ⇒ 留在 Rust 是**必要的**，不是漏网。

pub mod ownership;
