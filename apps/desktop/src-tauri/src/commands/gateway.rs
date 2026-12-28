//! commands/gateway.rs — Sub-Plan F-3 U1 (kept as a thin shim)
//!
//! Originally owned the Bun-sidecar lifecycle for the Pi HTTP Gateway.
//! After plan 006 (embedded-services-architecture), this module is a
//! back-compat shim: the actual lifecycle logic lives in
//! `crate::services::embedded::AgentServerService`, and the Tauri
//! commands here delegate to it. The `GatewayService` type alias lets
//! the existing renderer-side `gatewayService.ts` keep working unchanged.
//!
//! ⭐ v1.0.33 fix-21: the command prefix was `pi_gateway_*` and is now
//! `gateway_*` — `pi_` was a registered deprecated alias (entity-naming
//! dictionary §3.45) carrying no meaning. The command *behaviour* is
//! unchanged; only the names moved.
//!
//! For new code, prefer using `commands::services::*` (which works
//! against any service in the registry, not just agent-server).

use std::path::Path;
use std::sync::Arc;

use tauri::command;
use tauri::AppHandle;
use tauri::Manager;

// Re-export the canonical types so existing callers that imported
// `commands::gateway::*` keep compiling.
pub use crate::services::embedded::{
    ServiceInfo as GatewayInfo, ServiceStartResult as GatewayStartResult,
};

use crate::services::embedded::AgentServerService;

/// Back-compat alias. This is now just a
/// newtype around the canonical `AgentServerService` so any code that
/// still constructs `GatewayService::new()` keeps compiling.
/// (v1.0.33 fix-21 renamed the type in step with the command prefix;
/// the alias itself predates it.)
#[derive(Clone)]
pub struct GatewayService {
    inner: Arc<AgentServerService>,
}

impl Default for GatewayService {
    fn default() -> Self {
        Self::new()
    }
}

impl GatewayService {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(AgentServerService::from_resource_dir("agent-server", None)),
        }
    }

    pub fn from_resource_dir(resource_dir: Option<&Path>) -> Self {
        Self {
            inner: Arc::new(AgentServerService::from_resource_dir(
                "agent-server",
                resource_dir,
            )),
        }
    }

    pub fn start(&self, resource_dir: Option<&Path>) -> GatewayStartResult {
        self.inner.start(resource_dir)
    }

    pub fn stop(&self) -> Result<(), String> {
        self.inner.stop()
    }

    pub fn get_status(&self) -> GatewayInfo {
        self.inner.get_info()
    }

    pub fn get_token(&self) -> Option<String> {
        self.inner.get_token()
    }
}

// ── Tauri commands ────────────────────────────────────────────────────

/// ⭐⭐⭐ `gateway_get_token` —— 取 agent-server 的鉴权 token。
///
/// ⭐ **为什么它必须是「原生能力」而不是「sidecar 已实现」**（2026-10-22 实测）：
///
///   前端 `services/tauri.ts` 的 `getWebAuthToken()` 要拿 token。若这条命令
///   走 gateway（`POST /api/tauri/gateway_get_token`），那条 HTTP 路由
///   **过 authMiddleware（要 token）** ⇒ 为了拿 token 又去拿 token
///   ⇒ **自己依赖自己 ⇒ 无限递归** ⇒ 渲染进程以 ~500 MB/s 分配、10 秒内被
///   Chromium OOM 杀掉 ⇒ **桌面端窗口永远白着**、浏览器端报「Out of Memory」。
///
///   ⇒ 取 token 必须**绕开**那条通道：桌面端走**原生 IPC**（就是本命令），
///   浏览器端**根本不需要 token**（gateway 发 HTML 时已种下 HttpOnly 会话 cookie）。
///
///   业务方法 `GatewayService::get_token()` 一直都在（见上），plan 076 W3
///   只是**把这个 Tauri 命令注销了**、并把实现搬进 sidecar —— 于是路由表把它
///   标成「gateway 托管」⇒ 前端掉进上面的自依赖循环。这里把它**加回来**。
#[command]
pub async fn gateway_get_token(
    state: tauri::State<'_, Arc<GatewayService>>,
) -> Result<Option<String>, String> {
    Ok(state.get_token())
}

#[command]
pub async fn gateway_stop(state: tauri::State<'_, Arc<GatewayService>>) -> Result<(), String> {
    state.stop()
}

