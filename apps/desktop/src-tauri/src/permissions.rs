//! macOS **屏幕录制（TCC）权限**探针 + 一键跳转系统设置 + 授权记录重置。
//!
//! ── 这个模块修的是什么（2026-11-03 真机事故，plan 088）──────────────────
//!   用户在用 OpenScreen 做短片制作时，macOS 反复弹授权、提示条反复出现，
//!   **反复授权也不成功、重启多次也没用**。
//!
//!   ⭐ 真机取证（`log show --predicate 'process == "tccd"'`，原文见 plan 088）：
//!   ```text
//!   Failed to match existing code requirement for subject net.clawdao and service kTCCServiceScreenCapture
//!       identifier "net.clawdao" and anchor apple generic ...
//!       and certificate leaf[subject.OU] = ZP974V22XW
//!   Service kTCCServiceScreenCapture does not allow prompting; returning denied.
//!   AUTHREQ_RESULT: authValue=0   # denied
//!   ```
//!   ① 系统里**有**一条授权记录，但它是一个 **Developer ID 签名**的构建写的；
//!   ② 用户日常跑的是 `yarn build:mac:arm64` 的 **ad-hoc 构建**
//!      （`Signature=adhoc`、`TeamIdentifier=not set`）⇒ **代码需求永远匹配不上**；
//!   ③ macOS 15+ 的 `kTCCServiceScreenCapture` **不允许应用主动弹窗**
//!      ⇒ `CGRequestScreenCaptureAccess()` 是个**空操作**，点多少次都不会弹。
//!   ⇒ 所以「把状态显示出来 + 让用户去系统设置勾选」这套**本身不够**：
//!     必须能看出**当前构建的签名能不能匹配那条记录**，并给出对应的出口。
//!
//! ── 本模块提供的四件事 ─────────────────────────────────────────────────
//!   ① `screen_recording_permission` —— **探测**（`CGPreflight…`，绝不弹窗），
//!      并附带 `signing`（从 `codesign -dv` 解析 identifier / teamId / 是否 ad-hoc）；
//!   ② `request_screen_recording` —— 老系统上仍可能弹窗；新系统上会立刻返回
//!      false（这是系统的策略，不是我们的 bug）⇒ 前端必须给出「去系统设置」的路；
//!   ③ `open_screen_recording_settings` —— 一步到位打开「隐私与安全性 → 屏幕录制」；
//!   ④ `reset_screen_recording_permission` —— `tccutil reset`，**只给 ad-hoc 用户
//!      的自救路径**：删掉那条永远匹配不上的旧记录，再用「+」添加当前 App。
//!
//! ── 非 macOS 平台 ─────────────────────────────────────────────────────
//!   没有 TCC 这回事 ⇒ 一律 `unsupported`，前端据此**隐藏**整个入口。

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tauri::command;

/// 屏幕录制权限状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScreenRecordingStatus {
    /// 已授权 —— 可以直接录制，系统不会再询问。
    Granted,
    /// 未授权 —— 录制会被系统拦下。
    NotGranted,
    /// 当前平台没有这个概念（Windows / Linux）。
    Unsupported,
}

/// 当前 **App 的代码签名**摘要。
///
/// ⭐ 它存在的唯一理由：TCC 把授权绑定在**代码需求**上，而代码需求取决于签名。
///   `team_id == None`（ad-hoc）时，系统里任何 Developer ID 版本的旧记录
///   **都不可能匹配** ⇒ 前端必须改配方，而不是让用户继续点「申请授权」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSigning {
    /// 是否有真实的签名身份（Developer ID）。
    pub signed: bool,
    /// 团队 ID（ad-hoc / 未签名时为 None）。
    pub team_id: Option<String>,
    /// 签名 identifier（通常等于 CFBundleIdentifier）。
    pub identifier: Option<String>,
}

