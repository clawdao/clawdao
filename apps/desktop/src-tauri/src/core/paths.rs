//! ClawDao root path resolution — v1.0.31-pi Plan 28 (post-rename).
//!
//! Two distinct roots, both env-overridable where it matters:
//!
//! | Root             | Purpose                          | Env override         | Default       |
//! |------------------|----------------------------------|----------------------|---------------|
//! | `clawdao_home()` | User data (projects, sessions…)  | `CLAWDAO_HOME`       | `~/ClawDao`   |
//! | `clawdao_config_home()` | System config / runtime (auth, tokens, logs, runtimes) | `CLAWDAO_CONFIG_HOME` | `~/.clawdao`  |
//!
//! Why two roots: the user wanted user data under `~/ClawDao` (visible,
//! easy to back up, no dot-prefix) while system config stayed under
//! `~/.clawdao/` (0600 credentials, runtimes, logs — macOS dot-folder
//! convention; safe to keep under home).
//!
//! All three runtime layers (Rust, renderer, sidecar) read the same env
//! and arrive at the same defaults — see `apps/desktop/src/services/
//! storage.ts` and `apps/desktop/src-tauri/resources/embedded/agent-
//! server/src/pi-runtime.ts` for the parallel TS implementation.
//!
//! # Migration
//!
//! Pre-1.0.31 stored everything under `~/.clawdao/`. The migration
//! dialog (Plan 28 Stage 6 — `core/migration.rs`) lets the user move
//! user data to `~/ClawDao/` while keeping system config in place.
//! This file does **not** auto-detect legacy layout: legacy data is
//! explicitly handled by the migration prompt.

use std::path::PathBuf;

/// 当前 bundle id —— 必须与 `apps/desktop/src-tauri/tauri.conf.json` 的 `identifier`
/// 完全一致（sidecar 的守卫 `__tests__/appDataDir.test.ts` 盯着 TS 侧的同名常量）。
/// Rust 侧只用于「旧数据目录迁移」的路径推算（见 `core/bundle_migration.rs`），
/// 正常路径一律走 Tauri 的 `app_data_dir()`。
pub const CLAWDAO_BUNDLE_ID: &str = "net.clawdao";

/// 旧 bundle id（2026-12-28 之前）—— **只用于旧数据迁移**，不要再拿它建路径。
pub const LEGACY_CLAWDAO_BUNDLE_ID: &str = "net.ddn.clawdao";

/// Directory name for the ClawDao user data root when `CLAWDAO_HOME`
/// is unset. Chosen per user request (was `workspace`, renamed 2026-07-22).
pub const CLAWDAO_HOME_DIRNAME: &str = "ClawDao";

/// Directory name for the ClawDao system config root under `$HOME`.
pub const CLAWDAO_CONFIG_DIRNAME: &str = ".clawdao";

/// Returns the canonical ClawDao user data root.
///
/// Resolution order:
/// 1. `CLAWDAO_HOME` env var (if set and non-empty) — operator override
/// 2. `$HOME/<CLAWDAO_HOME_DIRNAME>` (default for new installs)
///
/// Panics if neither is available: `dirs::home_dir()` only fails on
/// stripped-down Linux containers without `/etc/passwd`; we surface
/// a clear error instead of silently corrupting callers downstream.
pub fn clawdao_home() -> PathBuf {
    if let Ok(p) = std::env::var("CLAWDAO_HOME") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    dirs::home_dir()
        .expect(
            "Cannot determine ClawDao user data root: neither CLAWDAO_HOME nor $HOME is set",
        )
        .join(CLAWDAO_HOME_DIRNAME)
}

/// Returns the canonical ClawDao system config root — `~/.clawdao/`.
///
/// Resolution order (v1.0.33 — **aligned with the sidecar**):
/// 1. `CLAWDAO_CONFIG_HOME` env var (if set and non-empty) — operator override
/// 2. `$HOME/<CLAWDAO_CONFIG_DIRNAME>` (default)
///
/// ⭐⭐ **为什么 2026-10-23 改成认 env**（v1.0.33 收尾）：
///   sidecar 的 `getClawdaoConfigHome()`（`packages/clawdao/src/server/paths.ts`）
///   **一直**认 `CLAWDAO_CONFIG_HOME`，而且它的注释明确写着
///   「The Rust side does the same thing via `core/paths::clawdao_config_home`;
///   **keep this in sync with that**」——
///   ⇒ 但**本函数当时并不认那个 env** ⇒ **注释是一句假话**，两侧实际不一致：
///   设了 `CLAWDAO_CONFIG_HOME` 时，sidecar 的 token / auth / db / audit
///   在**别的目录**，而 Rust 壳仍在 `~/.clawdao` ⇒ 两边读的不是同一份凭据。
///
///   ⇒ 现在两侧**按同一条规则**解析 ⇒ 注释变成真的，且：
///   - 不设 env（常态）⇒ **行为完全不变**（仍是 `~/.clawdao`）；
///   - 设了 env（dev 隔离用）⇒ 两边一起搬走 ⇒ 不再分裂。
///   - panic hook（v1.0.33 新增）要往审计日志写事件 ⇒ **必须与 sidecar 同目录**，
///     否则「前端行为事件」与「Rust 崩溃事件」会落在两个目录 ⇒ 审计线索断成两截。
pub fn clawdao_config_home() -> PathBuf {
    if let Ok(p) = std::env::var("CLAWDAO_CONFIG_HOME") {
        let trimmed = p.trim();
        // 「字面量 undefined / null」不是有效目录 —— 与 sidecar 的
        // `readEnvDir` 同一口径（sidecar: `packages/clawdao/src/server/paths.ts`）。
        if !trimmed.is_empty() && trimmed != "undefined" && trimmed != "null" {
            return PathBuf::from(trimmed);
        }
    }
    dirs::home_dir()
        .expect(
            "Cannot determine ClawDao system config root: $HOME is unset",
        )
        .join(CLAWDAO_CONFIG_DIRNAME)
}

/// Tauri command: return the current ClawDao user data root as a string.
///
/// Used by the renderer to resolve storage paths via the same logic
/// as the Rust backend, ensuring frontend `getStorageRoot()` and the
/// Rust `bootstrap` always agree.
#[tauri::command]
pub fn get_clawdao_home() -> String {
    clawdao_home().to_string_lossy().to_string()
}

/// Tauri command: return the current ClawDao system config root.
///
/// Mirror of [`get_clawdao_home`] for the config side. Frontend rarely
/// needs this — credentials are read/written server-side — but it
/// keeps the renderer-side `getConfigRoot()` mirror thin.
#[tauri::command]
pub fn get_clawdao_config_home() -> String {
    clawdao_config_home().to_string_lossy().to_string()
}
