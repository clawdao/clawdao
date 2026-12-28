//! Tauri updater integration.
//!
//! Wraps `tauri-plugin-updater` with custom commands so the frontend
//! sees a clean DTO shape and a deterministic event stream:
//!
//!   * `check_app_update`       — fire the manifest lookup, return
//!                                `{ available, version?, notes?, pubDate? }`.
//!                                The error message is normalized so the
//!                                UI can distinguish network failure
//!                                (retryable) from manifest format
//!                                problems (won't help to retry) from a
//!                                stale release target (the host's arch
//!                                is not in the manifest's `platforms`).
//!   * `download_app_update`    — stream progress to `app-update://progress`,
//!                                emit `app-update://downloaded` on success,
//!                                or `app-update://error` on failure.
//!   * `install_app_update`     — on macOS, spawn a fresh instance of the
//!                                staged .app via `/usr/bin/open` BEFORE
//!                                `app.exit(0)` so the user doesn't have
//!                                to click the app icon manually. Windows
//!                                and Linux rely on the staged install
//!                                taking over on next launch (the user
//!                                can relaunch via their normal entry
//!                                point — Start menu / .desktop).
//!   * `get_update_settings`    — read auto-check / auto-download /
//!                                skippedVersion flags.
//!   * `set_update_settings`    — persist those flags via `tauri-plugin-store`.
//!
//! The OS-native update dialog is disabled in `tauri.conf.json`
//! (`updater.dialog = false`) so we can drive the UX from the React side.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{command, AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_store::StoreExt;

/// ⭐ v1.0.37 / plan 161 —— 「查清单 ⇒ 三档回落」的**编排**单独成文件
///   （`updater.rs` 已接近仓库的 Rust 软阈值 800 行 ⇒ 别再往里塞）。
///
/// ⚠️ 用 `#[path]` 声明为**本模块的子模块** ⇒ `commands/mod.rs` 无需改动。
#[path = "updater_lookup.rs"]
mod lookup;

const UPDATE_SETTINGS_STORE: &str = "update-settings.bin";
const UPDATE_SETTINGS_KEY: &str = "settings";

/// ⭐⭐⭐ 「自动更新插件**在场**」的哨兵状态（v1.0.34 / plan 120）。
///
/// ## 为什么需要它
///
/// `lib.rs` **只在 release 构建**里注册 `tauri_plugin_updater`
/// （dev 模式必须跳过 —— 见 `lib.rs` 里那段注释：`install_inner` 会去
/// 重命名 `target/debug/`，而且 dev 二进制的版本号会让更新弹窗反复触发）。
///
/// 而 `tauri_plugin_updater::UpdaterExt::updater()` 的实现是：
///
/// ```text
/// src/lib.rs:115  fn updater(&self) -> Result<Updater> {
/// src/lib.rs:71     fn updater_builder(&self) -> UpdaterBuilder {
/// src/lib.rs:78       let UpdaterState { .. } = self.state::<UpdaterState>().inner();
/// ```
///
/// ⇒ **插件没注册时，`self.state::<UpdaterState>()` 直接 panic**：
/// `state() called before manage() for tauri_plugin_updater::UpdaterState`。
///
/// ⭐⭐ **真机事故（2026-11-14 09:43:43）**：审计日志 `~/.clawdao/audit/2026-11-14.jsonl`
/// 落了一条 `kind=rust_panic`（信号 E4），内容就是上面那句 panic。
/// 触发路径：`App.tsx` 挂载后 `appVersionResolved` ⇒ `runCheck()` ⇒ 无条件
/// `invoke('check_app_update')` ⇒ **debug 构建没有插件** ⇒ panic。
///
/// ⚠️ `UpdaterState` 在插件里是**私有类型**（`struct UpdaterState`，
/// 不是 `pub`）⇒ 我们**没法** `try_state::<UpdaterState>()` 去探测它。
///
/// ⇒ 解法：在**注册插件的同一处**额外 `manage` 一个我们自己的哨兵类型
/// ⇒ 命令侧用 `try_state::<UpdaterPluginMarker>()` 探测 ⇒ **不 panic**。
///
/// ⭐ 为什么用哨兵而不是 `cfg!(debug_assertions)`：
///   「构建模式」与「插件是否注册」是**两件事**——将来若在 dev 里也注册插件，
///   哨兵会自动跟着变（而 `cfg!` 判据会立刻说谎）。fix-38 的教训：
///   **判据要绑在「事实」上，不是绑在「推测」上**。
#[derive(Debug)]
pub struct UpdaterPluginMarker;

