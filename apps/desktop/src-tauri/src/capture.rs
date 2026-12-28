use serde::{Deserialize, Serialize};
use tauri::command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotResult {
    pub base64: String,
    pub width: u32,
    pub height: u32,
}

/// 全屏截图
#[command]
pub async fn capture_screen() -> Result<ScreenshotResult, String> {
    tokio::task::spawn_blocking(|| {
        let screens = screenshots::Screen::all().map_err(|e| format!("Failed to get screens: {}", e))?;
        if screens.is_empty() {
            return Err("No screens found".to_string());
        }

        // Capture primary screen (or first available)
        let screen = &screens[0];
        let image = screen.capture().map_err(|e| format!("Capture failed: {}", e))?;

        let width = image.width();
        let height = image.height();

        // Convert to PNG and base64
        let mut png_data: Vec<u8> = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_data, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&image.to_vec()).map_err(|e| e.to_string())?;
        }

        let base64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png_data);

        Ok(ScreenshotResult { base64, width, height })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 区域截图（由前端传入坐标）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureAreaRequest {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub screen_index: Option<usize>,
}

#[command]
pub async fn capture_area(req: CaptureAreaRequest) -> Result<ScreenshotResult, String> {
    tokio::task::spawn_blocking(move || {
        let screens = screenshots::Screen::all().map_err(|e| format!("Failed to get screens: {}", e))?;
        if screens.is_empty() {
            return Err("No screens found".to_string());
        }

        let screen = screens.get(req.screen_index.unwrap_or(0)).ok_or("Invalid screen index")?;
        let image = screen
            .capture_area(req.x, req.y, req.width, req.height)
            .map_err(|e| format!("Area capture failed: {}", e))?;

        let width = image.width();
        let height = image.height();

        let mut png_data: Vec<u8> = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_data, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&image.to_vec()).map_err(|e| e.to_string())?;
        }

        let base64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png_data);

        Ok(ScreenshotResult { base64, width, height })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}
