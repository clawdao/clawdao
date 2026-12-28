use lazy_static::lazy_static;
use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

lazy_static! {
    static ref FILE_WATCHER: Mutex<Option<notify::RecommendedWatcher>> = Mutex::new(None);
}

#[derive(Clone, Serialize)]
pub struct FileWatcherEvent {
    pub path: String,
    pub is_dir: bool,
}

/// Start a recursive file watcher on the sessions/ and agents/ directories
/// under the given root_path. Emits `file:watcher:created` Tauri events
/// when new files are detected.
#[tauri::command]
pub fn start_file_watcher(root_path: String, app_handle: AppHandle) -> Result<(), String> {
    let handle = app_handle.clone();

    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(event) = res {
            if matches!(event.kind, EventKind::Create(_)) {
                for path in event.paths {
                    // ⭐ v1.0.39 跨平台口径（coding-standards §13）：Windows 上
                    // to_string_lossy() 产出 `\`，而唯一消费者（fileWatcherBridge）
                    // 按 `/` 分段解析 agentId ⇒ 统一发 POSIX `/`，与 sidecar 的
                    // list_directory 相对路径口径一致。
                    let rel_path = path.to_string_lossy().replace('\\', "/");
                    let is_dir = path.is_dir();
                    let _ = handle.emit(
                        "file:watcher:created",
                        FileWatcherEvent {
                            path: rel_path,
                            is_dir,
                        },
                    );
                }
            }
        }
    })
    .map_err(|e| e.to_string())?;

    // Watch both sessions/ and agents/ subdirectories.
    // ⭐ 不再 `format!("{}/{}")` —— Windows root 是 `C:\...`，硬拼 `/` 会产出
    //   `C:\.../sessions` 混合串。用 PathBuf::join 交给标准库按平台选分隔符。
    let root = root_path.trim_end_matches(['/', '\\']);
    let root_dir = std::path::Path::new(root);
    for subdir in &["sessions", "agents"] {
        let dir_path = root_dir.join(subdir);
        let dir = dir_path.as_path();
        if dir.exists() {
            watcher
                .watch(dir, RecursiveMode::Recursive)
                .map_err(|e| format!("Failed to watch {}: {}", dir_path.display(), e))?;
        }
    }

    let mut guard = FILE_WATCHER.lock().map_err(|e| e.to_string())?;
    *guard = Some(watcher);

    println!(
        "[FileWatcher] Started watching {} and {}",
        root_dir.join("sessions").display(),
        root_dir.join("agents").display(),
    );
    Ok(())
}

/// Stop the file watcher by dropping the underlying watcher handle.
#[tauri::command]
pub fn stop_file_watcher() -> Result<(), String> {
    let mut guard = FILE_WATCHER.lock().map_err(|e| e.to_string())?;
    *guard = None;
    println!("[FileWatcher] Stopped");
    Ok(())
}
