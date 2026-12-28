//! updater_tests.rs —— `updater.rs` 的**单测**（v1.0.37 / plan 161）。
//!
//! ## 为什么单独一个文件
//!
//! `updater.rs` 在加入「清单查询 + 三档回落」后逼近仓库的 Rust 软阈值
//! （800 行）⇒ 单测整体挪到这里，`updater.rs` 只留命令与实现。
//!
//! ⚠️ 用 `#[path]` + `use super::*` ⇒ 仍然能访问父模块的**私有**项
//!   （`classify_check_error` / `up_to_date_info` / …），
//!   不需要为了测试而把实现改成 `pub`。
//!
//! ⭐ 单测名允许中文（本仓既有惯例），但**不要**用 emoji ——
//!   某些工具链对非 ASCII 标识符有兼容性问题。

use super::*;

/// 造一个「清单格式坏」的错误（serde_json 解析失败）。
fn serde_error() -> serde_json::Error {
    serde_json::from_str::<i32>("not-json").unwrap_err()
}

#[test]
fn 没配端点_等于自动更新关着_不是坏了() {
    assert_eq!(
        classify_check_error(&tauri_plugin_updater::Error::EmptyEndpoints),
        CheckOutcome::UpToDate
    );
}

/// ⭐⭐ 本次修复的核心（2026-11-12）。
///
/// **所有端点都没给出清单**（404 / 非 2xx）⇒ 更新通道整个死了
/// ⇒ **绝不能**显示成「已是最新版本」。
///
/// 旧实现把 `ReleaseNotFound` 归进「soft no update」⇒
/// 真机效果：端点全 404 时界面照样显示「已是最新版本」，
/// 用户和客服都看不出更新通道已经死了。
#[test]
fn 所有端点404_是通道不通_不是已是最新() {
    assert_eq!(
        classify_check_error(&tauri_plugin_updater::Error::ReleaseNotFound),
        CheckOutcome::Unavailable
    );
}

#[test]
fn 连不上也是通道不通() {
    assert_eq!(
        classify_check_error(&tauri_plugin_updater::Error::Network(
            "connection refused".into()
        )),
        CheckOutcome::Unavailable
    );
}

#[test]
fn 连上了但清单坏_是真错误() {
    assert_eq!(
        classify_check_error(&tauri_plugin_updater::Error::Serialization(serde_error())),
        CheckOutcome::Error(UpdateErrorKind::BadManifest)
    );
}

#[test]
fn 清单里没有本机平台_是真错误() {
    assert_eq!(
        classify_check_error(&tauri_plugin_updater::Error::TargetNotFound(
            "darwin-aarch64".into()
        )),
        CheckOutcome::Error(UpdateErrorKind::TargetMissing)
    );
}

/// 前端靠 `unavailable` 字段把「静默不可达」与「已是最新」分开
/// ⇒ 两个构造函数必须给出**不同**的 `unavailable`。
#[test]
fn 已是最新与通道不通在前端必须可区分() {
    assert!(!up_to_date_info().unavailable);
    assert!(unavailable_info().unavailable);
    assert!(!up_to_date_info().available);
    assert!(!unavailable_info().available);
}

/// ⭐⭐⭐ 下载单飞 —— 「一次只能有一个下载」是**物理事实**。
///
/// 破坏点：把 `try_acquire` 改成「总是拿到权」⇒ 本条会红。
#[test]
fn 下载单飞_同一时刻只能有一个持有者() {
    // ⚠️ 用**自己的** flag，不碰全局 `DOWNLOAD_IN_FLIGHT`
    //    ⇒ 不会与其它测试互相干扰（Rust 测试是并行的）。
    let flag = AtomicBool::new(false);

    let first = DownloadInFlightGuard::try_acquire(&flag)
        .expect("第一次必须拿到下载权");

    assert!(
        DownloadInFlightGuard::try_acquire(&flag).is_none(),
        "已有下载在途时，第二次调用**不得**再拿到下载权（否则就是两个下载流）"
    );

    drop(first);

    assert!(
        DownloadInFlightGuard::try_acquire(&flag).is_some(),
        "持有者释放后必须能再次取得下载权（否则应用会被永久锁死在「下载中」）"
    );
}