impl AppSigning {
    fn unknown() -> Self {
        Self {
            signed: false,
            team_id: None,
            identifier: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecordingPermission {
    pub status: ScreenRecordingStatus,
    /// 人类可读的说明（前端直接展示，避免每个界面各写一套话术）。
    pub detail: String,
    /// 当前构建的签名摘要 —— 决定「能不能靠勾选修好」。
    pub signing: AppSigning,
}

// ── CoreGraphics 绑定 ──────────────────────────────────────────────────

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    /// 检查当前进程是否已有屏幕录制权限（**不弹窗**）。
    fn CGPreflightScreenCaptureAccess() -> bool;
    /// 若没有则申请屏幕录制权限（**可能弹窗**；macOS 15+ 上屏幕录制不允许
    /// 应用主动弹窗 ⇒ 实际是空操作，见 plan 088）。
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// 把「系统是否已授权」+ 签名状态映射成 DTO。单独抽出来是为了**能单测**。
fn status_of(granted: bool, signing: &AppSigning) -> ScreenRecordingPermission {
    let (status, detail) = if granted {
        (
            ScreenRecordingStatus::Granted,
            "已获得屏幕录制权限，系统不会再询问。".to_string(),
        )
    } else if signing.signed {
        (
            ScreenRecordingStatus::NotGranted,
            "尚未获得屏幕录制权限。请在「系统设置 → 隐私与安全性 → 屏幕录制」中\
             勾选 ClawDao，然后**退出并重新打开应用**。\
             macOS 15 起系统不再允许应用主动弹出该授权框 ⇒ 点「申请授权」可能没有反应。"
                .to_string(),
        )
    } else {
        (
            ScreenRecordingStatus::NotGranted,
            "当前构建是 ad-hoc 签名（没有 TeamIdentifier），与系统里已有的 Developer ID \
             授权记录无法匹配 ⇒ 在系统设置里勾选也不会生效。\
             请安装 Developer ID 签名版；或先「重置授权」，再到系统设置里用「+」\
             添加当前 ClawDao.app（每次重新构建都会失效）。"
                .to_string(),
        )
    };
    ScreenRecordingPermission {
        status,
        detail,
        signing: signing.clone(),
    }
}

/// 非 macOS 平台的占位响应。
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn unsupported() -> ScreenRecordingPermission {
    ScreenRecordingPermission {
        status: ScreenRecordingStatus::Unsupported,
        detail: "当前平台没有屏幕录制授权机制。".to_string(),
        signing: AppSigning::unknown(),
    }
}

/// 解析 `codesign -dv --verbose=4` 的输出（写在 stderr）。**纯函数**，能单测。
fn signing_of(codesign_output: &str) -> AppSigning {
    let field = |key: &str| -> Option<String> {
        codesign_output
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{}=", key)))
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty() && v != "not set")
    };
    let team_id = field("TeamIdentifier");
    AppSigning {
        signed: team_id.is_some(),
        team_id,
        identifier: field("Identifier"),
    }
}

/// 读取**当前可执行文件**的签名摘要（进程内只算一次）。
#[cfg(target_os = "macos")]
fn current_signing() -> AppSigning {
    static CACHE: OnceLock<AppSigning> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let Ok(exe) = std::env::current_exe() else {
                return AppSigning::unknown();
            };
            // ⚠️ `codesign -d` 把信息写到 **stderr**，且未签名时退出码非 0
            //   ⇒ 不看退出码，只读 stderr。
            std::process::Command::new("/usr/bin/codesign")
                .args(["-dv", "--verbose=4"])
                .arg(exe)
                .output()
                .map(|out| signing_of(&String::from_utf8_lossy(&out.stderr)))
                .unwrap_or_else(|_| AppSigning::unknown())
        })
        .clone()
}

#[cfg(not(target_os = "macos"))]
fn current_signing() -> AppSigning {
    AppSigning::unknown()
}

/// **探测**屏幕录制权限 —— **绝不弹窗**。
#[command]
pub async fn screen_recording_permission() -> Result<ScreenRecordingPermission, String> {
    let signing = current_signing();
    #[cfg(target_os = "macos")]
    {
        // ⚠️ `CGPreflightScreenCaptureAccess` 是**同步**且很快的调用
        //   （只是读 TCC 状态）⇒ 不需要 spawn_blocking。
        Ok(status_of(unsafe { CGPreflightScreenCaptureAccess() }, &signing))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = signing;
        Ok(unsupported())
    }
}

/// **申请**屏幕录制权限 —— 会弹出系统的授权对话框（老系统上）。
///
/// ⚠️ macOS 15+ 的 `kTCCServiceScreenCapture` **不允许应用主动弹窗**
///   （tccd: `does not allow prompting; returning denied`）⇒ 这个调用在新系统上
///   **必然立刻返回 false**。前端必须把它当成「试过了，请走系统设置」，
///   而不是「授权成功/失败」。
#[command]
pub async fn request_screen_recording() -> Result<ScreenRecordingPermission, String> {
    let signing = current_signing();
    #[cfg(target_os = "macos")]
    {
        // ⚠️ `CGRequestScreenCaptureAccess` **立即返回**：用户还没在弹窗上
        //   点「允许」时它返回 false。
        let _requested = unsafe { CGRequestScreenCaptureAccess() };
        Ok(status_of(unsafe { CGPreflightScreenCaptureAccess() }, &signing))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = signing;
        Ok(unsupported())
    }
}

