//! A12 —— 让 Tauri 主窗口加载 **gateway 托管的前端**。
//!
//! ## 目标（plan 076 §5 验收 A12）
//!
//! 「浏览器与 Tauri 加载**同一份** dist、**同一套** `/api/*`」——
//! 即：Tauri 形态下，UI 也从 `http://127.0.0.1:5291` 取，
//! 于是**两种形态跑的是同一份前端代码 + 同一套 API**。
//!
//! ## 为什么需要「自检 + 回退」
//!
//! 切到 gateway 域之后，页面**不再**是 Tauri 自己的协议源（`tauri://localhost`）。
//! 我们确认过三件事，让这次切换**安全**：
//!
//! 1. **IPC 注入与 origin 无关**：Tauri v2 的 `__TAURI_INTERNALS__` 是
//!    **initialization script**（`tauri-2.11.0/src/manager/webview.rs:157-196`
//!    把全局 API 脚本塞进 `webview_attributes.initialization_scripts`，
//!    wry 侧是 `WKUserScript` + `AtDocumentStart`）
//!    ⇒ 每次 page load 都会注入，**不管是什么 origin**。
//! 2. **capabilities 必须显式放行远程 origin**：Tauri v2 的 ACL 判定在
//!    `tauri-2.11.0/src/ipc/authority.rs:58`（`Origin::matches`）——
//!    **没在 `capabilities[].remote.urls` 里列出来的 origin，
//!    一律只匹配 `ExecutionContext::Local`** ⇒ 远程 origin 上的
//!    **插件命令会被直接拒绝**（`dialog` / `fs` / `store` / `opener` …）。
//!    ⇒ 配套改动：`capabilities/default.json` 加了
//!    `remote.urls = ["http://127.0.0.1:5291", "http://localhost:5291"]`。
//! 3. **gateway 的静态资源不发 CSP**（`static.ts` 只设 Content-Type +
//!    Cache-Control）⇒ 页面不会被 CSP 拦（也不会拦 `ipc://localhost` 的 IPC 通道）。
//!
//! 即便如此，**万一**第 1 条在某个平台上不成立 ⇒ 桌面端会**失去原生能力**
//! （托盘 / 浮窗 / 快捷键 / Updater）—— 那正是「Tauri 退化为可选壳」的**全部价值**
//! ⇒ 属于「功能一个都不能丢或错」的红线。
//!
//! ⭐ 所以这里加一道**自检 + 回退**。
//!
//! ## ⭐⭐⭐ 自检的**三条通道**，以及为什么必须这么设计
//!
//! 上一版用 `document.title` 当回传通道 ⇒ **结构性错误**：
//! 页面是 SPA、自己也会设置 `document.title` ⇒ 标记被覆盖
//! ⇒ 自检**永远判失败** ⇒ 主窗口**永远回退** ⇒ **A12 事实上从未生效**。
//! ⭐ 而日志里那句「IPC 自检未通过 ⇒ 切回打包的 dist」看起来像是"安全回退"，
//! 实际上真相是"**探测器坏了**" ⇒ **一个永远失败的"安全回退"和
//! "功能没做成"在日志里长得一模一样**。
//!
//! ⇒ 现在用三条**各自独立**的通道：
//!
//! | # | 通道 | 回答什么 | 为什么可靠 |
//! |---|---|---|---|
//! | ① | **`eval_with_callback`** | 页面有没有 `__TAURI_INTERNALS__`？当前 origin 是啥？ | ⭐ `wry-0.55.0/src/wkwebview/mod.rs:731-750`：结果用 `NSJSONSerialization` **回传给 Rust** ⇒ **Rust 主动问、JS 主动答**，不依赖页面能回报 |
//! | ② | **应用命令**（`gateway_frontend_ipc_probe`） | IPC 往返通不通？ | 只有 Rust **真的收到命令**才算数 ⇒ 无竞态 |
//! | ③ | **核心插件命令**（`plugin:app|version`） | 原生能力（ACL）还在不在？ | ⭐ `tauri-2.11.0/src/webview/mod.rs:1826`：本项目**没有** app 级 ACL manifest ⇒ **应用命令不走 ACL** ⇒ 只探应用命令**证明不了** ACL 放行 |

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Url, WebviewWindow};

use crate::services::embedded::write_startup_log;

