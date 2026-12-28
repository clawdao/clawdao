//! updater_lookup.rs —— 「查清单 ⇒ 下一步」的**编排**（v1.0.37 / plan 161）。
//!
//! ## 为什么单独一个文件
//!
//! `updater.rs` 已经很长（逼近仓库的 Rust 软阈值 800 行）⇒ 新增的
//! 「清单查询 + 三档回落」放这里，`updater.rs` 只留命令与既有行为。
//!
//! ## 这个文件钉住的不变量（plan 161 §5.1）
//!
//! ```text
//! 有控制面给的清单 URL？
//!   ├─ 是 → 先查它
//!   │        ├─ 拿到清单且版本更新 → 「有更新」（= 灰度命中）
//! │        ├─ 拿到清单但版本不新 → 「已是最新版本」（**不**回落）
//! │        └─ 404 / 传输失败     → **回落**到配置端点（根清单）
//!   └─ 否 → 直接查配置端点（根清单）
//!
//! 回落也失败 → 按 `classify_check_error` 归类（Unavailable / Error）
//! ```
//!
//! ⚠️ 「拿到旧版本」与「拿不到清单」必须**分开**：前者**不**回落（这台设备
//!   本来就最新），后者**要**回落（清单可能还没上传 ⇒ 稳定通道仍可用）。
//!   这两档写混 ⇒ 灰度用户要么拿不到版本、要么老用户被强推。
//!
//! ⭐ **为什么把「怎么查」做成可注入的**（`ManifestQuery`）：
//!   真插件路径要「真 app + 真网络」⇒ 单测跑不了 ⇒ 这条不变量就永远没有
//!   守卫（fix-38 的教训：量具必须证明它声称的那件事）。
//!   ⇒ 这里注入查询函数，单测用假实现把三档逐条钉住；
//!     真实现（`check_with_endpoints`）走的仍是**原样**的插件链路
//!     （下载 / 验签 / 安装一概没碰）。

use std::fmt;
use std::future::Future;
use std::pin::Pin;

use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::UpdaterExt;

use super::{
    classify_check_error, up_to_date_info, unavailable_info, AppUpdateInfo, CheckOutcome,
    UpdateCheckError,
};

/// 一次「查清单」的失败。
///
/// ⭐ 之所以区分「初始化失败」与「查询失败」：**错误文案不同**
///   （既有行为：初始化失败是 `updater init: …`）⇒ 归类判据共用
///   `classify_check_error`，但**文案**不能被合并掉。
#[derive(Debug)]
pub(super) enum UpdateLookupError {
    /// **构造** updater 失败（没配端点 / 端点 URL 非法 / 架构不支持）。
    Init(tauri_plugin_updater::Error),
    /// **查询**清单失败（404 / 传输失败 / 清单格式坏 / 签名不对）。
    Check(tauri_plugin_updater::Error),
}

impl fmt::Display for UpdateLookupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UpdateLookupError::Init(e) => write!(f, "updater init: {}", e),
            UpdateLookupError::Check(e) => write!(f, "{}", e),
        }
    }
}

/// 一次「查一批端点」的**可注入**查询。
///
/// - `Ok(Some(info))` —— 拿到清单且**版本更新**；
/// - `Ok(None)`      —— 拿到清单但**版本不新**（= 已是最新版本）；
/// - `Err(e)`        —— 没拿到清单（404 / 传输失败 / 清单坏）。
///
/// ⚠️ `+ Send` 是**必须**的：Tauri 命令返回的 future 必须是 `Send`
///   （`tauri::ipc::command` 的 `F: Future + Send`）⇒ 少了它整个命令编译不过。
pub(super) type ManifestQuery = Box<
    dyn FnOnce() -> Pin<Box<dyn Future<Output = Result<Option<AppUpdateInfo>, UpdateLookupError>> + Send>>
        + Send,
>;

/// 查一批端点。
///
/// - `endpoints = None` ⇒ 用**配置里的端点**（= 根清单 = 稳定通道）；
/// - `endpoints = Some(urls)` ⇒ **只**查这些端点（= 控制面给的 per-version 清单）。
///
/// ⚠️ 插件的下载 / 验签 / 安装链路**一概没碰** —— 这里只做「查清单」。
async fn check_with_endpoints<R: Runtime>(
    app: &AppHandle<R>,
    endpoints: Option<Vec<String>>,
) -> Result<Option<AppUpdateInfo>, UpdateLookupError> {
    let updater = build_updater(app, endpoints)?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(update_info_from(update))),
        Ok(None) => Ok(None),
        Err(e) => Err(UpdateLookupError::Check(e)),
    }
}

