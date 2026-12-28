//! macOS 实现：CoreGraphics（CGEvent）+ ApplicationServices（AXUIElement）。
//!
//! ## 坐标系（⭐ 容易搞错，写死在这里）
//!
//! * CGEvent / AXUIElement 的坐标是**点（point）**，原点在本显示器左上角；
//! * `screenshots` 截出来的图是**像素**（Retina 上 = 点 × scaleFactor）；
//! * 契约要求的是 **0..1000 网格**。
//!
//! ⇒ 统一换算：`点 = 原点 + 网格/1000 × bounds.size`；`像素 = 点 × (图宽 / bounds 宽)`。
//!
//! ## 文件划分（单文件曾 808 行 ⇒ 撞 800 行硬门禁 ⇒ 拆分而非豁免）
//!
//! | 文件 | 内容 |
//! |---|---|
//! | `macos.rs`（本文件） | 几何换算 / 权限 / 截屏 / 采样 |
//! | `macos/ffi.rs` | 原生绑定 + CF/AX 辅助 + arena |
//! | `macos/ax.rs` | 可访问性控件树 |
//! | `macos/input.rs` | 指针 / 键盘注入 |

use super::*;

mod ax;
mod ffi;
mod input;

use ffi::{AXIsProcessTrusted, CGDisplayBounds, CGMainDisplayID, CGPoint, CGPreflightScreenCaptureAccess, CGRect};

pub use ax::ui_tree;
pub use input::{keyboard, pointer};

fn main_bounds() -> CGRect {
    // SAFETY: 无参数副作用的纯查询。
    unsafe { CGDisplayBounds(CGMainDisplayID()) }
}

/// 网格 → 点坐标。
fn grid_to_point(gx: f64, gy: f64, bounds: &CGRect) -> CGPoint {
    CGPoint {
        x: bounds.origin.x + grid_to_ratio(gx) * bounds.size.width,
        y: bounds.origin.y + grid_to_ratio(gy) * bounds.size.height,
    }
}

/// 点坐标 → 网格（0..1000，四舍五入）。
fn point_to_grid(p: CGPoint, bounds: &CGRect) -> (u32, u32) {
    let gx = ((p.x - bounds.origin.x) / bounds.size.width * GRID_MAX).round();
    let gy = ((p.y - bounds.origin.y) / bounds.size.height * GRID_MAX).round();
    (gx.clamp(0.0, GRID_MAX) as u32, gy.clamp(0.0, GRID_MAX) as u32)
}

fn require_screen_recording() -> Result<(), String> {
    // SAFETY: 纯查询，不弹窗。
    if unsafe { CGPreflightScreenCaptureAccess() } {
        Ok(())
    } else {
        Err(
            "没有屏幕录制授权，无法截屏。请在「系统设置 → 隐私与安全性 → 屏幕录制」中勾选 ClawDao，\
             然后退出并重新打开应用。"
                .to_string(),
        )
    }
}

fn require_accessibility() -> Result<(), String> {
    // SAFETY: 纯查询，不弹窗。
    if unsafe { AXIsProcessTrusted() } {
        Ok(())
    } else {
        Err(
            "没有辅助功能授权，无法读取控件树或注入输入。请在「系统设置 → 隐私与安全性 → 辅助功能」中\
             勾选 ClawDao，然后退出并重新打开应用。"
                .to_string(),
        )
    }
}

fn encode_jpeg_base64(img: &image::RgbImage, quality: u8) -> Result<String, String> {
    let mut buf: Vec<u8> = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
    encoder
        .encode(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| format!("JPEG 编码失败：{e}"))?;
    Ok(base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        &buf,
    ))
}

fn capture_full() -> Result<(image::RgbaImage, CGRect), String> {
    require_screen_recording()?;
    let screens = screenshots::Screen::all().map_err(|e| format!("读取屏幕列表失败：{e}"))?;
    if screens.is_empty() {
        return Err("没有找到任何屏幕".to_string());
    }
    let screen = screens
        .iter()
        .find(|s| s.display_info.is_primary)
        .unwrap_or(&screens[0]);
    let raw = screen.capture().map_err(|e| format!("截屏失败：{e}"))?;

    // ⭐ `screenshots 0.8` 依赖的是 **image 0.24**，本 crate 用的是 **0.25**
    //   ⇒ 类型不通用（编译器会报「多个不同版本的 image」）。
    //   两者都是 RGBA8、行优先、无 padding ⇒ 直接搬字节，不重新编码。
    let (w, h) = (raw.width(), raw.height());
    let bytes = raw.into_raw();
    let img = image::RgbaImage::from_raw(w, h, bytes)
        .ok_or_else(|| "截屏结果的字节数与宽高对不上".to_string())?;
    Ok((img, main_bounds()))
}

// ── 能力 ───────────────────────────────────────────────────────────────

