use std::collections::HashMap;
use std::sync::{Mutex, LazyLock};
use tauri::webview::WebviewWindowBuilder;
use tauri::{command, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow};
use tauri_plugin_store::StoreExt;

const OVERLAY_LABEL: &str = "overlay";
const OVERLAY_DEFAULT_WIDTH: f64 = 400.0;
const OVERLAY_DEFAULT_HEIGHT: f64 = 500.0;
const OVERLAY_MIN_WIDTH: f64 = 200.0;
const OVERLAY_MIN_HEIGHT: f64 = 280.0;
const OVERLAY_MAX_WIDTH: f64 = 600.0;
const OVERLAY_MAX_HEIGHT: f64 = 800.0;

/// Per-character avatar state — supports multiple overlay windows
static AVATAR_STATES: LazyLock<Mutex<HashMap<String, AvatarState>>> = LazyLock::new(|| {
    Mutex::new(HashMap::new())
});

struct AvatarState {
    avatar_type: String,
    model_url: String,
    background_url: String,
}

fn overlay_label(char_id: &str) -> String {
    format!("overlay-{}", char_id)
}

fn create_overlay_window_internal(app: &AppHandle) -> Result<WebviewWindow, String> {
    // Legacy single-overlay window creation (for backward compatibility)
    create_character_overlay_window_internal(app, "default")
}

fn create_character_overlay_window_internal(app: &AppHandle, char_id: &str) -> Result<WebviewWindow, String> {
    let label = overlay_label(char_id);
    // Offset each character's window slightly so they don't stack perfectly
    let offset = char_id.len() as f64 * 15.0;
    let x = 100.0 + offset;
    let y = 100.0 + offset;

    let url = format!("/overlay?charId={}", char_id);

    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("ClawDao Overlay")
        .inner_size(OVERLAY_DEFAULT_WIDTH, OVERLAY_DEFAULT_HEIGHT)
        .position(x, y)
        .min_inner_size(OVERLAY_MIN_WIDTH, OVERLAY_MIN_HEIGHT)
        .max_inner_size(OVERLAY_MAX_WIDTH, OVERLAY_MAX_HEIGHT)
        .always_on_top(true)
        .transparent(true)
        .decorations(false)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .build()
        .map_err(|e| format!("Failed to create overlay window: {}", e))?;

    // Inject charId into the window's JS context so frontend can read it reliably
    // getCurrentWebviewWindow() sometimes fails in dynamically-created windows
    let inject_js = format!(
        "window.__OVERLAY_CHAR_ID__ = '{}'; console.log('[Overlay] charId injected:', '{}');",
        char_id, char_id
    );
    if let Err(e) = window.eval(&inject_js) {
        eprintln!("[Overlay] Failed to inject charId JS: {}", e);
    }

    Ok(window)
}

// ─── Legacy single-overlay commands (backward compatible) ───

/// 获取 Overlay 是否可见
#[command]
pub fn get_overlay_visible(app: AppHandle) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        Ok(window.is_visible().unwrap_or(false))
    } else {
        Ok(false)
    }
}

/// 切换 Overlay 显示/隐藏
#[command]
pub fn toggle_overlay(app: AppHandle) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            window.hide().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            Ok(true)
        }
    } else {
        let window = create_overlay_window_internal(&app)?;
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
        Ok(true)
    }
}

/// 显示 Overlay
#[command]
pub fn show_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    } else {
        let window = create_overlay_window_internal(&app)?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 隐藏 Overlay
#[command]
pub fn hide_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 移动 Overlay 到绝对位置
#[command]
pub fn move_overlay(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y }))
            .map_err(|e| e.to_string())?;
        save_overlay_position_internal(&app, x, y)?;
    }
    Ok(())
}

/// 通过 delta 移动 Overlay（用于手动拖拽）
#[command]
pub fn move_overlay_by_delta(app: AppHandle, delta_x: f64, delta_y: f64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        let current = window.outer_position().map_err(|e| e.to_string())?;
        let scale_factor = window.scale_factor().unwrap_or(1.0);
        let new_x = current.x as f64 / scale_factor + delta_x;
        let new_y = current.y as f64 / scale_factor + delta_y;
        window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x: new_x, y: new_y }))
            .map_err(|e| e.to_string())?;
        save_overlay_position_internal(&app, new_x, new_y)?;
    }
    Ok(())
}