/// 构造 updater —— **查清单**与**下载**共用的**唯一**入口。
///
/// - `endpoints = None` ⇒ 用配置端点（根清单 = 上次全量推广的稳定版本）；
/// - `endpoints = Some(raws)` ⇒ **只**用给出的端点（= 控制面给的 per-version 清单）。
///
/// ⭐⭐⭐ 2026-12-14 —— 为什么必须是**共用**入口（v1.0.39 / plan 192 §8）：
///
///   灰度链路的不变量是「**查到哪份清单，就从哪份清单下载**」。原来只有
///   `check_app_update` 会喂 per-version 端点，`download_app_update` 走的是
///   `app.updater()`（= 配置里的**根清单**）⇒ 运行 1.0.38 的灰度设备：
///
///     ① 控制面给 `1.0.39/latest-darwin-aarch64.json` ⇒ 查到 1.0.39 ✅（弹窗）
///     ② 点「立即更新」⇒ 下载命令**又自己查了一遍根清单**（还是 1.0.38）
///        ⇒ `Ok(None)` ⇒ 报 `no update available` ⇒ **永远下载不下来**
///        （真机截图：弹窗停在「下载中 0%」）。
///
///   ⇒ 端点解析只留这一份实现，两个命令都走它；谁再单独构造 updater，
///     `updatePolicyFlow.test.ts` 的接线守卫会红。
pub(super) fn build_updater<R: Runtime>(
    app: &AppHandle<R>,
    endpoints: Option<Vec<String>>,
) -> Result<tauri_plugin_updater::Updater, UpdateLookupError> {
    let mut builder = app.updater_builder();
    if let Some(raw_endpoints) = endpoints {
        let urls = parse_endpoints(&raw_endpoints)?;
        // 全是空串 ⇒ 当作「没给清单 URL」⇒ 用配置端点。
        // ⚠️ 不要喂空 endpoints：那等于「没有任何清单可查」。
        if !urls.is_empty() {
            builder = builder
                .endpoints(urls)
                .map_err(UpdateLookupError::Init)?;
        }
    }
    builder.build().map_err(UpdateLookupError::Init)
}

/// 把控制面给的原始字符串解析成插件要的 `Url` 列表（**纯函数** ⇒ 可单测）。
///
/// - 每项 `trim()`（控制面/前端可能带空白）；
/// - 空串 / 全空白 **跳过**（前端在「没有清单 URL」时会传空串）；
/// - **全部**为空 ⇒ 返回空 `Vec` ⇒ 调用方据此用**配置端点**（根清单），
///   而不是把空列表喂给 `builder.endpoints()`（那等于没有任何清单可查）；
/// - 非法 URL ⇒ `UpdateLookupError::Init`（与控制面给的坏 URL 一样是「初始化失败」，
///   不是「通道不通」）。
pub(super) fn parse_endpoints(
    raw_endpoints: &[String],
) -> Result<Vec<reqwest::Url>, UpdateLookupError> {
    let mut urls = Vec::with_capacity(raw_endpoints.len());
    for raw in raw_endpoints {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        // ⭐ `reqwest::Url` 就是 `url::Url`（同一个 crate 版本）⇒
        //   不用给本 crate 加 `url` 依赖，也能喂给插件的 `endpoints()`。
        urls.push(
            reqwest::Url::parse(trimmed)
                .map_err(|e| UpdateLookupError::Init(e.into()))?,
        );
    }
    Ok(urls)
}

/// 插件的 `Update` ⇒ 我们的 DTO（**唯一**的转换处）。
fn update_info_from(update: tauri_plugin_updater::Update) -> AppUpdateInfo {
    // The plugin parses `pub_date` into OffsetDateTime; re-emit it as
    // RFC 3339 so the frontend can format it with the host's locale
    // without a second date-parsing round trip.
    let pub_date = update.date.map(|d| {
        d.format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_else(|_| d.to_string())
    });
    AppUpdateInfo {
        available: true,
        unavailable: false,
        version: Some(update.version),
        notes: update.body,
        pub_date,
    }
}

/// 「查控制面给的那份清单」的查询（`None` = 没有 URL ⇒ 不查这一路）。
pub(super) fn manifest_query<R: Runtime>(
    app: &AppHandle<R>,
    manifest_url: Option<String>,
) -> Option<ManifestQuery> {
    let url = manifest_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())?
        .to_string();
    let app = app.clone();
    Some(Box::new(move || {
        Box::pin(async move { check_with_endpoints(&app, Some(vec![url])).await })
    }))
}

/// 「查配置端点（根清单）」的查询。
pub(super) fn configured_query<R: Runtime>(app: &AppHandle<R>) -> ManifestQuery {
    let app = app.clone();
    Box::new(move || {
        Box::pin(async move { check_with_endpoints(&app, None).await })
    })
}

/// 更新检查的**编排**（plan 161 §5.1 的三档回落）。
pub(super) async fn orchestrate_update_check(
    manifest_query: Option<ManifestQuery>,
    configured_query: ManifestQuery,
) -> Result<AppUpdateInfo, UpdateCheckError> {
    if let Some(query) = manifest_query {
        match query().await {
            // 拿到清单且版本更新 ⇒ 「有更新」（= 灰度命中）。
            Ok(Some(info)) => return Ok(info),
            // 拿到清单但版本不新 ⇒ 「已是最新版本」（**不**回落）。
            Ok(None) => return Ok(up_to_date_info()),
            // 清单 404 / 传输失败 ⇒ **不当错误**，回落到根清单。
            Err(e) => {
                log::warn!(
                    "[updater] 控制面给的清单查不到，回落到根清单：{}",
                    e
                );
            }
        }
    }
    match configured_query().await {
        Ok(Some(info)) => Ok(info),
        Ok(None) => Ok(up_to_date_info()),
        Err(err) => match classify_check_error(err.inner()) {
            CheckOutcome::UpToDate => Ok(up_to_date_info()),
            CheckOutcome::Unavailable => Ok(unavailable_info()),
            CheckOutcome::Error(kind) => Err(UpdateCheckError {
                kind,
                message: err.to_string(),
            }),
        },
    }
}

impl UpdateLookupError {
    /// 里面的插件错误（归类判据 `classify_check_error` 要的是它）。
    pub(super) fn inner(&self) -> &tauri_plugin_updater::Error {
        match self {
            UpdateLookupError::Init(e) => e,
            UpdateLookupError::Check(e) => e,
        }
    }
}