pub fn capabilities() -> ComputerUseCapabilities {
    let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
    let accessibility = unsafe { AXIsProcessTrusted() };
    let detail = match (screen_recording, accessibility) {
        (true, true) => "已获得屏幕录制与辅助功能授权，computer-use 可用。".to_string(),
        (false, true) => "缺少屏幕录制授权：无法截屏（控件树与输入注入可用）。".to_string(),
        (true, false) => "缺少辅助功能授权：无法读取控件树、也无法注入输入（截屏可用）。".to_string(),
        (false, false) => {
            "缺少屏幕录制与辅助功能授权：截屏、控件树、输入注入都不可用。\
             请在「系统设置 → 隐私与安全性」里勾选 ClawDao 后重启应用。"
                .to_string()
        }
    };
    ComputerUseCapabilities {
        platform: "macos".to_string(),
        supported: true,
        screen_recording,
        accessibility,
        detail,
    }
}

// ── 截屏 ───────────────────────────────────────────────────────────────

pub fn screen_capture(req: &ScreenCaptureRequest) -> Result<ScreenCaptureResult, String> {
    let (img, bounds) = capture_full()?;
    let max_edge = req
        .max_edge
        .unwrap_or(SCREENSHOT_MAX_EDGE)
        .clamp(64, SCREENSHOT_MAX_EDGE);

    let (w, h) = (img.width(), img.height());
    let long_edge = w.max(h);
    let (out_w, out_h) = if long_edge > max_edge {
        let ratio = max_edge as f64 / long_edge as f64;
        (
            ((w as f64 * ratio).round() as u32).max(1),
            ((h as f64 * ratio).round() as u32).max(1),
        )
    } else {
        (w, h)
    };

    let resized = if (out_w, out_h) == (w, h) {
        img
    } else {
        image::imageops::resize(&img, out_w, out_h, image::imageops::FilterType::Triangle)
    };
    let rgb = image::DynamicImage::ImageRgba8(resized).to_rgb8();
    let base64 = encode_jpeg_base64(&rgb, 78)?;

    Ok(ScreenCaptureResult {
        base64,
        mime: "image/jpeg".to_string(),
        width: out_w,
        height: out_h,
        screen_width: bounds.size.width.round() as u32,
        screen_height: bounds.size.height.round() as u32,
    })
}

// ── 采样（动作后验证）──────────────────────────────────────────────────

pub fn sample_region(req: &SampleRequest) -> Result<SampleResult, String> {
    let (img, bounds) = capture_full()?;
    let center = grid_to_point(req.x, req.y, &bounds);

    let scale_x = img.width() as f64 / bounds.size.width;
    let scale_y = img.height() as f64 / bounds.size.height;

    // 采样区域（点）→ 夹到屏幕内 → 换算成像素。
    let half_w = SAMPLE_PATCH_WIDTH / 2.0;
    let half_h = SAMPLE_PATCH_HEIGHT / 2.0;
    let px0 = ((center.x - half_w - bounds.origin.x).max(0.0)) * scale_x;
    let py0 = ((center.y - half_h - bounds.origin.y).max(0.0)) * scale_y;
    let px1 = ((center.x + half_w - bounds.origin.x).min(bounds.size.width)) * scale_x;
    let py1 = ((center.y + half_h - bounds.origin.y).min(bounds.size.height)) * scale_y;

    let x = px0.round().max(0.0) as u32;
    let y = py0.round().max(0.0) as u32;
    let w = (px1.round().max(0.0) as u32).saturating_sub(x);
    let h = (py1.round().max(0.0) as u32).saturating_sub(y);
    if w == 0 || h == 0 || x >= img.width() || y >= img.height() {
        return Err("采样区域落在屏幕外".to_string());
    }
    let w = w.min(img.width() - x);
    let h = h.min(img.height() - y);

    let cropped = image::imageops::crop_imm(&img, x, y, w, h).to_image();
    let resized = image::imageops::resize(
        &cropped,
        SAMPLE_OUT_WIDTH,
        SAMPLE_OUT_HEIGHT,
        image::imageops::FilterType::Triangle,
    );

    Ok(SampleResult {
        width: SAMPLE_OUT_WIDTH,
        height: SAMPLE_OUT_HEIGHT,
        rgba_base64: base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            resized.as_raw(),
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ffi::CGSize;

    #[test]
    fn grid_roundtrip_is_stable() {
        let bounds = CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize {
                width: 1512.0,
                height: 982.0,
            },
        };
        let p = grid_to_point(500.0, 250.0, &bounds);
        assert_eq!(p.x, 756.0);
        assert_eq!(p.y, 245.5);
        let (gx, gy) = point_to_grid(p, &bounds);
        assert_eq!((gx, gy), (500, 250));
    }

    #[test]
    fn grid_conversion_handles_offset_display() {
        let bounds = CGRect {
            origin: CGPoint { x: 1512.0, y: 0.0 },
            size: CGSize {
                width: 1000.0,
                height: 1000.0,
            },
        };
        let p = grid_to_point(0.0, 0.0, &bounds);
        assert_eq!(p.x, 1512.0);
        let (gx, _) = point_to_grid(CGPoint { x: 1512.0, y: 0.0 }, &bounds);
        assert_eq!(gx, 0);
    }
}
