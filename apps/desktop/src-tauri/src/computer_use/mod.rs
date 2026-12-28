//! computer-use —— 桌面操作原语（截屏 / 可访问性控件树 / 输入注入 / 采样验证）
//!
//! ## plan 197 §19 B 线
//!
//! 侧车（sidecar）**不能**自己操作桌面：截屏要屏幕录制授权、控件树与输入注入
//! 要辅助功能授权，两者都绑在**桌面 App 的代码签名**上（TCC，plan 088 的教训）。
//! ⇒ 这里提供 6 个 Tauri 命令，sidecar 经既有 `desktop-command` 往返调用
//! （`packages/clawdao/src/server/extensions/computer-use.ts`）。
//!
//! ## 平台范围（本轮裁决 §19.0 #3）
//!
//! | 平台 | 行为 |
//! |---|---|
//! | macOS | ✅ 真实现（CoreGraphics CGEvent + AXUIElement，**不新增任何 crate**） |
//! | Windows / Linux | ⛔ **如实返回「当前平台未实现」**，不静默、不假装成功 |
//!
//! ⚠️ 为什么不给 Windows / Linux 写注入层：那些代码**在本机无法编译验证**，
//!   写进去等于把「构建能不能过」的风险留给别人的机器（coding-standards §13）。
//!   结构上已按平台分派留好口子，接的时候只补 `imp` 实现即可。
//!
//! ## 坐标口径（⭐ 与契约文件同源）
//!
//! **所有坐标都是 0..1000 的相对网格**（opensky 口径），不是像素、不是点。
//! 换算在本文件里做：网格 → 该显示器的**点（point）**坐标（CGEvent 的坐标系）。
//! 截屏走 `screenshots` crate 的整屏截取，再按「点 → 像素」的比例裁剪 / 缩放，
//! 避免该 crate `capture_area` 里点与像素混用的问题。

use serde::{Deserialize, Serialize};
use tauri::command;

/// 网格上限（与 `shared/computer-use-contract.ts` 的 `COMPUTER_USE_GRID_MAX` 同值）。
pub const GRID_MAX: f64 = 1000.0;

/// 截图长边上限（opensky：1440）。
pub const SCREENSHOT_MAX_EDGE: u32 = 1440;

/// 控件树默认最多返回多少个可编号控件（opensky：48）。
pub const UI_TREE_DEFAULT_MAX_NODES: u32 = 48;

/// 采样验证区域的宽高（**点**，opensky：240×108）。
pub const SAMPLE_PATCH_WIDTH: f64 = 240.0;
pub const SAMPLE_PATCH_HEIGHT: f64 = 108.0;