/// ⭐⭐⭐ `gateway_start` —— **显式拉起本地 sidecar**（桌面形态）。
///
/// ⭐ 为什么必须是**原生能力**（v1.0.34 / plan 119）：
///
///   sidecar 的注册表里也有 `gateway_start`（浏览器形态用：那边 sidecar
///   **就是** gateway ⇒ 「启动」等于「已在运行」），而前端那张
///   「gateway 托管命令」路由表是**按 sidecar 注册表生成**的
///   ⇒ `gateway_start` 被标成「gateway 托管」⇒ 桌面端把它发成
///   `POST http://127.0.0.1:5291/api/tauri/gateway_start`。
///
///   ⇒ **sidecar 还没起来的时候，这条命令恰恰发不出去**
///   （连接被拒）⇒ 而「sidecar 没起来」正是**唯一**需要它的时候
///   ⇒ 状态芯片上的「离线 · 重试」按钮**永远点不动**。
///
///   ⇒ 生命周期归 Rust ⇒ 这里补一条原生命令；前端在**桌面形态**下
///   直接走原生 IPC（`services/tauri.ts` 的 NATIVE_LIFECYCLE_COMMANDS）。
///
/// ⭐ 幂等：`start()` 内部先查「已经在跑了吗」⇒ 已在跑就原样返回
///   （`already running, reused`）⇒ 重复点击不会起第二个进程。
#[command]
pub async fn gateway_start(
    app: AppHandle,
    state: tauri::State<'_, Arc<GatewayService>>,
) -> Result<GatewayStartResult, String> {
    let resource_dir = app.path().resource_dir().ok().map(|p| p.to_path_buf());
    Ok(state.start(resource_dir.as_deref()))
}

/// ⭐⭐⭐ `gateway_get_status` —— **本地服务（sidecar）的状态**。
///
/// ⭐ 为什么必须有它（2026-10-23 实测到的真 bug）：
///
///   用户实测报错 `[tauri/web] Command "org_create" failed: HTTP 403 —
///   {"error":"Invalid token"}` —— 看着像**鉴权**问题，真因却是
///   **端口 18791 被另一个 ClawDao 实例占着** ⇒ 桌面端起不来自己的 sidecar
///   ⇒ 它仍发自己那套 token ⇒ gateway（其实是**别人的**）回 403。
///
///   ⇒ 前端需要能问一句「**我的 sidecar 起来了吗？**」——
///   `ServiceInfo.error` 里存着**真因**（Rust 侧启动失败时写的：
///   「port 18791 held by foreign process; refusing to adopt」）。
///
///   ⇒ 有了它，前端就能把 403 换成**人话**，而不是让用户去查鉴权。
///
/// ⚠️ 它是**原生能力**（Rust 内存里的状态，gateway 那边没有）⇒
///   路由表里必须登记为 native-only（见 `registry.ts` 的同名条目）。
#[command]
pub async fn gateway_get_status(
    state: tauri::State<'_, Arc<GatewayService>>,
) -> Result<GatewayInfo, String> {
    Ok(state.get_status())
}



#[command]
pub async fn gateway_restart(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<GatewayService>>,
) -> Result<GatewayStartResult, String> {
    let _ = state.stop();
    let resource_dir = app.path().resource_dir().ok().map(|p| p.to_path_buf());
    Ok(state.start(resource_dir.as_deref()))
}

// ── Long-running prompt transport (v1.0.32, plan 067) ──────────────────

// ── Short sidecar POST transport (v1.0.33) ───────────────────────────
//
// ⭐⭐⭐ v1.0.34 / plan 082 —— 把这条通道的**前提**捡回来。
//
// ## 为什么 Rust 侧要有 `gateway_post`
//
// 渲染进程的 `fetch` 与 SSE 长连接**共用 WKWebView 的每主机连接池**
// （6 条上限）。每个 session topic 的 SSE 常驻一条；6 个 topic 就把池占满
// ⇒ 之后的 `fetch` **不报错、不超时、Promise 永不 settle**。
//
// 受害的恰好是 sidecar **正在阻塞等待**的那几条：
//   - `POST /api/approval/:id`            审批决定送不到 → 审批超时
//   - `POST /api/ask-user-question/answer` 用户答案送不到 → 弹窗停在 0s
//   - `POST /api/cancel`                  用户的「停止」送不到 → 继续烧 token
//   - `POST /api/desktop-command/result`   建员工 / 装应用的回填送不到
//
// ⚠️ **这段历史值得留证**：plan 067 当时把长 prompt 搬到 Rust IPC，
//   plan 076 W3/W4 又把业务命令搬回 sidecar ⇒ 前端改走「gateway 托管」路由
//   ⇒ `invoke('gateway_post')` 落进 `webInvoke` 的 **浏览器 fetch**
//   ⇒ **第一段没有绕开**（只多绕一跳）⇒ 连接池占满时照样排队。
//   ⇒ 修法 = 让 `gateway_post` **不再进路由表**（生成器 denylist）
//   + Rust 侧**重新实现**它（本文件）⇒ `invoke` 落回**原生 IPC**。