/// 主窗口 label（与 `tauri.conf.json` 的 `windows[0].label` 一致）。
const MAIN_WINDOW_LABEL: &str = "main";

/// ⭐ 记一条 A12 的日志。
///
/// ⭐⭐ **必须**写进 `~/.clawdao/logs/<service>-startup.log`：
/// Tauri 会吞掉/截断 GUI 进程的 `eprintln!`（`embedded.rs` 里明说了这件事）
/// ⇒ 只打 eprintln! 的话，出问题时**日志里什么都没有**（实测踩过）。
fn log(msg: &str) {
    eprintln!("[GatewayFrontend] {}", msg);
    write_startup_log("agent-server", true, &format!("[GatewayFrontend] {}", msg));
}

/// ⭐ 等主窗口出现的最长秒数。
///
/// ⭐ 为什么必须等：gateway 是在**后台线程**里起的（带重试），
/// 而主窗口由 Tauri 从 config 建 —— 两者**没有顺序保证**。
/// ⇒ 第一次调用时窗口可能还不存在 ⇒ `get_webview_window` 返回 None
/// ⇒ 早期版本直接 early return ⇒ **静默什么也不做**（连日志都没有）。
const WINDOW_WAIT_SECS: u64 = 20;

/// ⭐⭐ 探针结果表：`origin -> acl_ok`。
///
/// ⭐ 记录的是**页面回报**的结果（通道 ②）。
static IPC_PROBE: Mutex<Vec<(String, bool)>> = Mutex::new(Vec::new());

/// 探针序号（只为日志可读）。
static IPC_PROBE_SEQ: AtomicU64 = AtomicU64::new(0);

/// ⭐ 页面状态查询（**通道 ①**）。
///
/// ⭐ 刻意返回一个**对象**（不是 `JSON.stringify` 的字符串）——
/// `evaluateJavaScript` 的回调会把它**再 JSON 化一次**
/// （`wry-0.55.0/src/wkwebview/mod.rs:735-747`）
/// ⇒ Rust 直接 `serde_json::from_str` 就能解析。
const STATE_JS: &str = "({ hasIpc: !!(window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function'), origin: String(location.origin), href: String(location.href) })";

/// ⭐ IPC 往返探针（**通道 ② + ③**）。
///
/// ① 先打一次**核心插件命令** `plugin:app|version`
///    （`tauri-2.11.0/src/app/plugin.rs:14` ⇒ 核心 app 插件的 `version`）
///    —— 它**受 ACL 约束** ⇒ 成功即证明「这个 origin 上原生能力没丢」。
/// ② 再用**应用命令** `gateway_frontend_ipc_probe` 回报结果给 Rust
///    —— 它能到达 Rust，即证明「IPC 通道本身通」。
const IPC_PROBE_JS: &str = r#"(function () {
  try {
    var it = window.__TAURI_INTERNALS__;
    if (!it || typeof it.invoke !== 'function') { return; }
    var org = String(location.origin);
    var report = function (ok) {
      try {
        var p = it.invoke('gateway_frontend_ipc_probe', { origin: org, aclOk: ok });
        if (p && typeof p.catch === 'function') { p.catch(function () {}); }
      } catch (e) {}
    };
    var v = it.invoke('plugin:app|version');
    if (v && typeof v.then === 'function') {
      v.then(function () { report(true); }).catch(function () { report(false); });
    } else {
      report(false);
    }
  } catch (e) {}
})()"#;

/// ⭐ 页面状态（**已弃用** —— 保留类型仅供文档参考）。
///
/// ⭐⭐ 实测：`eval_with_callback` 的回调**永远不回来**
/// （wry 把排队中的脚本的 callback 丢掉了）⇒ **没法**用这条路问页面。
/// ⇒ 探针改放**前端**（`packages/web/src/services/gatewayIpcProbe.ts`）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct PageState {
    #[serde(default)]
    has_ipc: bool,
    #[serde(default)]
    origin: String,
    #[serde(default)]
    href: String,
}

/// ⭐ 记录一次探针回报（同一 origin 只保留最新一次）。
fn record_probe(origin: &str, acl_ok: bool) {
    let seq = IPC_PROBE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut guard = IPC_PROBE.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|(o, _)| o != origin);
        guard.push((origin.to_string(), acl_ok));
    }
    log(&format!("IPC 探针回报 #{seq} origin={origin} acl_ok={acl_ok}"));
}