/// ⭐ 自动更新插件**是否在场**——**不 panic** 的探测。
///
/// （`Manager::try_state` 在状态未 `manage` 时返回 `None`，
/// 而 `Manager::state` 会 panic —— 这正是我们要绕开的那个雷。）
fn updater_plugin_present<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<UpdaterPluginMarker>().is_some()
}

const EVT_PROGRESS: &str = "app-update://progress";
const EVT_DOWNLOADED: &str = "app-update://downloaded";
const EVT_ERROR: &str = "app-update://error";

/// Coarse error category surfaced to the UI. The `Debug` impl is shown
/// to the user as a fallback when the structured category is "Other" —
/// the i18n key for the toast is chosen off the category.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum UpdateErrorKind {
    /// TCP/TLS/DNS failure (reqwest connect / reqwest timeout / io).
    Network,
    /// Server replied with a non-success HTTP status.
    Http,
    /// Server returned 2xx but the body didn't parse as a valid Tauri
    /// updater manifest (missing version, bad pub_date, unknown target
    /// in `platforms`).
    BadManifest,
    /// The target arch (aarch64 / x86_64) is not present in the
    /// manifest's `platforms` map — typically because the operator
    /// forgot to publish that arch's manifest.
    TargetMissing,
    /// Bundled pubkey is missing or malformed.
    BadPubkey,
    /// Manifest signature on the .sig field failed to verify.
    Signature,
    /// Anything else.
    Other,
}

/// Result of a manifest lookup.
///
/// ⭐⭐ 2026-11-03 —— 新增 `unavailable`：**「更新服务器连不上」不是错误**。
///
///   背景（真机事故）：旧更新镜像域名整域停服后，客户端每次启动都弹
///   「更新出错 —— 网络连接失败：error sending request for url (…/s3.<旧域名>/…)」，
///   而用户**什么都做不了**（换域名的动作在服务端，不在用户手上）。
///
///   ⚠️ 为什么插件的「多端点 fallback」救不了场（实测 plugin 2.10.1 源码）：
///   `Updater::check()` 确实会**按顺序遍历所有 endpoint**，但它只把
///   **传输层错误**（reqwest/IO）记进 `last_error`；**HTTP 非 2xx（404/403）
///   只打一行 log、不记错**。于是：
///     endpoint1 不可达（网络错误）⇒ last_error = e1
///     endpoint2 可达但 404（没有新版本）⇒ last_error **不变**
///   ⇒ 最终抛出的仍然是 endpoint1 的网络错误 ⇒ **「有一个端点可用」也救不回来**。
///
///   ⇒ 所以「不可达」必须在**我们自己这一层**降级：连不上 ⇒ 告诉前端
///   「暂时无法检查更新」，**不弹错误**；只有「连上了但内容不对」
///   （清单格式坏 / 签名不对 / 目标平台缺失）才是真的错误。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub available: bool,
    /// ⭐ true = **一个端点都没连上**（DNS/TCP/TLS/超时）。
    ///   这不是错误，是「更新服务暂时不可达」⇒ 前端应安静地显示
    ///   「暂时无法检查更新」，**不要**弹错误框、不要红字、不要打扰用户。
    #[serde(default)]
    pub unavailable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    /// ISO 8601 (RFC 3339) timestamp from the manifest's `pub_date`,
    /// when present. Tauri parses it as `OffsetDateTime` and we
    /// re-emit it as a string so the React side can use it as a
    /// locale-aware date.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pub_date: Option<String>,
}

/// Wrapper for the discriminated union returned to the UI on
/// `check_app_update` failure. `kind` is stable across plugin
/// versions; `message` is the original error for the detail view.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckError {
    pub kind: UpdateErrorKind,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub bytes_downloaded: u64,
    pub content_length: Option<u64>,
    pub percent: f64,
}

/// ⭐ v1.0.37 / plan 161 §2.2 —— **更新通道**。
///
/// | 通道 | 谁能拿到 |
/// |---|---|
/// | `stable`（默认） | 全部用户（只推非预发布版本） |
/// | `beta` | 主动加入测试的用户（额外能推预发布版本） |
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    /// 稳定通道（默认）。
    Stable,
    /// 测试通道。
    Beta,
}

