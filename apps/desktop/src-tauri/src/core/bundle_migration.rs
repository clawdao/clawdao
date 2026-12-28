//! `core/bundle_migration.rs` —— bundle id 变更后的旧数据迁移（**Rust 侧，先于 WebView**）。
//!
//! ## 背景（2026-12-28 真机事故）
//!
//! bundle id 由 `net.ddn.clawdao` 改为 `net.clawdao`。macOS 上**所有**跟 bundle id
//! 绑定的目录都会跟着换名字，而不只是 `app_data_dir()` 一处：
//!
//! | 位置 | 里面是什么 | 没迁的后果 |
//! |---|---|---|
//! | `~/Library/Application Support/<id>` | 主库 / `store.bin` / `settings.json` | 员工、模型配置、登录态全没了 |
//! | `~/Library/WebKit/<id>` | WKWebView 的 LocalStorage（`clawdao.projects.v1` 等） | 应用清单为空 ⇒ 侧栏分组全掉进「任务」 |
//! | `~/Library/Preferences/<id>.plist` | NSUserDefaults（窗口状态等） | 回到默认值 |
//! | `~/Library/HTTPStorages/<id>.*` | 内嵌网页的 Cookie | 需要重新登录 |
//! | `~/Library/Caches/<id>` | 缓存 | 可重建，但没必要 |
//!
//! 第一版迁移写在 sidecar（`packages/clawdao/src/server/paths.ts`）里，有两个硬伤：
//!
//! 1. **太晚**：Tauri 2 在 `setup` **之前**就建好了配置里的窗口（`tauri-2.11 app.rs`
//!    `from_config(..).build()` 先于 `(setup)(app)`），所以 sidecar 起来的时候 WebView
//!    早已打开新的（空的）WebKit 目录；前端也可能已经把空的 `store.bin` 读进内存。
//! 2. **只搬了一处**：WebKit / Preferences / HTTPStorages / Caches 都没碰。
//!
//! ⇒ 本模块在 [`crate::run()`](crate::run) 里、`tauri::Builder::default()` **之前**调用
//!   （那时没有任何 WebView / Store / 数据库被打开）⇒ 搬盘没有竞态。
//!
//! ## 规则
//!
//! - **主数据目录**（规则 ①~⑤，与 sidecar 同名函数逐条一致，两边共用同一个标记文件）：
//!   ① 新目录是首选；② 旧目录有数据且新目录不存在 / 实质为空 ⇒ 整目录搬过去；
//!   ③ 搬完写标记，之后不再动盘；④ 新旧都有数据 ⇒ 什么都不做；⑤ 旧目录改名为
//!   `<旧目录>.migrated-backup`（不删）。
//! - **其余同辈目录**：旧的存在且有数据、新的**不存在或没有文件** ⇒ 复制过去；两边都有
//!   数据 ⇒ 不动（WebKit 的 LocalStorage 合并需要 SQLite，交给 sidecar 的
//!   `mergeLegacyWebKitLocalStorage()`，见那边的注释）。
//! - **永不 panic、永不删用户数据**：任何一步失败都只记一条说明，启动照常继续。
//! - 设了 `CLAWDAO_APP_DATA_DIR` ⇒ 主数据目录不动（用户 / 测试自己指的目录）。

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::core::paths::{CLAWDAO_BUNDLE_ID, LEGACY_CLAWDAO_BUNDLE_ID};

/** 迁移完成的标记文件名（写在**新**主数据目录根；sidecar 用的是同一个名字）。 */
pub const APP_DATA_MIGRATION_MARKER: &str = ".migrated-from-net.ddn.clawdao";

/** 主数据目录的迁移结果（与 sidecar 的 `AppDataMigrationStatus` 同义）。 */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppDataStatus {
    Migrated,
    AlreadyMigrated,
    NoLegacy,
    TargetInUse,
    Failed,
    SkippedEnvOverride,
}

/** 一次启动迁移的报告（只用于日志）。 */
#[derive(Debug, Default)]
pub struct BundleMigrationReport {
    pub app_data: Option<AppDataStatus>,
    pub app_data_detail: String,
    /** 同辈目录：`(说明, 结果)`。 */
    pub siblings: Vec<(String, String)>,
}

impl BundleMigrationReport {
    pub fn log_summary(&self) {
        eprintln!(
            "[bundle-migration] app-data: {:?} — {}",
            self.app_data, self.app_data_detail
        );
        for (what, result) in &self.siblings {
            eprintln!("[bundle-migration] {what}: {result}");
        }
    }
}