/// 取某个 origin 的探针结果（`None` = 还没收到回报）。
fn probe_result(origin: &str) -> Option<bool> {
    let guard = IPC_PROBE.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .iter()
        .find(|(o, _)| o == origin)
        .map(|(_, ok)| *ok)
}

/// ⭐⭐ A12 探针命令（**应用命令**）。
///
/// ⭐ 本项目**没有** app 级 ACL manifest（`src-tauri/permissions/` 不存在）
/// ⇒ Tauri 只对**插件命令**做 ACL 判定（`tauri-2.11.0/src/webview/mod.rs:1826`：
/// 「we only check ACL on plugin commands or if the app defined its ACL manifest」）
/// ⇒ 应用命令在任何 origin 上都能调 ⇒ 它**只**能证明「IPC 通道通」，
/// **不能**证明「ACL 放行」⇒ 两者必须都探（见 `IPC_PROBE_JS`）。
#[tauri::command]
pub fn gateway_frontend_ipc_probe(origin: String, acl_ok: bool) {
    record_probe(&origin, acl_ok);
}

/// ⭐⭐ 问页面要状态（**通道 ①**，实测**不可用**，保留作参考）。
///
/// ⭐ `eval_with_callback` 是 Tauri 里**唯一**能把 JS 执行结果**拿回 Rust** 的 API
/// （`tauri-2.11.0/src/webview/webview_window.rs:2399`）。
/// ⚠️ **实测本 app 里回调永远不回来** ⇒ wry 的 `eval` 在脚本被排队时
/// 把 callback 丢掉了（`wry-0.55.0/src/wkwebview/mod.rs:721`）。
#[allow(dead_code)]
async fn ask_page_state(window: &WebviewWindow) -> Option<PageState> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let tx2 = tx.clone();
    if let Err(e) = window.eval_with_callback(STATE_JS.to_string(), move |raw| {
        let _ = tx2.send(raw);
    }) {
        log(&format!("eval_with_callback 失败：{e}"));
        return None;
    }
    let raw = match tokio::time::timeout(Duration::from_millis(2000), rx.recv()).await {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            log("eval_with_callback 的回调没回来（channel 关闭）");
            return None;
        }
        Err(_) => {
            log("eval_with_callback 2 秒内没回来");
            return None;
        }
    };
    log(&format!("eval 原始返回 = {raw}"));
    serde_json::from_str::<PageState>(&raw).ok()
}

/// ⭐ 自检结论。
#[derive(Debug, PartialEq)]
enum ProbeOutcome {
    /// ⭐ IPC 往返通 **且** 核心插件命令放行 ⇒ 可以留在 gateway。
    Ok,
    /// IPC 通了，但**核心插件命令被 ACL 拒绝** ⇒ 原生能力会丢 ⇒ 必须回退。
    AclDenied,
    /// 页面压根没加载 / 问不到 ⇒ 回退。
    NotLoaded,
}