impl Default for UpdateChannel {
    fn default() -> Self {
        UpdateChannel::Stable
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettings {
    /// Periodic background check on startup + every 12h. Default `true`.
    #[serde(default = "default_true")]
    pub auto_check: bool,
    /// When a newer version is found, start the download automatically
    /// without waiting for the user to click "Download". A red-dot
    /// badge + spinner on the account avatar surfaces the in-flight
    /// download; the user clicks the badge to open the update dialog
    /// and restart once staged. Default `false` for safety — first-time
    /// users opt in via Settings → Update.
    ///
    /// Even when ON, the user can still dismiss without restarting
    /// (the staged bundle sits in `~/Library/Application Support/.../updater/`
    /// until next launch) and skip a particular version entirely.
    #[serde(default)]
    pub auto_download: bool,
    /// A version the user explicitly chose to skip. When the manifest's
    /// version equals this string, the dialog auto-dismisses and the
    /// status is treated as "up to date" so the user isn't pestered.
    /// Default `null` (nothing skipped).
    #[serde(default)]
    pub skipped_version: Option<String>,
    /// ⭐ v1.0.37 / plan 161 —— **更新通道**（稳定 / 测试）。
    ///
    /// ⚠️ `#[serde(default)]` 是**必须**的：旧的 store 文件里**没有**这个字段
    ///   ⇒ 没有它，旧用户的整个 settings 反序列化失败 ⇒ 回落成默认值
    ///   （用户的 `autoCheck` / `skippedVersion` 全丢）。
    #[serde(default)]
    pub channel: UpdateChannel,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            auto_check: true,
            auto_download: false,
            skipped_version: None,
            channel: UpdateChannel::Stable,
        }
    }
}

fn default_true() -> bool {
    true
}

fn read_settings<R: Runtime>(app: &AppHandle<R>) -> UpdateSettings {
    match app.store(UPDATE_SETTINGS_STORE) {
        Ok(store) => store
            .get(UPDATE_SETTINGS_KEY)
            .and_then(|v| serde_json::from_value::<UpdateSettings>(v).ok())
            .unwrap_or_default(),
        Err(_) => UpdateSettings::default(),
    }
}

fn write_settings<R: Runtime>(app: &AppHandle<R>, settings: &UpdateSettings) -> Result<(), String> {
    let store = app
        .store(UPDATE_SETTINGS_STORE)
        .map_err(|e| format!("store: {}", e))?;
    let value = serde_json::to_value(settings).map_err(|e| format!("encode: {}", e))?;
    store.set(UPDATE_SETTINGS_KEY, value);
    store.save().map_err(|e| format!("save: {}", e))
}

/// Translate a tauri-plugin-updater error into our coarse category
/// so the UI can pick the right user-facing message and retry button.
fn classify_error(err: &tauri_plugin_updater::Error) -> UpdateErrorKind {
    use tauri_plugin_updater::Error as E;
    match err {
        E::Reqwest(_) | E::Network(_) | E::Io(_) => UpdateErrorKind::Network,
        E::TargetNotFound(_) | E::TargetsNotFound(_) => UpdateErrorKind::TargetMissing,
        // ReleaseNotFound covers both "S3 returned 404" and
        // "manifest pointed at a version we already have" — semantically
        // both mean "no newer release for this host", which from the
        // caller's perspective IS up-to-date. The plugin's Http variant
        // is reserved for non-404 transport-level errors (e.g. 500).
        E::ReleaseNotFound => UpdateErrorKind::Http,
        E::Serialization(_) => UpdateErrorKind::BadManifest,
        E::Minisign(_) | E::SignatureUtf8(_) | E::Base64(_) => UpdateErrorKind::Signature,
        E::Semver(_) | E::FormatDate => UpdateErrorKind::BadManifest,
        E::Http(_) | E::InvalidHeaderValue(_) | E::InvalidHeaderName(_) => UpdateErrorKind::Http,
        E::InsecureTransportProtocol => UpdateErrorKind::Other,
        E::EmptyEndpoints => UpdateErrorKind::Other,
        _ => UpdateErrorKind::Other,
    }
}

