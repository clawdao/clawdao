use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};

const TRAY_ID: &str = "main-tray";

/// Compile-time embedded logo icon (PNG) so the tray always shows
/// the ClawDao logo regardless of dev/build mode or platform.
const LOGO_ICON_BYTES: &[u8] = include_bytes!("../icons/icon.png");

/// Decode the embedded PNG into a Tauri Image (RGBA).
fn load_logo_icon(app: &AppHandle<Wry>) -> tauri::image::Image<'_> {
    decode_png_to_image(LOGO_ICON_BYTES)
        .unwrap_or_else(|_| app.default_window_icon().unwrap().clone())
}

/// Decode PNG bytes into a Tauri `Image`.
pub fn decode_png_to_image(bytes: &[u8]) -> Result<tauri::image::Image<'static>, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("PNG decode error: {}", e))?;
    let rgba = img.to_rgba8();
    let (width, height) = rgba.dimensions();
    Ok(tauri::image::Image::new_owned(rgba.into_raw(), width, height))
}

/// Ensure the main window is visible and focused before emitting an event.
fn show_and_focus_window(app: &AppHandle<Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Build tray menu with labels that depend on login state.
pub fn build_tray_menu(
    app: &AppHandle<Wry>,
    logged_in: bool,
) -> Result<Menu<Wry>, Box<dyn std::error::Error>> {
    let toggle_i = MenuItem::with_id(app, "toggle", "显示/隐藏", true, None::<&str>)?;
    let login_label = if logged_in { "🔓 退出登录" } else { "🔑 登录/账号" };
    let login_i = MenuItem::with_id(app, "login", login_label, true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let voice_i = MenuItem::with_id(app, "voice", "🎤 语音输入", true, None::<&str>)?;
    let screenshot_i = MenuItem::with_id(app, "screenshot", "📸 截图/Vision", true, None::<&str>)?;
    let overlay_i = MenuItem::with_id(app, "overlay", "👤 切换浮层", true, None::<&str>)?;
    let settings_i = MenuItem::with_id(app, "settings", "⚙️ 设置", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let update_i = MenuItem::with_id(app, "update", "🔄 检查更新", true, None::<&str>)?;
    let tutorial_i = MenuItem::with_id(app, "tutorial", "📖 教程", true, None::<&str>)?;
    let feedback_i = MenuItem::with_id(app, "feedback", "💬 反馈", true, None::<&str>)?;
    let about_i = MenuItem::with_id(app, "about", "ℹ️ 关于", true, None::<&str>)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let handover_i = MenuItem::with_id(app, "member-benefits", "👑 我的权益", logged_in, None::<&str>)?;
    let sep4 = PredefinedMenuItem::separator(app)?;
    let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[
        &toggle_i,
        &login_i,
        &sep1,
        &voice_i,
        &screenshot_i,
        &overlay_i,
        &settings_i,
        &sep2,
        &update_i,
        &tutorial_i,
        &feedback_i,
        &about_i,
        &sep3,
        &handover_i,
        &sep4,
        &quit_i,
    ])?;

    Ok(menu)
}

/// Build the tray icon with a fixed ID so it can be removed and rebuilt later.
pub fn build_tray(
    app: &AppHandle<Wry>,
    logged_in: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let menu = build_tray_menu(app, logged_in)?;
    let icon = load_logo_icon(app);

    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => {
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(true) {
                        let _ = window.hide();
                    } else {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
            "voice" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:voice", ());
            }
            "screenshot" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:screenshot", ());
            }
            "overlay" => {
                // Overlay toggle should not force main window to show —
                // users may want to keep the main window hidden while using the overlay.
                let _ = app.emit("tray:overlay", ());
            }
            "settings" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:settings", ());
            }
            "login" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:login", ());
            }
            "update" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:update", ());
            }
            "tutorial" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:tutorial", ());
            }
            "feedback" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:feedback", ());
            }
            "about" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:about", ());
            }
            "member-benefits" => {
                show_and_focus_window(app);
                let _ = app.emit("tray:member-benefits", ());
            }
            "quit" => {
                // Graceful shutdown: close the main window to trigger
                // on_window_event (CloseRequested) and the Drop chain,
                // rather than calling app.exit(0) which skips cleanup.
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                } else {
                    // No window open (e.g. --hidden) — exit directly.
                    app.exit(0);
                }
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

/// 初始化系统托盘
pub fn init_tray(app: &AppHandle<Wry>) -> Result<(), Box<dyn std::error::Error>> {
    build_tray(app, false)
}

/// Update tray menu labels based on login state.
/// Uses `set_menu` on the existing tray icon when possible, avoiding
/// the remove+rebuild cycle that causes Windows to flicker back to the
/// default icon.
#[tauri::command]
pub fn update_tray_menu(logged_in: bool, app: AppHandle<Wry>) -> Result<(), String> {
    let menu = build_tray_menu(&app, logged_in).map_err(|e| format!("Failed to build tray menu: {}", e))?;

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu)).map_err(|e| format!("Failed to set tray menu: {}", e))?;
        // Re-apply logo icon so Windows doesn't revert to the default icon.
        // On Windows `set_menu` can reset the tray icon; we wait a beat
        // for the shell to finish the menu swap before re-applying the icon.
        #[cfg(target_os = "windows")]
        std::thread::sleep(std::time::Duration::from_millis(150));
        let icon = load_logo_icon(&app);
        tray.set_icon(Some(icon)).map_err(|e| format!("Failed to set tray icon: {}", e))?;
    } else {
        // Tray not created yet (shouldn't happen in normal flow, but guard anyway)
        build_tray(&app, logged_in).map_err(|e| format!("Failed to build tray: {}", e))?;
    }

    Ok(())
}