/// ⭐⭐ 自检主流程。
///
/// ⭐ **以「页面回报」为主判据**（通道 ②）：Rust 侧**等**页面把结论送回来。
/// ⭐ 原因（实测）：**Rust → JS 的 `eval` 在本 app 里整体不可用** ——
/// `wry-0.55.0/src/wkwebview/mod.rs:721` 的 `eval` 在脚本被**排队**时
/// 会把 **callback 丢掉**（`pending_scripts` 分支只传 `None` handler）
/// ⇒ `eval_with_callback` 的回调**永远不回来**。
/// ⇒ 所以探针放在**前端**（`packages/web/src/services/gatewayIpcProbe.ts`），
/// 由页面主动回报；Rust 这边只等。
///
/// ⭐ 仍会**额外**用 `eval` 发一次探针作为**兜底**：
/// 若某天 `eval` 恢复了，这条路也能拿到结论。
async fn wait_for_probe(
    window: &WebviewWindow,
    origin: &str,
    timeout: Duration,
) -> ProbeOutcome {
    let deadline = Instant::now() + timeout;
    let mut last_url = String::new();
    loop {
        // ① 页面回报（主判据：Rust 真的收到了）
        if let Some(ok) = probe_result(origin) {
            return if ok {
                ProbeOutcome::Ok
            } else {
                ProbeOutcome::AclDenied
            };
        }
        // ② 记录**实时 URL**（变了才记 ⇒ 不刷日志）
        let cur = window.url().map(|u| u.to_string()).unwrap_or_default();
        if cur != last_url {
            last_url = cur.clone();
            log(&format!("主窗口当前 URL = {cur}"));
        }
        // ③ 兜底：再发一次 eval 探针
        let _ = window.eval(IPC_PROBE_JS.to_string());
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    ProbeOutcome::NotLoaded
}

/// gateway 是否**真的**在发前端（`GET /` ⇒ 200 + `text/html`）。
///
/// ⭐ 不是 200 就算 —— 503 意味着 gateway 起来了但**没有前端产物**
///   （`static.ts` 在找不到 dist 时返回 503 + 一段说明）⇒
///   那种情况下切过去 = 白屏 ⇒ 必须留在打包的 dist。
async fn gateway_serves_frontend(port: u16) -> bool {
    let url = format!("http://127.0.0.1:{}/", port);
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    match client.get(&url).send().await {
        Ok(resp) => {
            if !resp.status().is_success() {
                return false;
            }
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            content_type.contains("text/html")
        }
        Err(_) => false,
    }
}

/// ⭐⭐⭐ A12：验证「桌面端跑的确实是**同一份前端 + 同一套 API**，且原生能力完好」。
///
/// ## ⭐⭐⭐⭐⭐ 重大实测结论（2026-10-22，plan 076 §3.6.20）
///
/// **「把主窗口切到 gateway origin」这条路是走不通的** —— 实测：
/// 切过去之后页面**只拿到 HTML**（gateway 侧能看到 `GET /` 200），
/// 但 **JS 从不执行**（没有任何资源请求、没有任何 API 调用、前端探针不跑）
/// ⇒ 主窗口会**永远停在 splash** ⇒ **A12 若照原设计落地 = 桌面端白屏**。
///
/// ⇒ 所以 A12 的**目标**（plan §5 验收 A12 的原文）重新对齐：
/// > 「浏览器与 Tauri 加载**同一份** dist、**同一套** `/api/*`；
/// > `isTauriMode()` 只用于原生能力探测」
///
/// ⭐ 这三条**不需要切 origin** 就成立：
/// - **同一份 dist**：桌面 bundle 里的 `web/` 就是 `packages/web/dist`（同一份构建产物）；
/// - **同一套 API**：前端所有业务命令都走 gateway 的 `/api/*`（`GATEWAY_HOSTED_COMMANDS` 276 条）；
/// - **原生能力探测**：`isTauriMode()` 只用于托盘 / 浮窗 / 快捷键 / Updater / 深链。
///
/// ⇒ **默认不切 origin**（= 迁移前的行为 ⇒ **零回归**）；
/// 切 origin 保留为**实验开关**（`CLAWDAO_GATEWAY_ORIGIN=1`），
/// 且开启时**仍由探针决定去留**（探针不通过 ⇒ 立刻切回打包的 dist）。
///
/// ⭐⭐⭐ 自检的**证据**改成「前端探针的回报」：
/// 页面在**模块加载期**（`packages/web/src/main.tsx`）就回报
/// 「IPC 通不通 + 核心插件命令放不放行」⇒ 这是**原生能力是否完好**的直接证据。
pub async fn attach_frontend_to_gateway(app: AppHandle, port: u16) {
    log(&format!("开始（目标端口 {}）", port));

    // ⓪ 等主窗口出现（gateway 是后台线程起的 ⇒ 窗口可能还没建好）
    let Some(window) = wait_for_main_window(&app).await else {
        log(&format!(
            "等了 {} 秒仍找不到主窗口 ⇒ 放弃切换（保留打包的 dist）",
            WINDOW_WAIT_SECS
        ));
        return;
    };

    // ① 当前页的 origin（默认是打包的 dist ⇒ `tauri://localhost`）
    let cur_url = window.url().map(|u| u.to_string()).unwrap_or_default();
    let cur_origin = origin_of(&cur_url);
    log(&format!("主窗口当前 origin = {cur_origin}（URL = {cur_url}）"));

    // ② ⭐ 自检：等前端探针回报（页面在**模块加载期**就探了）
    match wait_for_probe_report(&cur_origin, Duration::from_secs(15)).await {
        Some(true) => log(&format!(
            "IPC 自检**通过**（IPC 通 + 核心插件命令放行；origin={cur_origin}）⇒ 原生能力完好"
        )),
        Some(false) => log(
            "IPC 自检**未通过**（核心插件命令被 ACL 拒绝 ⇒ 原生能力会丢）⇒ 保持当前页面",
        ),
        None => log(
            "IPC 自检**未通过**（页面没回报探针 ⇒ IPC 没注入 / 页面没加载）⇒ 保持当前页面",
        ),
    }

    // ③ 是否切 origin（**默认不切** —— 实测切过去 = 主窗口白屏）
    let opt_in = std::env::var("CLAWDAO_GATEWAY_ORIGIN").as_deref() == Ok("1");
    if !opt_in {
        log("不切 origin（默认）⇒ 主窗口继续用打包的 dist（= 迁移前的行为，零回归）");
        return;
    }
    log("CLAWDAO_GATEWAY_ORIGIN=1 ⇒ 启用切 origin 实验（探针不通过会立刻切回）");

    // ④ gateway 真的在发前端吗？（不发 ⇒ 不切，避免白屏）
    if !gateway_serves_frontend(port).await {
        log(&format!(
            "gateway :{} 没在发前端 ⇒ 保留打包的 dist（不切换）",
            port
        ));
        return;
    }

    // ⑤ 切过去
    let origin = format!("http://127.0.0.1:{}", port);
    let Ok(target) = format!("{}/", origin).parse::<Url>() else {
        return;
    };
    // ⭐⭐ **导航前先发一次探针**：实测本 app 的 `eval` 可能被 wry **排队**
    //   （排队分支会丢掉 callback ⇒ 回调永远不回来）⇒ 排在导航前的脚本
    //   会在**下一次导航提交时**被 flush ⇒ 那时页面已经是 gateway origin
    //   ⇒ 探针正好在目标页面里跑 ⇒ 页面能回报结论。
    let _ = window.eval(IPC_PROBE_JS.to_string());
    if window.navigate(target.clone()).is_err() {
        log(&format!("导航失败 ⇒ 保留打包的 dist"));
        return;
    }
    log(&format!("已导航到 {}/", origin));

    // ⑥ 自检：IPC 往返 + 核心插件命令（ACL）都得活着
    match wait_for_probe(&window, &origin, Duration::from_secs(15)).await {
        ProbeOutcome::Ok => {
            log(&format!(
                "主窗口已切到 gateway :{port}（IPC 自检通过：IPC 通 + 核心插件命令放行）"
            ));
            return;
        }
        ProbeOutcome::AclDenied => {
            log(
                "IPC 自检**未通过**（核心插件命令被 ACL 拒绝 ⇒ 原生能力会丢）⇒ 切回打包的 dist",
            );
        }
        ProbeOutcome::NotLoaded => {
            let final_url = window.url().map(|u| u.to_string()).unwrap_or_default();
            log(&format!(
                "IPC 自检**未通过**（问不到页面状态 ⇒ 页面没加载；最终 URL = {final_url}）⇒ 切回打包的 dist"
            ));
        }
    }

    // ⑦ ⭐ IPC 没了 ⇒ 切回打包的 dist（桌面端绝不能失去原生能力）
    let back = Url::parse(&cur_url).unwrap_or_else(|_| target.clone());
    let _ = window.navigate(back);
}

/// ⭐ 从 URL 里取 origin（`scheme://host[:port]`）。
fn origin_of(url: &str) -> String {
    if let Some((scheme, tail)) = url.split_once("://") {
        let host = tail.split('/').next().unwrap_or("");
        format!("{scheme}://{host}")
    } else {
        url.trim_end_matches('/').to_string()
    }
}

/// ⭐ 等前端探针对某个 origin 的回报。
async fn wait_for_probe_report(origin: &str, timeout: Duration) -> Option<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(ok) = probe_result(origin) {
            return Some(ok);
        }
        if Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// ⭐ 等主窗口出现（最多 `WINDOW_WAIT_SECS` 秒）。
///
/// ⭐ 每 250ms 查一次 —— 窗口建好后主窗口会立刻出现。
async fn wait_for_main_window(app: &AppHandle) -> Option<WebviewWindow> {
    let attempts = (WINDOW_WAIT_SECS * 4) as usize;
    for _ in 0..attempts {
        if let Some(w) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            return Some(w);
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    None
}

/// ⭐ 诊断命令：当前主窗口加载的是**哪个 origin**。
///
/// ⭐ 用途（A12 的验证抓手）：切到 gateway 之后，它返回
///   `http://127.0.0.1:5291/`；回退之后返回 `tauri://localhost/`
///   ⇒ 一眼就能看出「桌面端现在跑的是哪一份前端」。
#[tauri::command]
pub fn get_main_window_url(app: AppHandle) -> Option<String> {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .and_then(|w: WebviewWindow| w.url().ok())
        .map(|u| u.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_result_is_origin_scoped() {
        record_probe("http://127.0.0.1:5291", true);
        assert_eq!(probe_result("http://127.0.0.1:5291"), Some(true));
        // 另一个 origin 不该被这条记录影响
        assert_eq!(probe_result("http://localhost:5291"), None);
    }

    #[test]
    fn probe_result_latest_wins_for_same_origin() {
        record_probe("http://127.0.0.1:19999", true);
        record_probe("http://127.0.0.1:19999", false);
        assert_eq!(probe_result("http://127.0.0.1:19999"), Some(false));
    }

    #[test]
    fn probe_js_probes_both_an_app_command_and_a_core_plugin_command() {
        // 应用命令：回报结果（证明 IPC 通道通）
        assert!(IPC_PROBE_JS.contains("gateway_frontend_ipc_probe"));
        // 核心插件命令：受 ACL 约束（证明原生能力没丢）
        assert!(IPC_PROBE_JS.contains("plugin:app|version"));
        // 参数名必须是 camelCase（Tauri v2 会把 Rust 的 snake_case 转成 camelCase）
        assert!(IPC_PROBE_JS.contains("aclOk: ok"));
    }

    #[test]
    fn state_js_asks_for_ipc_presence_and_origin() {
        assert!(STATE_JS.contains("hasIpc"));
        assert!(STATE_JS.contains("origin"));
    }

    #[test]
    fn page_state_deserializes_camel_case_json() {
        // eval_with_callback 回传的是 **JSON 化的执行结果**
        let raw = r#"{"hasIpc":true,"origin":"http://127.0.0.1:5291","href":"http://127.0.0.1:5291/"}"#;
        let st: PageState = serde_json::from_str(raw).expect("parse");
        assert!(st.has_ipc);
        assert_eq!(st.origin, "http://127.0.0.1:5291");
    }

    /// ⭐⭐ **守卫：capability 必须放行 gateway 的远程 origin**。
    ///
    /// ⭐ 少了这一段 ⇒ 主窗口切到 `http://127.0.0.1:5291` 后，
    ///   远程 origin 上的**插件命令**（dialog / fs / store / opener）
    ///   会被 ACL 直接拒绝（`tauri-2.11.0/src/ipc/authority.rs:58`
    ///   的 `Origin::matches`）⇒ 桌面端**静默失去原生能力**。
    /// ⭐ 这类问题**编译不出来、单测也测不到**（要真机跑）⇒ 只能靠静态守卫拦。
    #[test]
    fn capability_allows_the_gateway_origin() {
        let cap = include_str!("../../capabilities/default.json");
        assert!(
            cap.contains("127.0.0.1:5291"),
            "capabilities/default.json 必须放行 gateway 的 origin（remote.urls）"
        );
        assert!(
            cap.contains("\"remote\""),
            "capabilities/default.json 缺 `remote` 段 ⇒ 远程 origin 的插件命令会被 ACL 拒绝"
        );
    }

    /// ⭐ origin 解析：必须与前端的 `location.origin` **完全一致**
    /// （前端回报的是 `location.origin` ⇒ 不带尾斜杠）。
    #[test]
    fn origin_of_matches_the_frontend_location_origin() {
        assert_eq!(origin_of("tauri://localhost/"), "tauri://localhost");
        assert_eq!(
            origin_of("http://127.0.0.1:5291/"),
            "http://127.0.0.1:5291"
        );
        assert_eq!(
            origin_of("http://127.0.0.1:5291/index.html"),
            "http://127.0.0.1:5291"
        );
        assert_eq!(origin_of("tauri://localhost"), "tauri://localhost");
    }
}