/// 一次更新检查的**归类**（纯函数 ⇒ 可单测）。
///
/// ⭐⭐ 2026-11-12 —— 这里把「三种完全不同的事」拆开，因为它们在界面上
///   必须长得不一样：
///
///   | 情况 | 插件返回 | 用户该看到 |
///   |---|---|---|
///   | 构建时没配端点（自动更新刻意关掉） | `Err(EmptyEndpoints)` | 「已是最新版本」 |
///   | 端点都连上了、清单也拿到了、但版本不新 | `Ok(None)` | 「已是最新版本」 |
///   | **所有端点都没拿到清单（404 / 非 2xx）** | `Err(ReleaseNotFound)` | **「暂时无法检查更新」** |
///   | 连不上（DNS / TLS / 超时） | `Err(Reqwest/Network/Io)` | 「暂时无法检查更新」 |
///   | 连上了但内容不对（清单坏 / 签名不对 / 平台缺失） | `Err(其它)` | 「更新出错」（红色） |
///
/// ⚠️ **旧实现把 `ReleaseNotFound` 也当成「已是最新版本」** —— 那是**错的**：
///   真机证据（tauri-plugin-updater 2.10.1 源码 `src/updater.rs`）：
///   · 「版本不新」走的是 `Ok(None)`（`let update = if should_update {…} else { None };`）
///     ⇒ **"已是最新" 的唯一来源是 `Ok(None)`**；
///   · `ReleaseNotFound` 来自 `let release = remote_release.ok_or(Error::ReleaseNotFound)?;`
///     ⇒ 它的含义是「**一个端点都没给出清单**」。
///
///   ⇒ 之前的效果是：**更新服务器整个挂掉 / 端点配错，界面上显示「已是最新版本」**，
///     用户和客服都看不出更新通道已经死了（2026-11-12 实测：
///     `s3.limschain.com/ddn-hub/...` 全 404 ⇒ 界面照样显示「已是最新」）。
///     ⇒ 现在归到 `Unavailable` ⇒ 安静显示「暂时无法检查更新」，**不弹错误框**。
#[derive(Debug, Clone, PartialEq, Eq)]
enum CheckOutcome {
    /// 自动更新**没开**（构建时没配任何端点）⇒ 与「已是最新」同义。
    UpToDate,
    /// 更新服务器不可达 / 所有端点都没找到清单 ⇒ 安静提示，不是错误。
    Unavailable,
    /// 真的坏了（清单格式错 / 签名不对 / 目标平台缺失）。
    Error(UpdateErrorKind),
}

/// 把插件错误归成三选一。
fn classify_check_error(err: &tauri_plugin_updater::Error) -> CheckOutcome {
    use tauri_plugin_updater::Error as E;
    match err {
        // 没配端点 ⇒ 自动更新是**刻意关掉**的 ⇒ 与「已是最新」同义。
        E::EmptyEndpoints => CheckOutcome::UpToDate,
        // 所有端点都没给出清单 ⇒ **不是「已是最新」**，是「更新通道没通」。
        E::ReleaseNotFound => CheckOutcome::Unavailable,
        _ => {
            let kind = classify_error(err);
            if kind == UpdateErrorKind::Network {
                // 连不上 ⇒ 用户无能为力（换域名 / 传产物是服务端的事）⇒
                // 降级成 unavailable，不弹错误框。
                CheckOutcome::Unavailable
            } else {
                CheckOutcome::Error(kind)
            }
        }
    }
}

/// 「已是最新版本」——安静、无版本号。
fn up_to_date_info() -> AppUpdateInfo {
    AppUpdateInfo {
        available: false,
        unavailable: false,
        version: None,
        notes: None,
        pub_date: None,
    }
}

/// 「暂时无法检查更新」——安静、无版本号，但 `unavailable = true`。
fn unavailable_info() -> AppUpdateInfo {
    AppUpdateInfo {
        available: false,
        unavailable: true,
        version: None,
        notes: None,
        pub_date: None,
    }
}