// ─── 对外入口 ─────────────────────────────────────────────────────────

/// 启动最早期调用一次（**在 `tauri::Builder::default()` 之前**）。
///
/// 入参全部显式传入（env 读取器 / 平台名 / 家目录）⇒ 纯逻辑可单测；
/// 生产调用见 [`run_before_launch`]。
pub fn migrate_before_launch(
    env: &dyn Fn(&str) -> Option<String>,
    os: &str,
    home: &Path,
    now_rfc3339: &str,
) -> BundleMigrationReport {
    let mut report = BundleMigrationReport::default();

    // ① 主数据目录
    let target_dir = match app_data_dir_for_bundle(env, os, home, CLAWDAO_BUNDLE_ID) {
        Some(dir) => dir,
        None => {
            report.app_data = Some(AppDataStatus::SkippedEnvOverride);
            report.app_data_detail = "无法确定主数据目录（没有 HOME）⇒ 跳过".into();
            return report;
        }
    };
    if read_env_dir(env, "CLAWDAO_APP_DATA_DIR").is_some() {
        report.app_data = Some(AppDataStatus::SkippedEnvOverride);
        report.app_data_detail = "设了 CLAWDAO_APP_DATA_DIR ⇒ 跳过自动迁移".into();
    } else {
        let legacy_dir = app_data_dir_for_bundle(env, os, home, LEGACY_CLAWDAO_BUNDLE_ID)
            .unwrap_or_else(|| target_dir.clone());
        let (status, detail) = migrate_app_data_dir(
            &legacy_dir,
            &target_dir,
            APP_DATA_MIGRATION_MARKER,
            now_rfc3339,
        );
        report.app_data = Some(status);
        report.app_data_detail = detail;
    }

    // ② 同辈目录（WebKit / Preferences / HTTPStorages / Caches / Windows WebView2）
    for loc in sibling_locations(os, home, env) {
        let result = migrate_sibling(&loc.legacy, &loc.target, loc.label);
        report.siblings.push((loc.label.to_string(), result));
    }

    report
}

/// 生产入口：从进程环境读取，然后调用 [`migrate_before_launch`]。
pub fn run_before_launch() -> BundleMigrationReport {
    let env = |key: &str| -> Option<String> { std::env::var(key).ok().filter(|v| !v.is_empty()) };
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let now = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| String::from("unknown"));
    migrate_before_launch(&env, std::env::consts::OS, &home, &now)
}

// ─── 路径 ─────────────────────────────────────────────────────────────

/// 与 sidecar `resolveAppDataDirForBundle()` **逐字一致**的目录规则；设了
/// `CLAWDAO_APP_DATA_DIR` 时返回它（此时不看 bundle id）。
fn app_data_dir_for_bundle(
    env: &dyn Fn(&str) -> Option<String>,
    os: &str,
    home: &Path,
    bundle_id: &str,
) -> Option<PathBuf> {
    if let Some(dir) = read_env_dir(env, "CLAWDAO_APP_DATA_DIR") {
        return Some(PathBuf::from(dir));
    }
    Some(match os {
        "macos" => home
            .join("Library")
            .join("Application Support")
            .join(bundle_id),
        "windows" => env("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Roaming"))
            .join(bundle_id),
        _ => env("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("share"))
            .join(bundle_id),
    })
}

/// 一个跟 bundle id 绑定的「同辈位置」。
struct SiblingLocation {
    label: &'static str,
    legacy: PathBuf,
    target: PathBuf,
}