/// 采样结果统一缩放到的像素尺寸（控制回传体积：240×108×4 ≈ 104KB）。
pub const SAMPLE_OUT_WIDTH: u32 = 240;
pub const SAMPLE_OUT_HEIGHT: u32 = 108;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerUseCapabilities {
    /// `macos` / `windows` / `linux` / 其它。
    pub platform: String,
    /// 本平台是否实现了 computer-use。
    pub supported: bool,
    /// 屏幕录制授权（TCC）—— 没它截不了屏。
    pub screen_recording: bool,
    /// 辅助功能授权（TCC）—— 没它读不到控件树、也注入不了输入。
    pub accessibility: bool,
    /// 人话说明（前端直接展示）。
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureRequest {
    /// 长边上限（像素）。缺省 1440。
    pub max_edge: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureResult {
    /// JPEG 的 base64。
    pub base64: String,
    pub mime: String,
    /// 缩放后的图片宽高（像素）。
    pub width: u32,
    pub height: u32,
    /// 屏幕原始宽高（**点**）—— 模型据此理解网格换算。
    pub screen_width: u32,
    pub screen_height: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeRequest {
    pub max_nodes: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiNode {
    /// 编号（从 1 开始）—— 供模型「点第 N 个」。
    pub index: u32,
    pub role: String,
    pub name: String,
    /// 中心点（网格 0..1000）。
    pub x: u32,
    pub y: u32,
    /// 宽高（网格 0..1000）。
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeResult {
    pub app: String,
    pub window: String,
    pub nodes: Vec<UiNode>,
    /// 超过上限被截断。
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerRequest {
    /// `move` / `click` / `double_click` / `right_click` / `scroll`
    pub action: String,
    /// 网格 0..1000。
    pub x: f64,
    pub y: f64,
    /// `scroll` 的滚动量（像素单位，正 = 向下）。
    pub dy: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardRequest {
    /// `type` / `press`
    pub action: String,
    pub text: Option<String>,
    /// 组合键，例：`primary+a` / `enter` / `shift+tab`
    pub combo: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleRequest {
    /// 采样中心（网格 0..1000）。
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleResult {
    pub width: u32,
    pub height: u32,
    /// 原始 RGBA（每像素 4 字节，行优先）的 base64。
    pub rgba_base64: String,
}

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "macos")]
use macos as imp;

/// 非 macOS 平台的占位实现：**如实报未实现**（§19.0 #3）。
#[cfg(not(target_os = "macos"))]
mod imp {
    use super::*;

    const UNSUPPORTED: &str = "computer-use 当前只在 macOS 实现（Windows / Linux 尚未接入注入层）";

    pub fn capabilities() -> ComputerUseCapabilities {
        ComputerUseCapabilities {
            platform: std::env::consts::OS.to_string(),
            supported: false,
            screen_recording: false,
            accessibility: false,
            detail: UNSUPPORTED.to_string(),
        }
    }

    pub fn screen_capture(_req: &ScreenCaptureRequest) -> Result<ScreenCaptureResult, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn ui_tree(_req: &UiTreeRequest) -> Result<UiTreeResult, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn pointer(_req: &PointerRequest) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn keyboard(_req: &KeyboardRequest) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn sample_region(_req: &SampleRequest) -> Result<SampleResult, String> {
        Err(UNSUPPORTED.to_string())
    }
}

/// 能力 / 权限探测 —— **绝不弹窗**（只读 TCC 状态）。
#[command]
pub async fn computer_use_capabilities() -> Result<ComputerUseCapabilities, String> {
    Ok(imp::capabilities())
}

/// 全屏截屏（长边压到 ≤1440，JPEG）。
#[command]
pub async fn computer_use_screen_capture(
    req: ScreenCaptureRequest,
) -> Result<ScreenCaptureResult, String> {
    tokio::task::spawn_blocking(move || imp::screen_capture(&req))
        .await
        .map_err(|e| format!("截屏任务失败：{e}"))?
}

/// 当前窗口的可访问性控件树（带编号，坐标为 0..1000 网格）。
#[command]
pub async fn computer_use_ui_tree(req: UiTreeRequest) -> Result<UiTreeResult, String> {
    tokio::task::spawn_blocking(move || imp::ui_tree(&req))
        .await
        .map_err(|e| format!("控件树任务失败：{e}"))?
}

/// 指针注入（move / click / double_click / right_click / scroll）。
#[command]
pub async fn computer_use_pointer(req: PointerRequest) -> Result<(), String> {
    tokio::task::spawn_blocking(move || imp::pointer(&req))
        .await
        .map_err(|e| format!("指针注入任务失败：{e}"))?
}

/// 键盘注入（type / press）。
#[command]
pub async fn computer_use_keyboard(req: KeyboardRequest) -> Result<(), String> {
    tokio::task::spawn_blocking(move || imp::keyboard(&req))
        .await
        .map_err(|e| format!("键盘注入任务失败：{e}"))?
}

/// 采样一小块屏幕（动作后验证用）—— 返回原始 RGBA，由 sidecar 做差分。
#[command]
pub async fn computer_use_sample_region(req: SampleRequest) -> Result<SampleResult, String> {
    tokio::task::spawn_blocking(move || imp::sample_region(&req))
        .await
        .map_err(|e| format!("采样任务失败：{e}"))?
}

/// 网格 → 该点（0..1000）。
pub fn grid_to_ratio(v: f64) -> f64 {
    (v / GRID_MAX).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_ratio_clamps_out_of_range() {
        assert_eq!(grid_to_ratio(0.0), 0.0);
        assert_eq!(grid_to_ratio(1000.0), 1.0);
        assert_eq!(grid_to_ratio(500.0), 0.5);
        // 越界一律夹紧 —— 上游已校验，这里是第二道（Rust 侧不该信任入参）。
        assert_eq!(grid_to_ratio(-50.0), 0.0);
        assert_eq!(grid_to_ratio(5000.0), 1.0);
    }
}