/// ⭐ v1.0.37 / plan 161 —— 查一次更新。
///
/// `manifest_url` = **控制面给的 per-version 清单 URL**（可空）：
///
/// - `Some(url)` ⇒ 先查它（这就是「灰度命中」的那一份清单）；
///   · 拿到清单且版本更新 ⇒ `available`；
///   · 拿到清单但版本不新 ⇒ `Ok(None)` ⇒「已是最新版本」（**不**回落）；
///   · 清单 404 / 传输失败 ⇒ **不当错误**，回落到配置端点（根清单）。
/// - `None` ⇒ 直接查配置端点（根清单 = 上次全量推广的稳定版本）。
///
/// 回落也失败 ⇒ 按既有 `classify_check_error` 归类（`Unavailable` / `Error`）。
#[command]
pub async fn check_app_update<R: Runtime>(
    app: AppHandle<R>,
    manifest_url: Option<String>,
) -> Result<AppUpdateInfo, UpdateCheckError> {
    // ⭐⭐⭐ 插件不在场（debug 构建）⇒ **绝不能**走到 `app.updater()`
    //   （它会 panic：`state() called before manage()` —— 真机 2026-11-14 09:43:43）。
    //   ⇒ 安静地按「暂时无法检查更新」返回：开发模式本来就没有自动更新，
    //   用户也无需被红字/弹窗打扰（与「网络不可达」同一档语义）。
    if !updater_plugin_present(&app) {
        return Ok(unavailable_info());
    }
    // ⭐ 编排在 `lookup` 里（三档回落）—— 详见 `updater_lookup.rs` 顶部的
    //   不变量图；那里的「怎么查」是可注入的 ⇒ 三档有单测钉住。
    lookup::orchestrate_update_check(
        lookup::manifest_query(&app, manifest_url),
        lookup::configured_query(&app),
    )
    .await
}

// ── 下载单飞 ─────────────────────────────────────────────────────────────

/// 一个应用实例同时只允许**一个** updater 下载在进行。
///
/// ⭐ 放在 Rust 侧而不是只在前端，是因为前端那道**能被竞态绕过**：
/// 连点两下时两次 `setState` 读到的都是同一个旧状态 ⇒ 两个请求都会发出去。
/// 这里是**物理事实** ⇒ 谁来调都只有一个下载。
static DOWNLOAD_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// 第二次下载请求时返回的错误文案。
///
/// ⚠️ 前端**不需要**识别这个字符串：前端的状态机规则（「在途下载不被任何
///   检查结果覆盖」）会让它**静默** —— 不弹错误、不改状态
///   （因为第一个下载还在跑，进度事件会继续来）。
///   ⇒ 这里刻意不引入「前后端共享错误码」这种需要同步维护的契约。
pub const UPDATE_ALREADY_IN_PROGRESS: &str = "更新正在下载中，请稍候";

/// RAII 守卫：作用域结束（含所有 early return / `Err` / panic）自动释放闩锁。
///
/// ⚠️ 刻意**不用**「每条返回路径手动 release」—— 那种写法漏掉一条路径
///   就把应用**永久锁死**在「下载中」（用户再也点不了下载，且毫无提示）。
struct DownloadInFlightGuard<'a> {
    flag: &'a AtomicBool,
}

impl<'a> DownloadInFlightGuard<'a> {
    /// 试着取得下载权；已有下载在途 ⇒ 返回 `None`。
    fn try_acquire(flag: &'a AtomicBool) -> Option<Self> {
        // `swap` 是原子的 compare-and-set ⇒ 并发的两个调用只有一个拿到 true。
        if flag.swap(true, Ordering::SeqCst) {
            None
        } else {
            Some(Self { flag })
        }
    }
}

impl Drop for DownloadInFlightGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

/// 下载阶段的**预期失败**：先把原因发成 `app-update://error`，再返回 `Err`。
///
/// ⭐⭐⭐ 2026-12-14 真机（v1.0.39 / plan 192 §8）—— 为什么**必须**发事件：
///
///   前端对 `download_app_update` 的 `Err` 是**刻意静默**的
///   （`App.tsx` 的 `startUpdateDownload`：它假设「真失败会有
///   `app-update://error` 事件，事件监听器会把状态切到 `error`」）。
///   而旧实现里「no update available / updater init / check failed」这几条
///   **只回 Err、不发事件** ⇒ 界面永远停在「下载中 0%」（用户截图原样：
///   弹窗卡在 0%，控制台只有一行 `[Update] download request failed`）。
///
///   ⇒ 「预期失败」全部走这里：**事件 + Err 一起出**，前端的状态机才收得到。
///   ⚠️ 只给**真失败**用；「已有一个下载在跑」那条**不许**走这里
///     （它是并发拒绝，第一个下载还在推进，弹错误会误导用户）。
fn fail_update_download<R: Runtime>(app: &AppHandle<R>, message: String) -> Result<String, String> {
    let _ = app.emit(EVT_ERROR, &message);
    Err(message)
}