/// 除主数据目录之外、同样以 bundle id 命名的位置。
///
/// - macOS：WebKit（LocalStorage / IndexedDB）、Caches、HTTPStorages（Cookie）、
///   Preferences（NSUserDefaults）。路径约定来自 WebKit / CFNetwork / cfprefsd，
///   **稳定多年**，Tauri 自己的 `app_cache_dir()` 也是同一套。
/// - Windows：WebView2 的用户数据目录默认在 `%LOCALAPPDATA%\<bundle id>\EBWebView`
///   （Tauri/wry 的默认值）⇒ 整个 `<bundle id>` 目录一起搬。
/// - Linux：没有以 bundle id 命名的其它位置（WebKitGTK 数据就在主数据目录下）。
fn sibling_locations(
    os: &str,
    home: &Path,
    env: &dyn Fn(&str) -> Option<String>,
) -> Vec<SiblingLocation> {
    let legacy = LEGACY_CLAWDAO_BUNDLE_ID;
    let current = CLAWDAO_BUNDLE_ID;
    let mut out = Vec::new();
    match os {
        "macos" => {
            let lib = home.join("Library");
            for (label, dir) in [
                ("WebKit(LocalStorage/IndexedDB)", "WebKit"),
                ("Caches", "Caches"),
                ("HTTPStorages(Cookie)", "HTTPStorages"),
            ] {
                out.push(SiblingLocation {
                    label,
                    legacy: lib.join(dir).join(legacy),
                    target: lib.join(dir).join(current),
                });
            }
            // HTTPStorages 的 Cookie 可能是 `<id>.binarycookies` **文件**，也可能在
            // `<id>/` 目录里 —— 上面按目录搬，这里补文件那一种。
            out.push(SiblingLocation {
                label: "HTTPStorages(Cookie 文件)",
                legacy: lib
                    .join("HTTPStorages")
                    .join(format!("{legacy}.binarycookies")),
                target: lib
                    .join("HTTPStorages")
                    .join(format!("{current}.binarycookies")),
            });
            out.push(SiblingLocation {
                label: "Preferences",
                legacy: lib.join("Preferences").join(format!("{legacy}.plist")),
                target: lib.join("Preferences").join(format!("{current}.plist")),
            });
        }
        "windows" => {
            let local = env("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join("AppData").join("Local"));
            out.push(SiblingLocation {
                label: "WebView2 用户数据",
                legacy: local.join(legacy),
                target: local.join(current),
            });
        }
        _ => {}
    }
    out
}

fn read_env_dir(env: &dyn Fn(&str) -> Option<String>, key: &str) -> Option<String> {
    let v = env(key)?;
    let v = v.trim();
    if v.is_empty() || v == "undefined" || v == "null" {
        return None;
    }
    Some(v.to_string())
}

// ─── 搬盘 ─────────────────────────────────────────────────────────────

/// 目录树里是否存在**任何一个文件**（只有空目录 ⇒ false）。读不了的条目当作「有东西」
/// （宁可不动盘，也不要误覆盖）。
fn tree_has_files(dir: &Path) -> bool {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return false,
    };
    for entry in entries.flatten() {
        let p = entry.path();
        // 跟随软链：指向文件就算「有数据」；stat 失败（失效软链）也算有东西。
        match fs::metadata(&p) {
            Ok(st) if st.is_dir() => {
                if tree_has_files(&p) {
                    return true;
                }
            }
            Ok(_) => return true,
            Err(_) => return true,
        }
    }
    false
}

#[cfg(unix)]
fn copy_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(src)?, dst)
}

#[cfg(not(unix))]
fn copy_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    fs::copy(src, dst).map(|_| ())
}

/// 主数据目录：规则 ①~⑤。**纯函数**（只依赖入参路径）。
pub fn migrate_app_data_dir(
    legacy_dir: &Path,
    target_dir: &Path,
    marker_filename: &str,
    now_rfc3339: &str,
) -> (AppDataStatus, String) {
    let marker = target_dir.join(marker_filename);
    if marker.exists() {
        return (
            AppDataStatus::AlreadyMigrated,
            format!("已迁移过（标记：{}）", marker.display()),
        );
    }
    if !legacy_dir.exists() || !tree_has_files(legacy_dir) {
        return (AppDataStatus::NoLegacy, "旧数据目录不存在或没有数据".into());
    }
    if target_dir.exists() && tree_has_files(target_dir) {
        return (
            AppDataStatus::TargetInUse,
            "新旧数据目录同时有数据 ⇒ 不迁移（保留现状，请人工确认）".into(),
        );
    }

    // 先复制到同级的临时目录，成功后再原子改名 ⇒ 不会留下「搬了一半的新目录」。
    let staged = target_dir.with_file_name(format!(
        ".{}.migrating-{}",
        CLAWDAO_BUNDLE_ID,
        std::process::id()
    ));
    let attempt = (|| -> io::Result<()> {
        let _ = fs::remove_dir_all(&staged);
        if let Some(parent) = target_dir.parent() {
            fs::create_dir_all(parent)?;
        }
        copy_dir_all(legacy_dir, &staged)?;
        // 新目录此时只可能是空骨架 ⇒ 去掉。
        if target_dir.exists() {
            fs::remove_dir_all(target_dir)?;
        }
        fs::rename(&staged, target_dir)?;
        fs::write(
            &marker,
            format!(
                "{{\n  \"from\": \"{}\",\n  \"to\": \"{}\",\n  \"at\": \"{}\"\n}}\n",
                legacy_dir.display(),
                target_dir.display(),
                now_rfc3339
            ),
        )?;
        Ok(())
    })();
    if let Err(e) = attempt {
        let _ = fs::remove_dir_all(&staged);
        return (
            AppDataStatus::Failed,
            format!("迁移失败（旧数据目录未改动）：{e}"),
        );
    }

    // 旧目录改名为备份（不删 ⇒ 有退路；同时避免下次再被当成「旧数据」）。
    let backup = PathBuf::from(format!("{}.migrated-backup", legacy_dir.display()));
    let backup_note = match fs::rename(legacy_dir, &backup) {
        Ok(()) => format!("；旧目录已改名为备份：{}", backup.display()),
        Err(e) => format!("；旧目录改名备份失败（可手动删除）：{e}"),
    };
    (
        AppDataStatus::Migrated,
        format!("已把旧数据目录迁移到新目录{backup_note}"),
    )
}