/// 调整 Overlay 大小
#[command]
pub fn resize_overlay(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        let w = width.clamp(OVERLAY_MIN_WIDTH, OVERLAY_MAX_WIDTH);
        let h = height.clamp(OVERLAY_MIN_HEIGHT, OVERLAY_MAX_HEIGHT);
        window.set_size(tauri::Size::Logical(tauri::LogicalSize { width: w, height: h }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 重置 Overlay 到默认大小和位置
#[command]
pub fn reset_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        let (default_x, default_y) = {
            let default_x = 60.0;
            let default_y = if let Ok(monitors) = app.available_monitors() {
                if let Some(monitor) = monitors.first() {
                    let size = monitor.size();
                    let scale = monitor.scale_factor();
                    ((size.height as f64 / scale - OVERLAY_DEFAULT_HEIGHT) / 2.0).max(0.0)
                } else {
                    100.0
                }
            } else {
                100.0
            };
            (default_x, default_y)
        };
        window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: OVERLAY_DEFAULT_WIDTH,
            height: OVERLAY_DEFAULT_HEIGHT,
        })).map_err(|e| e.to_string())?;
        window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x: default_x, y: default_y }))
            .map_err(|e| e.to_string())?;
        save_overlay_position_internal(&app, default_x, default_y)?;
    }
    Ok(())
}

/// 保存当前 avatar 状态到 Rust 端（供 overlay 查询）
#[command]
pub fn set_avatar_state(avatar_type: String, model_url: String, background_url: String) -> Result<(), String> {
    let mut states = AVATAR_STATES.lock().map_err(|e| e.to_string())?;
    states.insert("default".to_string(), AvatarState {
        avatar_type,
        model_url,
        background_url,
    });
    Ok(())
}

/// 获取当前 avatar 状态
#[command]
pub fn get_avatar_state() -> Result<AvatarStateResponse, String> {
    let states = AVATAR_STATES.lock().map_err(|e| e.to_string())?;
    let state = states.get("default").cloned().unwrap_or_else(|| AvatarState {
        avatar_type: String::from("none"),
        model_url: String::new(),
        background_url: String::new(),
    });
    Ok(AvatarStateResponse {
        avatar_type: state.avatar_type,
        model_url: state.model_url,
        background_url: state.background_url,
    })
}

// ─── Per-character overlay commands (multi-overlay support) ───

/// 切换指定角色的 Overlay 显示/隐藏
#[command]
pub fn toggle_character_overlay(app: AppHandle, char_id: String) -> Result<bool, String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            window.hide().map_err(|e| e.to_string())?;
            let _ = app.emit("overlay:hidden", serde_json::json!({ "charId": char_id }));
            Ok(false)
        } else {
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            let _ = app.emit("overlay:shown", serde_json::json!({ "charId": char_id }));
            Ok(true)
        }
    } else {
        let window = create_character_overlay_window_internal(&app, &char_id)?;
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
        let _ = app.emit("overlay:shown", serde_json::json!({ "charId": char_id }));
        Ok(true)
    }
}

/// 显示指定角色的 Overlay
#[command]
pub fn show_character_overlay(app: AppHandle, char_id: String) -> Result<(), String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    } else {
        let window = create_character_overlay_window_internal(&app, &char_id)?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    let _ = app.emit("overlay:shown", serde_json::json!({ "charId": char_id }));
    Ok(())
}

/// 隐藏指定角色的 Overlay
#[command]
pub fn hide_character_overlay(app: AppHandle, char_id: String) -> Result<(), String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        window.hide().map_err(|e| e.to_string())?;
    }
    let _ = app.emit("overlay:hidden", serde_json::json!({ "charId": char_id }));
    Ok(())
}

/// 通过 delta 移动指定角色的 Overlay
#[command]
pub fn move_character_overlay_by_delta(app: AppHandle, char_id: String, delta_x: f64, delta_y: f64) -> Result<(), String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        let current = window.outer_position().map_err(|e| e.to_string())?;
        let scale_factor = window.scale_factor().unwrap_or(1.0);
        let new_x = current.x as f64 / scale_factor + delta_x;
        let new_y = current.y as f64 / scale_factor + delta_y;
        window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x: new_x, y: new_y }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 调整指定角色的 Overlay 大小