#[command]
pub async fn download_app_update<R: Runtime>(
    app: AppHandle<R>,
    // ⭐ v1.0.39 / plan 192 §8 —— **必须**与控制面给的检查用**同一份**清单。
    //   `Some(url)` = 灰度命中时的那份 per-version 清单（`check_app_update`
    //   用的就是它）；`None` = 走配置里的根清单（稳定通道，与检查一致）。
    //   缺了它，灰度设备会「查得到、下不来」（下载命令自己去查根清单 ⇒ None）。
    manifest_url: Option<String>,
) -> Result<String, String> {
    // ⭐⭐⭐ 下载单飞 —— 「一个应用实例同时只允许**一个**下载在进行」。
    //
    //   现场（2026-11-13，用户实测截图）：
    //     ① 点「检查更新」⇒ 弹窗 ⇒ 开始下载（4%）；
    //     ② 点空白 ⇒ **弹窗关了，下载还在后台跑**（界面毫无提示）；
    //     ③ 再点「检查更新」⇒ **又发起一次下载**；
    //     ④ ⇒ **两个真实下载流**同时往 `app-update://progress` 发事件，
    //        而界面只有**一个**进度条 ⇒ 百分比与进度条**互相踩**（数字乱跳）。
    //
    //   ⇒ 这里把「一次只能有一个下载」变成**物理事实**：
    //     第二次调用直接返回错误，**不再**发起第二个网络请求
    //     （顺带省掉一次 `updater.check()` 的清单拉取）。
    //
    //   ⚠️ 前端也有一道（`services/appUpdateState.ts`），但**前端那道能被
    //     竞态绕过**（连点两下时两次 setState 读到同一个旧状态）⇒
    //     真正兜底的是这一道。
    let _download_guard = DownloadInFlightGuard::try_acquire(&DOWNLOAD_IN_FLIGHT)
        .ok_or_else(|| UPDATE_ALREADY_IN_PROGRESS.to_string())?;

    // ⭐⭐⭐ 插件不在场（debug 构建）⇒ **不 panic**（`app.updater()` 会 panic）。
    //   这里必须**在**取单飞闸门**之后**判定：闸门是 RAII guard ⇒ 函数返回即释放。
    if !updater_plugin_present(&app) {
        return fail_update_download(
            &app,
            "当前构建未包含自动更新组件（开发模式不支持自动更新）".to_string(),
        );
    }

    // ⭐⭐ 与检查**同源**：喂同一份清单 URL（灰度命中的那份 / 或不给 ⇒ 根清单）。
    //    ⚠️ 这里**不回落**：检查阶段可以「拿不到 per-version 清单就回落根清单」，
    //       但下载阶段用户点的就是弹窗里那个版本 ⇒ 必须从那份清单拿；
    //       拿不到就如实失败（事件会让界面显示错误 + 重试），
    //       绝不能悄悄换成根清单里的**另一个**版本。
    let updater = match lookup::build_updater(&app, manifest_url.map(|u| vec![u])) {
        Ok(updater) => updater,
        Err(e) => return fail_update_download(&app, format!("updater init: {}", e)),
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            return fail_update_download(
                &app,
                "更新清单里没有可用的版本（可能灰度已结束或被撤回）— 请重新检查更新".to_string(),
            )
        }
        Err(e) => return fail_update_download(&app, format!("check failed: {}", e)),
    };

    let version = update.version.clone();
    let app_for_progress = app.clone();
    let app_for_done = app.clone();
    let app_for_err = app.clone();

    // `tauri-plugin-updater`'s `on_chunk` callback signature is
    // `FnMut(usize, Option<u64>)` where the first arg is the **size
    // of the just-received chunk**, NOT the running total. A 228 MB
    // DMG arrives in ~3 500+ chunks (~64 KB each), so naively dividing
    // `chunk.len() / total` yields 0.028% — which rounds to 0% and
    // makes the progress bar look frozen. Accumulate here and emit the
    // running total so the UI gets monotonically increasing progress.
    let total_bytes = Arc::new(AtomicU64::new(0));
    let total_for_cb = total_bytes.clone();
    let size_hint = Arc::new(std::sync::Mutex::new(None::<u64>));
    let size_for_cb = size_hint.clone();

    update
        .download_and_install(
            move |chunk_len, content_length| {
                // `content_length` is the same value for every callback
                // in the stream (Tauri caches the response header).
                // Cache it after the first call so we always have a
                // number to divide by — even if a future Tauri change
                // passes None.
                if let Some(len) = content_length {
                    if let Ok(mut slot) = size_for_cb.lock() {
                        if slot.is_none() {
                            *slot = Some(len);
                        }
                    }
                }
                let downloaded = total_for_cb
                    .fetch_add(chunk_len as u64, Ordering::Relaxed)
                    + chunk_len as u64;
                let cached_len = size_for_cb.lock().ok().and_then(|s| *s);
                let percent = match cached_len {
                    Some(len) if len > 0 => (downloaded as f64 / len as f64) * 100.0,
                    _ => 0.0,
                };
                let payload = UpdateProgress {
                    bytes_downloaded: downloaded,
                    content_length: cached_len,
                    percent,
                };
                let _ = app_for_progress.emit(EVT_PROGRESS, payload);
            },
            || {
                // Download phase finished; the plugin will now run its
                // installer step (verify signature + extract/launch).
                // Notify the UI so it can switch to the
                // "downloaded, ready to restart" state.
                let _ = app_for_done.emit(EVT_DOWNLOADED, &version);
            },
        )
        .await
        .map_err(|e| {
            // Common dev-mode failure: the staged bundle's signature
            // can't be verified because either the manifest's
            // `signature` field is empty or the running dev binary
            // was never signed. Surface a clearer hint so the user
            // knows to test in a packaged build.
            let raw = e.to_string();
            let hint = if cfg!(debug_assertions)
                && (raw.contains("signature")
                    || raw.contains("minisign")
                    || raw.contains("decode")
                    || raw.contains("base64"))
            {
                format!(
                    "{}（提示：dev 模式下 Tauri 不签名运行中的二进制，所以签名验证会失败。请用 `yarn tauri build` 打包后再测更新流程。）",
                    raw
                )
            } else {
                raw
            };
            let msg = format!("download/install failed: {}", hint);
            let _ = app_for_err.emit(EVT_ERROR, &msg);
            msg
        })?;

    Ok(version)
}