/// 打开 macOS「系统设置 → 隐私与安全性 → 屏幕录制」面板。
#[command]
pub async fn open_screen_recording_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn()
            .map_err(|e| format!("failed to open system settings: {}", e))?;
        // 不 wait —— 系统设置会独立起来，ClawDao 不该被它阻塞。
        drop(status);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台没有屏幕录制授权面板。".to_string())
    }
}

/// **重置**当前 App 的屏幕录制授权记录（`tccutil reset ScreenCapture <bundleId>`）。
///
/// ⭐ 这是 **ad-hoc 构建**唯一的自救路径：系统里那条记录是别的签名写的，
///   勾选也匹配不上；删掉之后到系统设置里用「+」添加当前 App，会按**当前**
///   签名重新写一条（重新构建后 cdhash 变化 ⇒ 又得再来一次）。
///
/// ⚠️ 破坏性操作（会丢掉已有授权）⇒ 前端必须**二次确认**后才调用。
#[command]
pub async fn reset_screen_recording_permission(
    app: tauri::AppHandle,
) -> Result<ScreenRecordingPermission, String> {
    let signing = current_signing();
    #[cfg(target_os = "macos")]
    {
        let bundle_id = app.config().identifier.clone();
        let output = std::process::Command::new("/usr/bin/tccutil")
            .args(["reset", "ScreenCapture", &bundle_id])
            .output()
            .map_err(|e| format!("failed to run tccutil: {}", e))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("tccutil reset failed: {}", stderr.trim()));
        }
        Ok(status_of(unsafe { CGPreflightScreenCaptureAccess() }, &signing))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, signing);
        Ok(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signed_app() -> AppSigning {
        AppSigning {
            signed: true,
            team_id: Some("ZP974V22XW".to_string()),
            identifier: Some("net.clawdao".to_string()),
        }
    }

    #[test]
    fn granted_maps_to_granted() {
        let p = status_of(true, &signed_app());
        assert_eq!(p.status, ScreenRecordingStatus::Granted);
        assert!(p.detail.contains("不会再询问"));
    }

    #[test]
    fn signed_but_not_granted_tells_user_to_grant_then_restart() {
        let p = status_of(false, &signed_app());
        assert_eq!(p.status, ScreenRecordingStatus::NotGranted);
        // 文案必须说清**去哪里**授权 + **重启**，否则用户只能反复重启碰运气。
        assert!(p.detail.contains("屏幕录制"));
        assert!(p.detail.contains("系统设置"));
        assert!(p.detail.contains("退出并重新打开"));
    }

    #[test]
    fn adhoc_build_explains_signature_mismatch_instead_of_asking_to_grant() {
        // ⭐ plan 088 的核心：ad-hoc 构建下「去系统设置勾选」是**无效建议**，
        //   必须换成「签名不匹配 + 重置授权」。
        let p = status_of(false, &AppSigning::unknown());
        assert_eq!(p.status, ScreenRecordingStatus::NotGranted);
        assert!(p.detail.contains("ad-hoc"));
        assert!(p.detail.contains("重置授权"));
    }

    #[test]
    fn signing_of_parses_developer_id_output() {
        let out = "Executable=/Applications/ClawDao.app/Contents/MacOS/clawdao\n\
                   Identifier=net.clawdao\n\
                   CodeDirectory v=20500 size=23099 flags=0x10000(runtime)\n\
                   Authority=Developer ID Application: X (ZP974V22XW)\n\
                   TeamIdentifier=ZP974V22XW\n";
        let s = signing_of(out);
        assert!(s.signed);
        assert_eq!(s.team_id.as_deref(), Some("ZP974V22XW"));
        assert_eq!(s.identifier.as_deref(), Some("net.clawdao"));
    }

    #[test]
    fn signing_of_treats_adhoc_as_unsigned() {
        let out = "Identifier=clawdao-a416935609d4f10c\n\
                   CodeDirectory v=20400 size=91064 flags=0x20002(adhoc,linker-signed)\n\
                   Signature=adhoc\n\
                   TeamIdentifier=not set\n";
        let s = signing_of(out);
        assert!(!s.signed);
        assert_eq!(s.team_id, None);
        assert_eq!(s.identifier.as_deref(), Some("clawdao-a416935609d4f10c"));
    }

    #[test]
    fn signing_of_survives_empty_output() {
        let s = signing_of("");
        assert!(!s.signed);
        assert_eq!(s.team_id, None);
        assert_eq!(s.identifier, None);
    }

    #[test]
    fn unsupported_platform_is_reported_explicitly() {
        assert_eq!(unsupported().status, ScreenRecordingStatus::Unsupported);
    }
}