#[command]
pub fn resize_character_overlay(app: AppHandle, char_id: String, width: f64, height: f64) -> Result<(), String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        let w = width.clamp(OVERLAY_MIN_WIDTH, OVERLAY_MAX_WIDTH);
        let h = height.clamp(OVERLAY_MIN_HEIGHT, OVERLAY_MAX_HEIGHT);
        window.set_size(tauri::Size::Logical(tauri::LogicalSize { width: w, height: h }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 保存指定角色的 avatar 状态
#[command]
pub fn set_character_avatar_state(char_id: String, avatar_type: String, model_url: String, background_url: String) -> Result<(), String> {
    let mut states = AVATAR_STATES.lock().map_err(|e| e.to_string())?;
    states.insert(char_id, AvatarState {
        avatar_type,
        model_url,
        background_url,
    });
    Ok(())
}

/// 获取指定角色的 avatar 状态
#[command]
pub fn get_character_avatar_state(char_id: String) -> Result<AvatarStateResponse, String> {
    let states = AVATAR_STATES.lock().map_err(|e| e.to_string())?;
    let state = states.get(&char_id).cloned().unwrap_or_else(|| AvatarState {
        avatar_type: String::from("none"),
        model_url: String::new(),
        background_url: String::new(),
    });
    Ok(AvatarStateResponse {
        avatar_type: state.avatar_type,
        model_url: state.model_url,
        background_url: state.background_url,
    })
}

/// 获取指定角色的 Overlay 当前位置和大小
#[command]
pub fn get_character_overlay_bounds(app: AppHandle, char_id: String) -> Result<Option<OverlayBounds>, String> {
    let label = overlay_label(&char_id);
    if let Some(window) = app.get_webview_window(&label) {
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        let size = window.inner_size().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().unwrap_or(1.0);
        Ok(Some(OverlayBounds {
            x: pos.x as f64 / scale,
            y: pos.y as f64 / scale,
            width: size.width as f64 / scale,
            height: size.height as f64 / scale,
        }))
    } else {
        Ok(None)
    }
}

#[derive(serde::Serialize, Clone)]
pub struct AvatarStateResponse {
    pub avatar_type: String,
    pub model_url: String,
    pub background_url: String,
}

fn save_overlay_position_internal(app: &AppHandle, x: f64, y: f64) -> Result<(), String> {
    let store = app.store("overlay-position.bin").map_err(|e| e.to_string())?;
    store.set("x", x);
    store.set("y", y);
    store.save().map_err(|e| e.to_string())
}

fn load_overlay_position_internal(app: &AppHandle) -> Result<Option<(f64, f64)>, String> {
    let store = app.store("overlay-position.bin").map_err(|e| e.to_string())?;
    let x = store.get("x").and_then(|v| v.as_f64());
    let y = store.get("y").and_then(|v| v.as_f64());
    Ok(x.zip(y))
}

/// 保存 Overlay 位置到 store
#[command]
pub fn save_overlay_position(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    save_overlay_position_internal(&app, x, y)
}

/// 加载 Overlay 位置
#[command]
pub fn load_overlay_position(app: AppHandle) -> Result<Option<(f64, f64)>, String> {
    load_overlay_position_internal(&app)
}

/// 聚焦主窗口（供 overlay 按钮调用）
#[command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 获取 Overlay 当前位置和大小 (legacy)
#[command]
pub fn get_overlay_bounds(app: AppHandle) -> Result<Option<OverlayBounds>, String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        let size = window.inner_size().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().unwrap_or(1.0);
        Ok(Some(OverlayBounds {
            x: pos.x as f64 / scale,
            y: pos.y as f64 / scale,
            width: size.width as f64 / scale,
            height: size.height as f64 / scale,
        }))
    } else {
        Ok(None)
    }
}

#[derive(serde::Serialize)]
pub struct OverlayBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

// Clone impl for AvatarState (needed for get_character_avatar_state)
impl Clone for AvatarState {
    fn clone(&self) -> Self {
        AvatarState {
            avatar_type: self.avatar_type.clone(),
            model_url: self.model_url.clone(),
            background_url: self.background_url.clone(),
        }
    }
}