#[command]
pub async fn install_app_update<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    // ⭐⭐⭐ 插件不在场（debug 构建）⇒ 没有可安装的包 ⇒ 直接返回，
    //   **不要**走到下面的 `/usr/bin/open -n`（那会把用户**正在跑的 dev 版**
    //   再开一个实例 —— dev 模式最经典的双开鬼故事）。
    if !updater_plugin_present(&app) {
        return Err("当前构建未包含自动更新组件（开发模式不支持自动更新）".to_string());
    }
    // `download_app_update` already ran `download_and_install` which
    // called `Update::install`. On macOS the plugin does an *in-place*
    // rename — by the time we reach here, `extract_path` (the .app
    // bundle containing this running binary, e.g. `/Applications/ClawDao.app`)
    // already contains the new version's binary and resources. We just
    // need to spawn a fresh launch via `/usr/bin/open -n` so the user
    // doesn't have to click the Dock icon, then exit the current process.
    //
    // (Earlier versions of this code looked for a staged bundle under
    // `~/Library/Application Support/<bundle>/updater/<version>/`, but
    // tauri-plugin-updater 2.x's macOS `install_inner` doesn't stage there
    // — it renames the running bundle in place. The lookup always
    // returned None, so `open -n` was never called and users had to
    // relaunch by themselves.)
    #[cfg(target_os = "macos")]
    {
        // `current_exe()` is e.g. `/Applications/ClawDao.app/Contents/MacOS/clawdao`.
        // Walk up to the .app bundle and pass that to `open -n`.
        if let Ok(exe) = std::env::current_exe() {
            let app_path = exe
                .ancestors()
                .nth(3) // skip MacOS/clawdao → Contents → .app
                .map(|p| p.to_path_buf());
            if let Some(app_path) = app_path {
                if app_path.extension().and_then(|s| s.to_str()) == Some("app") {
                    let _ = std::process::Command::new("/usr/bin/open")
                        .arg("-n")
                        .arg(&app_path)
                        .arg("--args")
                        .arg("--launched-after-update")
                        .spawn();
                }
            }
        }
    }

    app.exit(0);
    Ok(())
}

#[command]
pub fn get_update_settings<R: Runtime>(app: AppHandle<R>) -> UpdateSettings {
    read_settings(&app)
}

#[command]
pub fn set_update_settings<R: Runtime>(
    app: AppHandle<R>,
    settings: UpdateSettings,
) -> Result<(), String> {
    write_settings(&app, &settings)
}

#[cfg(test)]
#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