/// 整目录复制（含软链；覆盖目标）。
fn copy_dir_all(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)?.flatten() {
        let src = entry.path();
        let dst = to.join(entry.file_name());
        let file_type = fs::symlink_metadata(&src)?.file_type();
        if file_type.is_symlink() {
            copy_symlink(&src, &dst)?;
        } else if file_type.is_dir() {
            copy_dir_all(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 同辈目录 / 文件：旧的有、新的没有 ⇒ 复制；两边都有 ⇒ 不动。返回人读说明。
fn migrate_sibling(legacy: &Path, target: &Path, label: &str) -> String {
    let legacy_ok = if legacy.is_dir() {
        tree_has_files(legacy)
    } else {
        legacy.is_file()
    };
    if !legacy_ok {
        return format!("{label}：旧位置没有数据，跳过");
    }
    let target_ok = if target.is_dir() {
        tree_has_files(target)
    } else {
        target.is_file()
    };
    if target_ok {
        return format!("{label}：新旧位置都有数据 ⇒ 未覆盖（需要时由 sidecar 合并 LocalStorage）");
    }
    let attempt = if legacy.is_dir() {
        // 目标可能是空骨架目录 ⇒ 先清掉再整体复制，避免「半新半旧」。
        if target.exists() {
            fs::remove_dir_all(target)
        } else if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
        } else {
            Ok(())
        }
        .and_then(|_| copy_dir_all(legacy, target))
    } else if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .and_then(|_| fs::copy(legacy, target))
            .map(|_| ())
    } else {
        fs::copy(legacy, target).map(|_| ())
    };
    match attempt {
        Ok(()) => format!(
            "{label}：已复制 {} → {}",
            legacy.display(),
            target.display()
        ),
        Err(e) => format!("{label}：复制失败（旧位置未改动）：{e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "clawdao-bundle-migration-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(p: &Path, body: &str) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    #[test]
    fn app_data_moves_when_target_is_only_a_skeleton() {
        let root = tmp("appdata");
        let legacy = root.join("net.ddn.clawdao");
        let target = root.join("net.clawdao");
        touch(&legacy.join("clawdao.db"), "db");
        touch(&legacy.join("store.bin"), "store");
        // Rust bootstrap 在迁移之前不该建骨架 —— 但万一建了（空目录），也算「空」。
        fs::create_dir_all(target.join("models")).unwrap();

        let (status, _) = migrate_app_data_dir(&legacy, &target, "marker", "2026-12-28T00:00:00Z");

        assert_eq!(status, AppDataStatus::Migrated);
        assert_eq!(
            fs::read_to_string(target.join("store.bin")).unwrap(),
            "store"
        );
        assert!(target.join("marker").is_file());
        assert!(root
            .join("net.ddn.clawdao.migrated-backup")
            .join("clawdao.db")
            .is_file());
        assert!(!legacy.exists());
    }

    #[test]
    fn app_data_is_idempotent_via_marker() {
        let root = tmp("marker");
        let legacy = root.join("legacy");
        let target = root.join("target");
        touch(&legacy.join("a"), "a");
        assert_eq!(
            migrate_app_data_dir(&legacy, &target, "marker", "t").0,
            AppDataStatus::Migrated
        );
        // 第二次：标记在 ⇒ 不动盘，哪怕旧目录（备份）还在。
        assert_eq!(
            migrate_app_data_dir(&legacy, &target, "marker", "t").0,
            AppDataStatus::AlreadyMigrated
        );
    }

    #[test]
    fn app_data_never_overwrites_a_target_that_has_data() {
        let root = tmp("inuse");
        let legacy = root.join("legacy");
        let target = root.join("target");
        touch(&legacy.join("a"), "old");
        touch(&target.join("b"), "new");
        let (status, _) = migrate_app_data_dir(&legacy, &target, "marker", "t");
        assert_eq!(status, AppDataStatus::TargetInUse);
        assert_eq!(fs::read_to_string(target.join("b")).unwrap(), "new");
        assert!(legacy.join("a").is_file());
    }

    #[test]
    fn app_data_without_legacy_is_a_no_op() {
        let root = tmp("nolegacy");
        let (status, _) =
            migrate_app_data_dir(&root.join("legacy"), &root.join("target"), "marker", "t");
        assert_eq!(status, AppDataStatus::NoLegacy);
        assert!(!root.join("target").exists());
    }

    #[test]
    fn sibling_is_copied_only_when_target_is_empty() {
        let root = tmp("sibling");
        let legacy = root.join("WebKit").join("net.ddn.clawdao");
        let target = root.join("WebKit").join("net.clawdao");
        touch(
            &legacy.join("WebsiteData/Default/h1/h1/LocalStorage/localstorage.sqlite3"),
            "ls",
        );
        fs::create_dir_all(&target).unwrap();
        assert!(migrate_sibling(&legacy, &target, "WebKit").contains("已复制"));
        assert!(target
            .join("WebsiteData/Default/h1/h1/LocalStorage/localstorage.sqlite3")
            .is_file());

        // 两边都有数据 ⇒ 不覆盖。
        touch(&target.join("mine"), "keep");
        let note = migrate_sibling(&legacy, &target, "WebKit");
        assert!(note.contains("未覆盖"), "{note}");
    }

    #[test]
    fn sibling_single_file_is_copied() {
        let root = tmp("plist");
        let legacy = root.join("old.plist");
        let target = root.join("new.plist");
        touch(&legacy, "plist");
        assert!(migrate_sibling(&legacy, &target, "Preferences").contains("已复制"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "plist");
    }

    #[test]
    fn before_launch_covers_app_data_and_siblings_and_honors_env_override() {
        let root = tmp("launch");
        let home = root.join("home");
        fs::create_dir_all(&home).unwrap();
        let none = |_: &str| -> Option<String> { None };
        // 准备：旧主数据 + 旧 WebKit + 旧 Preferences。
        touch(
            &home.join("Library/Application Support/net.ddn.clawdao/store.bin"),
            "s",
        );
        touch(&home.join("Library/WebKit/net.ddn.clawdao/x"), "w");
        touch(&home.join("Library/Preferences/net.ddn.clawdao.plist"), "p");

        let report = migrate_before_launch(&none, "macos", &home, "t");
        assert_eq!(report.app_data, Some(AppDataStatus::Migrated));
        assert!(home
            .join("Library/Application Support/net.clawdao/store.bin")
            .is_file());
        assert!(home.join("Library/WebKit/net.clawdao/x").is_file());
        assert!(home.join("Library/Preferences/net.clawdao.plist").is_file());
        // 原位置保留（同辈目录只复制、不改名）。
        assert!(home.join("Library/WebKit/net.ddn.clawdao/x").is_file());

        // 设了 CLAWDAO_APP_DATA_DIR ⇒ 主数据目录不动（即使还有另一份旧数据）。
        let home2 = root.join("home2");
        touch(
            &home2.join("Library/Application Support/net.ddn.clawdao/store.bin"),
            "s",
        );
        let env = |k: &str| -> Option<String> {
            (k == "CLAWDAO_APP_DATA_DIR").then(|| root.join("override").display().to_string())
        };
        let report = migrate_before_launch(&env, "macos", &home2, "t");
        assert_eq!(report.app_data, Some(AppDataStatus::SkippedEnvOverride));
        assert!(home2
            .join("Library/Application Support/net.ddn.clawdao/store.bin")
            .is_file());
    }

    #[test]
    fn windows_uses_local_app_data_for_webview2() {
        let root = tmp("win");
        let home = root.join("home");
        let env = |k: &str| -> Option<String> {
            (k == "LOCALAPPDATA").then(|| root.join("Local").display().to_string())
        };
        let locs = sibling_locations("windows", &home, &env);
        assert_eq!(locs.len(), 1);
        assert_eq!(
            locs[0].legacy,
            root.join("Local").join(LEGACY_CLAWDAO_BUNDLE_ID)
        );
        assert_eq!(locs[0].target, root.join("Local").join(CLAWDAO_BUNDLE_ID));
        // Linux 没有以 bundle id 命名的其它位置。
        assert!(sibling_locations("linux", &home, &env).is_empty());
    }
}