/// ⭐ RAII 的意义就在这里：**任何**退出路径（early return / `Err` /
///   panic）都必须把闩锁还回去。
#[test]
fn 下载闩锁在守卫被丢弃时自动释放() {
    let flag = AtomicBool::new(false);
    {
        let _guard = DownloadInFlightGuard::try_acquire(&flag).unwrap();
        assert!(flag.load(Ordering::SeqCst));
    }
    assert!(!flag.load(Ordering::SeqCst), "守卫析构后闩锁必须已释放");
}

// ── plan 192 §8 · 清单端点：查与下载共用的唯一解析 ──────────────────
//
// 为什么钉它：灰度链路的下载腿曾经**没有**接上（2026-12-14 真机：
// 弹窗「下载中 0%」+ `no update available`）⇒ 端点解析必须只有一份实现，
// 且「没给 URL」要能稳地落到配置端点（根清单），不能喂空 endpoints。

/// 去空白 + 跳过空串：控制面/前端给的字符串不能原样喂给插件。
#[test]
fn 清单端点解析_去空白并跳过空串() {
    let urls = lookup::parse_endpoints(&[
        "  https://s3.limschain.com/clawdao/1.0.39/latest-darwin-aarch64.json  ".to_string(),
        String::new(),
        "   ".to_string(),
    ])
    .expect("合法 URL + 空串 ⇒ 不该失败");
    assert_eq!(urls.len(), 1, "空串必须被跳过");
    assert!(
        urls[0]
            .as_str()
            .starts_with("https://s3.limschain.com/clawdao/1.0.39/"),
        "前导/尾随空白必须被 trim 掉，实际：{}",
        urls[0]
    );
}

/// 全是空 ⇒ 空列表（调用方据此改用**配置端点**）。
#[test]
fn 清单端点解析_全空等于没给() {
    let urls = lookup::parse_endpoints(&[String::new(), "  ".to_string()]).expect("空串不是错误");
    assert!(
        urls.is_empty(),
        "全空 ⇒ 空列表 ⇒ 调用方必须回落配置端点（喂空 endpoints = 没有任何清单可查）"
    );
}

/// 非法地址 ⇒ **初始化失败**（不是「通道不通」）。
#[test]
fn 清单端点解析_非法地址是初始化失败() {
    let err = lookup::parse_endpoints(&["not a url".to_string()])
        .expect_err("非法 URL 必须报错");
    assert!(
        matches!(err, lookup::UpdateLookupError::Init(_)),
        "非法 URL 属于「初始化失败」，必须能与其他错误区分"
    );
}

// ── plan 161 · 三档回落（发布门 + 灰度）────────────────────────────
//
// ⭐ 为什么用「可注入的假查询」而不是真插件：
//   真路径要「真 app + 真网络」⇒ 单测跑不了 ⇒ 这条不变量就没有守卫。
//   ⇒ 这里注入假查询，把三档逐条钉住（真实现的编排在 `updater_lookup.rs`）。

/// 造一个「查到指定结果」的假查询。
fn fake_query(
    result: Result<Option<AppUpdateInfo>, tauri_plugin_updater::Error>,
    called: Option<Arc<AtomicBool>>,
) -> lookup::ManifestQuery {
    Box::new(move || {
        if let Some(flag) = &called {
            flag.store(true, Ordering::SeqCst);
        }
        Box::pin(async move {
            match result {
                Ok(info) => Ok(info),
                Err(e) => Err(lookup::UpdateLookupError::Check(e)),
            }
        })
    })
}

fn available_info(version: &str) -> AppUpdateInfo {
    AppUpdateInfo {
        available: true,
        unavailable: false,
        version: Some(version.to_string()),
        notes: None,
        pub_date: None,
    }
}

