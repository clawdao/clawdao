//! Application bootstrap — one-time initialization at startup.
//!
//! Centralises directory/file creation and pre-flight checks so the
//! rest of the codebase can assume the filesystem is ready.  Scattered
//! `create_dir_all` call-sites elsewhere become *defensive fallbacks*
//! rather than the primary mechanism.
//!
//! # Philosophy
//!
//! - **Fail fast on startup.**  If a critical directory can't be created
//!   we log a warning but don't crash — the app may still work in
//!   degraded mode (e.g. missing `skills/` just means no user skills).
//! - **Idempotent.**  Safe to call multiple times.
//! - **Traceable.**  Logs what it created so operators can audit the
//!   filesystem footprint.

use std::fs;
use std::path::Path;

/// Result of a bootstrap run.
#[derive(Debug, Default)]
pub struct BootstrapReport {
    /// Directories that were created during this run.
    pub created_dirs: Vec<String>,
    /// Warnings (non-fatal failures).
    pub warnings: Vec<String>,
}

impl BootstrapReport {
    pub fn has_work(&self) -> bool {
        !self.created_dirs.is_empty() || !self.warnings.is_empty()
    }

    pub fn log_summary(&self) {
        if self.created_dirs.is_empty() && self.warnings.is_empty() {
            eprintln!("[Bootstrap] All directories already exist.");
            return;
        }
        for d in &self.created_dirs {
            eprintln!("[Bootstrap] Created directory: {}", d);
        }
        for w in &self.warnings {
            eprintln!("[Bootstrap] Warning: {}", w);
        }
    }
}

/// Directories inside the ClawDao user data root (default `~/workspace/`,
/// overridable via `CLAWDAO_HOME`) that the application expects.
///
/// Plan 28 Stage 4: the base is no longer `~/.clawdao/` — it's
/// `~/workspace/` by default. The legacy `workspace/...` nesting is
/// gone because the base itself is the workspace concept.
const CLAWDAO_USER_SUBDIRS: &[&str] = &[
    "sessions",
    "memories",
    "knowledge",
    "skills",
    "runtimes",
    "voices",
    "videos",
    "images",
];

/// Sub-directories under the Tauri app-data directory.
const APP_DATA_SUBDIRS: &[&str] = &[
    "models",
    "models/wakeword",
    "stage",
    "stage/positions",
];

// ─── public API ───────────────────────────────────────────────────────

/// Run all bootstrap checks.
///
/// `app_data_dir` is the Tauri [`app_data_dir()`] path — typically
/// `~/Library/Application Support/<bundle-id>/` on macOS.
pub fn run(app_data_dir: &Path) -> BootstrapReport {
    let mut report = BootstrapReport::default();

    // 1 ── user directories under ClawDao data root
    // Plan 28: base is `clawdao_home()` (`~/workspace/` by default, or
    // `$CLAWDAO_HOME` if set). The legacy `~/.clawdao/` layout is left
    // alone — Stage 6 migration dialog handles the data move.
    let clawdao_home = crate::core::paths::clawdao_home();
    ensure_subdirs(&clawdao_home, CLAWDAO_USER_SUBDIRS, &mut report);

    // 2 ── app-data subdirectories
    ensure_subdirs(app_data_dir, APP_DATA_SUBDIRS, &mut report);

    report
}

// ─── helpers ──────────────────────────────────────────────────────────

/// Create every subdirectory in `subdirs` under `base`.
fn ensure_subdirs(base: &Path, subdirs: &[&str], report: &mut BootstrapReport) {
    for name in subdirs {
        let path = base.join(name);
        if path.exists() {
            continue;
        }
        match fs::create_dir_all(&path) {
            Ok(()) => report.created_dirs.push(
                path.display().to_string(),
            ),
            Err(e) => report.warnings.push(format!(
                "Failed to create '{}': {}",
                path.display(),
                e,
            )),
        }
    }
}
