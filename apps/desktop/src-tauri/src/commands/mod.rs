// ⭐ plan 076 W3/W4：`fs` 族已迁到 sidecar（`packages/clawdao/src/server/commands/fs.ts`）
//   ⇒ Rust 侧整族删除（899 行）。前端按 `/api/tauri/commands` 路由表自动改走 gateway。
// v1.0.33 / fix-09 —— 应用市场安装**已迁到 sidecar**
// （`packages/clawdao/src/server/commands/marketplace-install.ts`）。
// ⭐ plan 076 W4/W6：Rust 侧的 `commands/marketplace_install.rs`（1003 行）
//   已随「整族被 sidecar 接管」而**退役** ⇒ 这条注释指向的文件已不存在。
pub mod im;
pub mod omni_voice;
pub mod omni_setup;
pub mod gateway;
pub mod process_registry;
pub mod real_avatar;
pub mod system;
pub mod updater;
pub mod voice;
pub mod watcher;
// Plan 13 — tool video pages. Currently only a backend utility for URL download;
// Seedance / autoedit compose are implemented via the existing model catalog +
// autoEditExecutor pipelines (see plan §13.x for the integration design).
// ponytail: 抖音 / iesdouyin 解析改用 Vite middleware（apps/desktop/vite.config.ts），
// 完整复用 clawdao-video-agent 的实现 — 不需要 Rust / cookies。