/// 三档之一：**拿到新版本** ⇒ 直接给「有更新」，**不**回落根清单。
#[tokio::test]
async fn 拿到新版本_直接给更新_不回落到根清单() {
    let configured_called = Arc::new(AtomicBool::new(false));
    let result = lookup::orchestrate_update_check(
        Some(fake_query(Ok(Some(available_info("1.0.38"))), None)),
        fake_query(Ok(None), Some(configured_called.clone())),
    )
    .await
    .expect("拿到新版本 ⇒ 不该是错误");

    assert!(result.available, "必须告诉前端「有更新」");
    assert_eq!(result.version.as_deref(), Some("1.0.38"));
    assert!(
        !configured_called.load(Ordering::SeqCst),
        "拿到新版本时**不得**再去查根清单（否则等于把灰度决策权丢掉）"
    );
}

/// 三档之二：**拿到清单但版本不新** ⇒ 「已是最新版本」，**不**回落。
///
/// ⚠️ 这一档最容易被写错：回落会让「这台设备本来就最新」变成
///   「去根清单再问一次」⇒ 白跑一趟，且语义上把「未命中灰度」
///   和「根清单也没有新版本」混成同一件事。
#[tokio::test]
async fn 拿到旧版本_就是最新_不回落到根清单() {
    let configured_called = Arc::new(AtomicBool::new(false));
    let result = lookup::orchestrate_update_check(
        Some(fake_query(Ok(None), None)),
        fake_query(Ok(None), Some(configured_called.clone())),
    )
    .await
    .expect("版本不新 ⇒ 不该是错误");

    assert!(!result.available, "版本不新 ⇒ 不是「有更新」");
    assert!(!result.unavailable, "版本不新 ⇒ 不是「通道不通」");
    assert!(
        !configured_called.load(Ordering::SeqCst),
        "拿到清单但版本不新时**不得**回落（这一档的语义就是「已是最新」）"
    );
}

/// 三档之三：**清单 404 / 传输失败** ⇒ **回落**到根清单。
///
/// ⚠️ 回落**不是**错误：控制面给的 per-version 清单可能还没上传
///   （CI 漏传）⇒ 稳定通道（根清单）必须仍然可用。
#[tokio::test]
async fn 清单404_回落到根清单_不是错误() {
    let configured_called = Arc::new(AtomicBool::new(false));
    let result = lookup::orchestrate_update_check(
        Some(fake_query(
            Err(tauri_plugin_updater::Error::ReleaseNotFound),
            None,
        )),
        fake_query(
            Ok(Some(available_info("1.0.37"))),
            Some(configured_called.clone()),
        ),
    )
    .await
    .expect("404 回落**不是**错误");

    assert!(
        configured_called.load(Ordering::SeqCst),
        "清单 404 时**必须**回落查根清单（否则控制面一挂就没人能更新了）"
    );
    assert_eq!(result.version.as_deref(), Some("1.0.37"));
}

/// 回落**也**失败 ⇒ 按既有 `classify_check_error` 归类为「通道不通」。
#[tokio::test]
async fn 回落也失败_归类为通道不通_不是错误() {
    let result = lookup::orchestrate_update_check(
        Some(fake_query(
            Err(tauri_plugin_updater::Error::ReleaseNotFound),
            None,
        )),
        fake_query(Err(tauri_plugin_updater::Error::ReleaseNotFound), None),
    )
    .await
    .expect("通道不通**不是**错误（前端要安静显示「暂时无法检查更新」）");

    assert!(!result.available);
    assert!(result.unavailable, "所有端点都没清单 ⇒ 必须标记 unavailable");
}

/// ⚠️ 旧的 settings 文件**没有** `channel` 字段 ⇒ 必须能读（默认稳定通道）。
///
/// ⭐ 没有 `#[serde(default)]` 时这里会**整个反序列化失败** ⇒
///   用户的 `autoCheck` / `skippedVersion` 全丢 ⇒ 返工。
#[test]
fn 旧设置文件没有通道字段_默认稳定通道() {
    let legacy = serde_json::json!({
        "autoCheck": true,
        "autoDownload": false,
        "skippedVersion": null,
    });
    let settings: UpdateSettings =
        serde_json::from_value(legacy).expect("旧 settings 文件必须能反序列化");
    assert_eq!(settings.channel, UpdateChannel::Stable);
    assert!(settings.auto_check, "旧文件的其它字段不能丢");
}