use std::sync::OnceLock;

/// ⭐⭐ **`gateway_post` 的白名单** —— sidecar 侧
/// `packages/clawdao/src/server/commands/gateway.ts` 的 `isAllowedProxyPath()`
/// 的**逐字镜像**。
///
/// ⚠️ 两边必须**同时**改 —— 守卫
///   `packages/clawdao/src/server/__tests__/plan082-proxy-paths.test.ts`
///   把两边的路径字面量抠出来**比对** ⇒ 漂移在 CI 上就红。
pub fn is_allowed_proxy_path(path: &str) -> bool {
    // 用户的「回答」—— 决策点。
    if path == "/api/ask-user-question/answer" {
        return true;
    }
    // plan 159 — 用户选择目标组织（决策点，与 TS 镜像同步）。
    if path == "/api/select-org/answer" {
        return true;
    }
    // 用户的「停止」。
    if path == "/api/cancel" {
        return true;
    }
    // ⭐ plan 082 W3 —— 桌面命令回填（建员工 / 装应用）。
    if path == "/api/desktop-command/result" {
        return true;
    }
    // 渲染层对**受限工具**（bash / write / edit）的裁决。
    if let Some(id) = path.strip_prefix("/api/approval/") {
        // `gate` 是静态兄弟路由（GET /api/approval/gate），不是 approval id。
        if id == "gate" {
            return false;
        }
        return !id.is_empty() && !id.contains('/') && !id.contains('?') && !id.contains('#');
    }
    false
}

/// ⭐ 代理用的 `reqwest` 客户端（**进程内单例**）。
///
/// ⚠️ 为什么必须复用同一个 client：`reqwest::Client` **内部持有一个连接池**
///   ⇒ 每次调用都新建 client ⇒ 每次都新建池 ⇒ 连接永远用不上（还要反复握手）。
///   ⇒ 单例才有「独立于渲染进程的那个池」的意义。
static PROXY_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn proxy_client() -> &'static reqwest::Client {
    PROXY_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // ⭐ 这条通道承载的命令**全是短请求**（回填 / 裁决 / 回答 / 停止，
            //   以及 plan 135 的 fs 族：列目录 / 读文本 / 写文本 / 搜索 …）
            //   ⇒ 30s 足够宽裕。
            //   ⚠️ 别把它调大：它挡住的是「sidecar 没起来」这类真故障。
            .timeout(std::time::Duration::from_secs(30))
            .connect_timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap_or_default()
    })
}

/// ⭐⭐⭐ `gateway_post` —— **短 POST 的独立通道**（绕开渲染进程的连接池）。
///
/// ⭐ 返回 **JSON 信封** `{"status": <http status>, "body": "<text>"}`
///   （调用方要靠 status 区分「已过期」(404) 与真失败 —— fix-42 的三态归一
///   依赖这个字段原样透传）。
///
/// ⭐ 与 sidecar 侧那份 `gatewayPost()` 的关系：
///   sidecar 那份是「**web 形态 / CLI**」用的（浏览器里没有原生 IPC，
///   只能让 sidecar 自己 fetch 自己）⇒ 两份**形态不同、契约相同**。
///   与 `getAuthToken` 的桌面/浏览器双路径同构。
#[command]
pub async fn gateway_post(
    state: tauri::State<'_, Arc<GatewayService>>,
    path: String,
    body: String,
) -> Result<String, String> {
    if !is_allowed_proxy_path(&path) {
        return Err(format!("gateway_post: path not allowed: {path}"));
    }
    let info = state.get_status();
    if info.port == 0 {
        return Err(
            "gateway_post: 本地服务（sidecar）没有端口 ⇒ 它还没起来".to_string(),
        );
    }
    let host = if info.hostname.is_empty() {
        "127.0.0.1".to_string()
    } else {
        info.hostname.clone()
    };
    let url = format!("http://{host}:{}{}", info.port, path);

    let client = proxy_client();
    let mut builder = client
        .post(&url)
        .header("Content-Type", "application/json");
    if let Some(token) = state.get_token() {
        builder = builder.bearer_auth(token);
    }
    let resp = builder
        .body(body)
        .send()
        .await
        .map_err(|e| format!("gateway_post: request failed: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("gateway_post: read body failed: {e}"))?;
    Ok(serde_json::json!({ "status": status, "body": text }).to_string())
}

/// ⭐⭐⭐ v1.0.36 / plan 135 —— `gateway_cmd` —— **把一条 sidecar 命令交给 Rust 代发**。
///
/// ## 为什么需要它（真机 2026-11-20 的根因）
///
///   桌面端（右栏「空间」）的目录树靠 `invoke('list_directory')` 取目录 ⇒
///   该命令**在 sidecar 注册表里** ⇒ 桌面端走**渲染进程的 `fetch`**
///   ⇒ 与 SSE 长连接**共用 WKWebView 每主机 6 条连接池**
///   ⇒ 6 个 session topic 的 SSE 常驻流把池占满
///   ⇒ 之后的 `fetch` **排队等一个永不到来的 socket**
///   ⇒ Promise 永不 settle ⇒ 目录树**永远转圈、零报错**。
///
///   （真机取证：webview 对 `127.0.0.1:5291` 恰好 6 条 ESTABLISHED，
///   逐连接字节差分显示全部是 SSE 心跳；同一条命令用 curl 实测 200 / 1.9ms。）
///
/// ## 为什么是「**通用**转发」而不是每个 fs 命令一条专用通道
///
///   仓库已有两条专用 IPC 通道先例（`gateway_post` / `gateway_upload_file`），
///   但 fs 族有 18 条命令 ⇒ 逐条开通道 = 18 份重复实现（违 §10 单一机制）。
///   ⇒ fs 命令**本来就已经实现在 sidecar 的注册表里**，sidecar 也有通用分发路由
///     `POST /api/tauri/:cmd` ⇒ 这里只需要**一个通用转发器**。
///
/// ## 为什么 Rust 侧**不再抄一份命令白名单**
///
///   `gateway_post` 的白名单是它的**安全边界**（否则它会变成 confused deputy 通用代理）。
///   而本命令的落点是 sidecar 的**命令分发路由** —— 渲染进程本来就能用同一个 token
///   直接调它 ⇒ Rust 代发**不新增任何能力**，只是换一条更稳的传输
///   （Rust 有**自己独立的连接池** ⇒ SSE 挤不到它）。
///   ⇒ 命令名的**形状**在这里校验；**能力边界仍由 sidecar 注册表负责**
///     （未知命令 → 501；Tauri 原生能力 → 503）。
#[command]
pub async fn gateway_cmd(
    state: tauri::State<'_, Arc<GatewayService>>,
    cmd: String,
    args: String,
) -> Result<String, String> {
    if !is_valid_gateway_cmd(&cmd) {
        return Err(format!("gateway_cmd: command name not allowed: {cmd}"));
    }
    let info = state.get_status();
    if info.port == 0 {
        return Err("gateway_cmd: 本地服务（sidecar）没有端口 ⇒ 它还没起来".to_string());
    }
    let host = if info.hostname.is_empty() {
        "127.0.0.1".to_string()
    } else {
        info.hostname.clone()
    };
    let url = gateway_cmd_url(&host, info.port, &cmd);
    let token = state.get_token();
    forward_gateway_cmd(&url, token.as_deref(), args).await
}

/// ⭐ 拼出 sidecar 的**命令路由** URL（纯函数 ⇒ 可单测）。
pub fn gateway_cmd_url(host: &str, port: u16, cmd: &str) -> String {
    format!("http://{host}:{port}/api/tauri/{cmd}")
}

/// ⭐ 把一条命令转发给 sidecar（**纯 HTTP 层** ⇒ 不依赖 Tauri state ⇒ 可单测）。
///
/// 返回信封 `{"status": <u16>, "body": "<text>"}` —— 与 `gateway_post` **同形**
/// ⇒ 前端复用同一套解析。
async fn forward_gateway_cmd(
    url: &str,
    token: Option<&str>,
    body: String,
) -> Result<String, String> {
    // ⭐ 复用 `proxy_client()`（Rust **自己独立的连接池**）⇒ 渲染进程的
    //   WKWebView 连接池被 SSE 占满时，这条通道**照样通**。
    //   30s 上限对它承载的命令族（fs 族：列目录 / 读文本 / 写文本 / 搜索 …）
    //   足够宽裕 —— 它们都是**本地文件系统**上的短操作。
    let client = proxy_client();
    let mut builder = client.post(url).header("Content-Type", "application/json");
    if let Some(t) = token {
        builder = builder.bearer_auth(t);
    }
    let resp = builder
        .body(body)
        .send()
        .await
        .map_err(|e| format!("gateway_cmd: request failed: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("gateway_cmd: read body failed: {e}"))?;
    Ok(serde_json::json!({ "status": status, "body": text }).to_string())
}

/// ⭐ 命令名的形状校验 —— **结构上**堵死路径注入（命令名会拼进 URL 路径）。
pub fn is_valid_gateway_cmd(cmd: &str) -> bool {
    !cmd.is_empty()
        && cmd.len() <= 64
        && cmd
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// ⭐ `gateway_prompt` 的**路径白名单** —— sidecar 侧
/// `packages/clawdao/src/server/commands/gateway.ts` 的 `isAllowedPromptPath()`
/// 的**逐字镜像**。
pub fn is_allowed_prompt_path(path: &str) -> bool {
    path.starts_with("/api/employee/") && path.ends_with("/prompt")
}

/// ⭐⭐⭐ `gateway_prompt` 的**整体截止**（兜底）—— v1.0.34 / plan 120。
///
/// 默认 **2 小时**，与 CLI 的长任务口径一致
/// （`packages/clawdao/src/shared/http-timeout.ts` 的
/// `CLAWDAO_HTTP_LONG_DEADLINE_MS`）。
///
/// ⭐ 可用环境变量 `CLAWDAO_HTTP_LONG_DEADLINE_MS` **毫秒数**覆盖
/// （守卫/测试用它把上限压到秒级）。
fn gateway_prompt_deadline() -> std::time::Duration {
    const DEFAULT_DEADLINE_MS: u64 = 2 * 60 * 60 * 1000;
    let ms = std::env::var("CLAWDAO_HTTP_LONG_DEADLINE_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(DEFAULT_DEADLINE_MS);
    std::time::Duration::from_millis(ms)
}

/// ⭐ `gateway_prompt` —— **长回合代理**（plan 067 的形态，2026-10-28 恢复）。
///
/// ## 为什么需要它（plan 067 的实测，2026-09-29）
///
///   CEO 回合是一次**长**的 agentic 循环：`session.prompt()` 在几十次工具
///   往返期间一直挂着。实测真实耗时：**101s / 217s / 359s / 468s / 566s**
///   （最长 ~9 分钟）。
///   ⚠️ WKWebView 对 `fetch` 施加约 **60s** 上限 ⇒ 渲染进程先放弃
///   ⇒ 界面是 `TypeError: Load failed` + 空气泡，
///   而**服务端照跑**并回报 `success: true`（用户看到的正是「不执行」）。
///
/// ⇒ Tauri IPC 没有请求时长上限，`reqwest` 也没有浏览器施加的上限
///   ⇒ 同一个请求可以像任务真正需要的那样久。
///
/// ⚠️ plan 076 W3/W4 把这条命令搬回 sidecar ⇒ 前端路由表把它收进
///   「gateway 托管」⇒ `invoke('gateway_prompt')` 落回**浏览器的 fetch**
///   ⇒ **plan 067 的修复被静默撤销**（且没有任何报错）。
///   ⇒ plan 082 把它加进 denylist（走原生 IPC）⇒ 本命令就是它的落点。
///
/// ⭐ 取消**不走**这里（IPC 不可 abort）：用户点「停止」由前端打
///   `/api/cancel`，sidecar 那边自己收尾。
#[command]
pub async fn gateway_prompt(
    state: tauri::State<'_, Arc<GatewayService>>,
    path: String,
    body: String,
) -> Result<String, String> {
    // 只允许员工回合那条路由 —— 这条命令替 UI 转发**带鉴权的本地请求**，
    // 放开口径的 path 参数会让它变成 sidecar 的「 confused deputy 代理」。
    if !is_allowed_prompt_path(&path) {
        return Err(format!("gateway_prompt: path not allowed: {path}"));
    }
    let info = state.get_status();
    if info.port == 0 {
        return Err("gateway_prompt: 本地服务（sidecar）没有端口 ⇒ 它还没起来".to_string());
    }
    let host = if info.hostname.is_empty() {
        "127.0.0.1".to_string()
    } else {
        info.hostname.clone()
    };
    let url = format!("http://{host}:{}{}", info.port, path);

    // ⚠️⚠️ **不设整体请求超时** —— 整个点就是要比浏览器的上限活得久。
    //   只给连接超时（sidecar 没起来时要**尽快**报错，而不是挂住）。
    //
    // ⭐⭐⭐ v1.0.34 / plan 120 —— **加一条「兜底」的整体截止**（2 小时）。
    //
    // 【为什么现在需要它】原注释说「不设整体请求超时」是对的（回合可以跑很久），
    //   但**完全没有兜底**意味着：只要 socket **半开**（sidecar 进程被杀 /
    //   机器休眠 / 中间设备丢弃连接而没有 RST），`resp.text()` 就会
    //   **永远**挂着 ⇒ Rust 命令永不返回 ⇒ 前端 `invoke('gateway_prompt')`
    //   的 promise 永不 settle ⇒ ⭐⭐⭐ **界面永远停在「进行中 / 处理中…」**。
    //
    //   【真机】2026-11-14 09:44 截图就是这个现象（回合在服务端 09:42:49
    //   已成功结束，界面却一直没收敛）。
    //
    // 【为什么是 2 小时】与 CLI 的长任务口径**一致**
    //   （`packages/clawdao/src/shared/http-timeout.ts` 的
    //   `CLAWDAO_HTTP_LONG_DEADLINE_MS` = 2h）：真实回合实测最长 33 分钟以上
    //   ⇒ 2h 是现实观测上限的数倍余量。
    //   ⚠️ 这是**兜底**，不是「回合应该多长」的承诺 ——
    //   正常情况下心跳（fix-23）会让响应体持续有字节，远早于这个上限返回。
    let client = match reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(gateway_prompt_deadline())
        .build()
    {
        Ok(c) => c,
        Err(e) => return Err(format!("gateway_prompt: client build failed: {e}")),
    };

    let mut req = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body);
    if let Some(t) = state.get_token() {
        req = req.bearer_auth(t);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("gateway_prompt: request failed: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("gateway_prompt: read body failed: {e}"))?;
    if !status.is_success() {
        // ⭐ 与 sidecar 侧 `gatewayPrompt()` 的报错格式**逐字一致**
        //   （前端据此识别「Agent is already processing」并转成可重试的错）。
        return Err(format!("Gateway error: {status} — {text}"));
    }
    Ok(text)
}

/// ⭐⭐⭐ `gateway_upload_file` —— **附件落盘的 IPC 通道**（v1.0.34 / plan 105 W6）。
///
/// ## 为什么需要它（真机 2026-11-10 10:22 的根因）
///
/// 附件落盘走 `invoke('save_data_url_file')` ⇒ **渲染进程的 `fetch`**
/// ⇒ 与 SSE 长连接**共用 WKWebView 每主机 6 条连接池**。
/// 长跑进程里 SSE 占满 ⇒ `fetch` **排队等一个永远不来的 socket**
/// ⇒ 20s 超时 ⇒ 落盘失败 ⇒ FE 降级成「把 base64 内联进正文」
/// ⇒ **788,833 字符**的 prompt ⇒ 7 条并发回合把 sidecar 压死。
///
/// ⭐ 同一时刻的 prompt 之所以**成功**，是因为它走 `gateway_prompt`
///   （**Rust 原生 IPC**，独立连接池，SSE 挤不到）。
///
/// ⇒ 所以修法就是：**让落盘也走 IPC**。
///
/// ## 为什么是**专用命令**而不是复用 `gateway_post`
///
/// `gateway_post` 的白名单是「**阻塞型决策路径**」的集合（审批 / 取消 / 回填）
/// ⇒ 落盘**不是**决策路径，且它带 **~800KB 的 body**
/// ⇒ 混进去会让那条白名单同时承载「小而关键」和「大而次要」两类流量。
///
/// ⇒ 这里**新开一条专用命令**，路径**固定**（不接受调用方自选 path）
/// ⇒ **结构上**就不存在 confused deputy。
#[command]
pub async fn gateway_upload_file(
    state: tauri::State<'_, Arc<GatewayService>>,
    path: String,
    body: String,
) -> Result<String, String> {
    // ⭐ 路径**精确匹配**一条（不是前缀）⇒ 调用方无法借这条通道做别的。
    if path != UPLOAD_PATH {
        return Err(format!("gateway_upload_file: path not allowed: {path}"));
    }
    let info = state.get_status();
    if info.port == 0 {
        return Err(
            "gateway_upload_file: 本地服务（sidecar）没有端口 ⇒ 它还没起来".to_string(),
        );
    }
    let host = if info.hostname.is_empty() {
        "127.0.0.1".to_string()
    } else {
        info.hostname.clone()
    };
    let url = format!("http://{host}:{}{}", info.port, path);

    // ⚠️ 与 `gateway_prompt` 同款：**不设整体请求超时**
    //   （落盘 800KB 也不该被一个魔法数字砍断），只给连接超时。
    let client = match reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(e) => return Err(format!("gateway_upload_file: client build failed: {e}")),
    };

    let mut req = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body);
    if let Some(t) = state.get_token() {
        req = req.bearer_auth(t);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("gateway_upload_file: request failed: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("gateway_upload_file: read body failed: {e}"))?;
    if !status.is_success() {
        return Err(format!("Gateway error: {status} — {text}"));
    }
    Ok(text)
}

/// ⭐ 落盘的**唯一**目标路径（sidecar 侧 `routes/uploads.ts` 的同款常量）。
pub const UPLOAD_PATH: &str = "/api/upload/data-url-file";

#[cfg(test)]
mod tests {
    use super::{
        forward_gateway_cmd, gateway_cmd_url, is_allowed_prompt_path, is_allowed_proxy_path,
        is_valid_gateway_cmd, UPLOAD_PATH,
    };

    #[test]
    fn allows_the_four_blocking_paths() {
        assert!(is_allowed_proxy_path("/api/ask-user-question/answer"));
        assert!(is_allowed_proxy_path("/api/cancel"));
        assert!(is_allowed_proxy_path("/api/desktop-command/result"));
        assert!(is_allowed_proxy_path("/api/approval/abc-123"));
    }

    #[test]
    fn rejects_everything_else() {
        assert!(!is_allowed_proxy_path("/api/approval/gate"));
        assert!(!is_allowed_proxy_path("/api/approval/"));
        assert!(!is_allowed_proxy_path("/api/approval/a/b"));
        assert!(!is_allowed_proxy_path("/api/desktop-command/result/extra"));
        assert!(!is_allowed_proxy_path("/api/employee/ceo/prompt"));
        assert!(!is_allowed_proxy_path(""));
    }

    /// ⭐ plan 135 —— 命令名会**拼进 URL 路径** ⇒ 形状必须先卡死。
    #[test]
    fn gateway_cmd_name_must_be_a_plain_identifier() {
        // 正常命令名
        assert!(is_valid_gateway_cmd("list_directory"));
        assert!(is_valid_gateway_cmd("read_text_file"));
        assert!(is_valid_gateway_cmd("get_clawdao_home"));
        // 空 / 超长
        assert!(!is_valid_gateway_cmd(""));
        assert!(!is_valid_gateway_cmd(&"a".repeat(65)));
        // 路径注入面
        assert!(!is_valid_gateway_cmd("../etc/passwd"));
        assert!(!is_valid_gateway_cmd("list/directory"));
        assert!(!is_valid_gateway_cmd("list.directory"));
        assert!(!is_valid_gateway_cmd("list-directory"));
        assert!(!is_valid_gateway_cmd("list directory"));
        assert!(!is_valid_gateway_cmd("list?x=1"));
        assert!(!is_valid_gateway_cmd("list#frag"));
        // 大写（注册表里的命令名一律小写 ⇒ 放行大写等于放行未注册的命令）
        assert!(!is_valid_gateway_cmd("ListDirectory"));
    }

    #[test]
    fn gateway_cmd_url_points_at_the_sidecar_command_route() {
        assert_eq!(
            gateway_cmd_url("127.0.0.1", 5291, "list_directory"),
            "http://127.0.0.1:5291/api/tauri/list_directory"
        );
    }

    /// ⭐⭐ plan 135 —— **线格式**守卫：Rust 代发的那条请求长什么样。
    ///
    ///   这是「前端旁路 ↔ sidecar 命令路由」之间唯一的契约 ⇒
    ///   断言请求行 / 鉴权头 / 内容类型 / body / 回执信封，
    ///   免得哪天改坏了一边、另一边还在按旧格式解。
    #[tokio::test]
    async fn forwards_the_command_with_the_bearer_token_and_returns_the_envelope() {
        use std::io::{Read, Write};

        // ⭐ reqwest 0.13 在**没有 TLS crypto provider** 时会 panic
        //   （"No provider set"）—— 生产环境由 `lib.rs` 的 setup 装 ring provider
        //   （见那里「deliberately skips the install」的注释）⇒ 单测里自己装一次。
        let _ = rustls::crypto::ring::default_provider().install_default();

        // 一次性 TCP 桩服务：把收到的请求原样回传给测试。
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 1024];
            // 读到请求头结束（\r\n\r\n）
            while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&chunk[..n]),
                }
            }
            // 再按 Content-Length 把 body 读干净
            // ⚠️ 头部长度 = `\r\n\r\n` **结束位置**（不是 buf.len()）——
            //   否则第一次 read 可能把 body 的一部分也读进来了 ⇒ 偏移算错 ⇒ 死等。
            let head_end = buf
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .map(|i| i + 4)
                .unwrap_or(buf.len());
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let body_len: usize = head
                .split("\r\n")
                .find_map(|line| {
                    let mut it = line.splitn(2, ": ");
                    let k = it.next()?;
                    if k.eq_ignore_ascii_case("content-length") {
                        it.next()?.trim().parse().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while buf.len() < head_end + body_len {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&chunk[..n]),
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&buf).to_string());
            let body = "[{\"name\":\"a.txt\"}]";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let url = gateway_cmd_url("127.0.0.1", port, "list_directory");
        let envelope = forward_gateway_cmd(&url, Some("tok-123"), "{\"root\":\"/p\"}".to_string())
            .await
            .expect("forward should succeed");

        let req = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("request captured");
        let lower = req.to_lowercase();
        // ① 请求行：打到 sidecar 的**命令路由**
        assert!(
            req.starts_with("POST /api/tauri/list_directory "),
            "请求行不对：{req}"
        );
        // ② 鉴权：自带 Bearer（sidecar 的 authMiddleware 要它）
        assert!(
            lower.contains("authorization: bearer tok-123"),
            "缺 Bearer 鉴权头：{req}"
        );
        // ③ 内容类型
        assert!(
            lower.contains("content-type: application/json"),
            "缺 JSON 内容类型：{req}"
        );
        // ④ body 原样透传
        assert!(req.ends_with("{\"root\":\"/p\"}"), "body 不对：{req}");
        // ⑤ 回执信封（与 `gateway_post` 同形）
        let parsed: serde_json::Value = serde_json::from_str(&envelope).expect("envelope 是 JSON");
        assert_eq!(parsed["status"], 200);
        assert_eq!(parsed["body"], "[{\"name\":\"a.txt\"}]");
    }

    #[test]
    fn prompt_path_is_the_employee_prompt_route_only() {
        assert!(is_allowed_prompt_path("/api/employee/ceo/prompt"));
        assert!(is_allowed_prompt_path("/api/employee/abc-123/prompt"));
        assert!(!is_allowed_prompt_path("/api/employee/ceo"));
        assert!(!is_allowed_prompt_path("/api/ceo/prompt"));
        assert!(!is_allowed_prompt_path("/api/employee/ceo/prompt/x"));
    }

    #[test]
    fn upload_path_is_the_single_exact_route() {
        // ⭐ 落盘通道**只**允许这一条精确路径 ⇒ 结构上不可能变成通用代理。
        assert_eq!(UPLOAD_PATH, "/api/upload/data-url-file");
    }
}
