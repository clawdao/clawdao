// auth_loopback.rs — v1.0.31 — local HTTP loopback as the desktop auth
// callback transport.
//
// ponytail: 替代 tauri-plugin-deep-link 的 clawdao://auth/callback 路径（主路径）。
//
// ⚠️ 2026-11-16 复盘**修正旧归因**：v1.0.31 当时把 SIGABRT（11297 层
// `_openURLs ↔ evaluateJavaScript`，见 tmp/bugs/login.md）归咎于
// tauri-plugin-deep-link 2.4.9 的递归 bug —— **不成立**。真因是本仓
// lib.rs 的 `on_open_url` 回调把插件**已经 emit 过**的
// `deep-link://new-url` 又 emit 了一遍：`on_open_url` 监听的就是这个事件名，
// 于是 Tauri 的同步 emit 在 reentrant 时进 pending 队列、再 flush ⇒
// emit → listener → emit … 无界递归。那次转 emit 已在 v1.0.35 删除，
// 守卫见 apps/desktop/scripts/__tests__/deep-link-self-emit.test.mjs。
//
// 为什么 loopback 仍是**主路径**（而不是退回 deep-link）：
//   · token 不进 URL / 不进 Launch Services 历史；
//   · 不依赖 OS 把 AppleEvent 交给哪个 app 实例（dev 装了两份 .app 时
//     deep-link 会唤到 /Applications 里那份 —— 2026-10-10 实测坑）。
// deep-link 保留为 port=0（loopback 起不来）时的 fallback，见
// packages/web/src/components/account/DesktopAuthCallbackHandler.tsx。
//
// 流程：
//   1. 启动时 TcpListener::bind("127.0.0.1:0")，拿到随机端口。
//   2. 前端 handleLoginWeb 调 invoke('get_desktop_auth_port') 拿到端口，
//      把 port 拼到 ddn-hub 登录页 URL：?state=...&device_code=...&port=<port>。
//   3. ddn-hub 登录成功 → fetch POST http://127.0.0.1:<port>/auth?state=...&device_code=...
//   4. 这里收到 POST，emit('desktop-auth://callback', {state, device_code}) 给前端。
//   5. 前端 DesktopAuthCallbackHandler 监听此事件 → 用 device_code 换一张
//      **服务端专为桌面端签发的凭证** → 走原有 loginWithClientToken。
//
// ⭐ plan 141 —— 回调里带的是 `device_code`（一次性授权凭据），
//   **不是凭证本身**：浏览器那张用户会话 JWT 永远不会经过这个端口。
//   `token` 字段是**旧协议**的兼容位（还没升级的旧网页端仍会交 JWT 过来）。
//
// 安全：
//   - 仅 listen 127.0.0.1（loopback）；外网不可达
//   - 随机端口（每次启动不同），无法被外部预知
//   - 实际授权校验仍然走前端 consumeDesktopLoginState（CSRF state 校验）
//   - CORS 放开的是**读响应**，不是授权：响应体只有 `OK`，凭证不在 query 里，
//     且拿到 device_code 也过不了前端的 CSRF state 校验

use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const AUTH_CALLBACK_EVENT: &str = "desktop-auth://callback";
const MAX_REQUEST_BYTES: usize = 4096;

#[derive(Debug, Clone, serde::Serialize)]
pub struct AuthCallbackPayload {
    pub state: String,
    /// ⭐ plan 141 —— 旧协议：网页端直接交来的会话 JWT（兼容位）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// ⭐ plan 141 —— 新协议：一次性 device_code（用它换客户端专用凭证）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_code: Option<String>,
}

pub struct AuthLoopbackService {
    port: u16,
}

impl AuthLoopbackService {
    pub async fn start(app_handle: AppHandle) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("bind 127.0.0.1:0: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("local_addr: {e}"))?
            .port();

        // ponytail: listener task dies when tokio runtime drops at app exit.
        tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _)) => {
                        let app = app_handle.clone();
                        tokio::spawn(async move {
                            handle_conn(stream, app).await;
                        });
                    }
                    Err(e) => {
                        eprintln!("[auth-loopback] accept failed: {e}");
                        // transient — keep loop alive
                    }
                }
            }
        });

        eprintln!("[auth-loopback] listening on 127.0.0.1:{port}");
        Ok(Self { port })
    }

    pub fn port(&self) -> u16 {
        self.port
    }
}

/// 一个 loopback 请求的分类结果。
///
/// 抽成纯函数是为了**能测**：原来解析逻辑内联在 `handle_conn` 里，而
/// `handle_conn` 需要 `AppHandle`，于是 `OPTIONS`（CORS 预检）这条分支
/// 在单测里永远走不到 —— 2026-10-10 就是这么漏出去的：响应缺
/// `Access-Control-Allow-Origin`，浏览器 reject 掉 `fetch`，ddn-hub 侧
/// 误判成「loopback 失败」而 fallback 到 `clawdao://`，于是**开发模式下
/// 唤起的是 /Applications 里装的那个 app**，人以为 dev 登录失败了。
#[derive(Debug, PartialEq, Eq)]
enum AuthRequest {
    /// CORS 预检。无副作用，直接回 204。
    Preflight,
    /// 正常回调：state + 凭证载体（device_code 新 / token 旧）齐全。
    Callback {
        state: String,
        token: Option<String>,
        device_code: Option<String>,
    },
    /// 既不是 POST 也不是 OPTIONS。
    BadMethod,
    /// 路径不是 `/auth*`。
    BadTarget,
    /// 是 POST `/auth` 但缺 state，或没有凭证载体。
    MissingCredentials,
}

fn classify_request(req: &str) -> AuthRequest {
    // 预检先判：CORS 的 target 可能是字面量 `*`，不能用路径规则筛它。
    // （注意顺序：OPTIONS 在 POST 之前，且不要求 target 形如 /auth。）
    let Some(request_line) = req.lines().next() else {
        return AuthRequest::BadMethod;
    };
    if request_line.starts_with("OPTIONS ") {
        return AuthRequest::Preflight;
    }
    if !request_line.starts_with("POST ") {
        return AuthRequest::BadMethod;
    }

    let Some(target) = request_line.split_whitespace().nth(1) else {
        return AuthRequest::BadTarget;
    };
    if !target.starts_with("/auth") {
        return AuthRequest::BadTarget;
    }

    let query = target.splitn(2, '?').nth(1).unwrap_or("");
    let mut state = String::new();
    let mut token = String::new();
    let mut device_code = String::new();
    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        let k = kv.next().unwrap_or("");
        let v = kv.next().unwrap_or("");
        if k == "state" {
            state = url_decode(v);
        } else if k == "token" {
            token = url_decode(v);
        } else if k == "device_code" {
            device_code = url_decode(v);
        }
    }

    // ⭐ plan 141 —— `state` 必填；凭证载体（device_code / token）**至少一个**。
    //   两个都没有 ⇒ 这不是一次登录回调（否则前端会拿到一个空凭证）。
    if state.is_empty() || (token.is_empty() && device_code.is_empty()) {
        return AuthRequest::MissingCredentials;
    }
    AuthRequest::Callback {
        state,
        token: (!token.is_empty()).then_some(token),
        device_code: (!device_code.is_empty()).then_some(device_code),
    }
}

async fn handle_conn(mut stream: TcpStream, app: AppHandle) {
    let mut buf = vec![0u8; MAX_REQUEST_BYTES];
    let mut total = 0usize;

    loop {
        match stream.read(&mut buf[total..]).await {
            Ok(0) => return,
            Ok(n) => {
                total += n;
                if buf[..total].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
                if total >= MAX_REQUEST_BYTES {
                    break;
                }
            }
            Err(_) => return,
        }
    }

    let req = match std::str::from_utf8(&buf[..total]) {
        Ok(s) => s,
        Err(_) => return,
    };

    let (status, message) = match classify_request(req) {
        AuthRequest::Preflight => (204, "No Content"),
        AuthRequest::BadMethod => (405, "Method Not Allowed"),
        AuthRequest::BadTarget => (404, "Not Found"),
        AuthRequest::MissingCredentials => (400, "Missing state or credential"),
        AuthRequest::Callback {
            state,
            token,
            device_code,
        } => {
            let payload = AuthCallbackPayload {
                state,
                token,
                device_code,
            };
            if let Err(e) = app.emit(AUTH_CALLBACK_EVENT, payload) {
                eprintln!("[auth-loopback] emit failed: {e}");
                (500, "Internal Error")
            } else {
                // ponytail: 必须把主窗口**唤到前台**，否则这次回调在用户看来
                // 等于什么都没发生。
                //
                //   loopback 只在客户端已经运行时才有监听端口，收到这个 POST
                //   本身就证明 app 在跑 —— 但它可能在后台/最小化。于是 token
                //   在后台悄悄落盘，浏览器那侧显示「正在唤起桌面端…」，
                //   屏幕上一个像素都不动，用户以为流程还没完（其实早就登录
                //   完成了）。这是 loopback 取代 deep-link 之后**唯一**没有
                //   补上的「唤起」语义：deep-link 那条路是浏览器/OS 把 app
                //   直接拉到前台，天然可见；loopback 是纯网络投递，没有任何
                //   可见动作。⇒ 这里补回那一下。
                //
                //   放在 emit 之后：窗口先起来、前端随后收到事件，登录态与
                //   界面是同步的；反过来会出现「界面已在前台但仍显示未登录」。
                let _ = crate::windows::overlay::show_main_window(app.clone());
                (200, "OK")
            }
        }
    };

    respond(&mut stream, status, message).await;
}

fn url_decode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'%' && i + 2 < bytes.len() {
            let hex = format!("{}{}", bytes[i + 1] as char, bytes[i + 2] as char);
            if let Ok(byte) = u8::from_str_radix(&hex, 16) {
                out.push(byte as char);
                i += 3;
                continue;
            }
            // malformed % sequence — keep literal and continue
            out.push('%');
            i += 1;
        } else if c == b'+' {
            out.push(' ');
            i += 1;
        } else {
            out.push(c as char);
            i += 1;
        }
    }
    out
}

async fn respond(stream: &mut TcpStream, code: u16, msg: &str) {
    // ponytail: 2026-10-10 — 补 CORS 头。ddn-hub 的 desktop-callback 页用
    // `fetch(url, { method: 'POST', mode: 'cors' })` 从 `http://localhost:8000`
    // 打到这里，是**跨源**（host 与 port 都不同）。没有 ACAO 时浏览器会把
    // 响应丢掉、fetch 直接 reject —— 而请求其实已经送达、Rust 也已经 emit 了。
    // ddn-hub 侧 `catch` 到 reject 就 fallback 到 `clawdao://auth/callback`，
    // 于是每次 dev 登录都会把**系统里安装的那个 app** 拉起来抢焦点，
    // 看起来像「dev 客户端登录失败」，实际 dev 早就登录成功了。
    //
    // 为什么放开读是安全的：响应体只有 `OK`，query 里只有一次性 device_code；
    // 且拿到它仍要过前端 `consumeDesktopLoginState` 的 CSRF state 校验。
    //
    // `Access-Control-Allow-Origin: *` 而非反射 Origin：这是登录回调，
    // 没有任何需要按调用方区分的凭证语义。
    let bodyless = code == 204 || code == 304;
    let body = if bodyless { "" } else { msg };
    // 204/304 按定义不能带 body，Content-Length 也必须省略（否则部分客户端
    // 会按声明的长度等待一个永远不来的 body，直接挂住）。
    let len_line = if bodyless {
        String::new()
    } else {
        format!("Content-Length: {}\r\n", msg.len())
    };
    let resp = format!(
        "HTTP/1.1 {code} {msg}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: *\r\n\
         Access-Control-Max-Age: 600\r\n\
         Content-Type: text/plain\r\n\
         {len_line}\
         Connection: close\r\n\
         \r\n\
         {body}"
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[tauri::command]
pub async fn get_desktop_auth_port(
    state: tauri::State<'_, Option<Arc<AuthLoopbackService>>>,
) -> Result<u16, String> {
    // 0 = "服务不可用，前端 fallback 到 deep-link 路径"
    Ok(state.as_ref().map(|s| s.port()).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_decode_basic() {
        assert_eq!(url_decode("plain"), "plain");
        assert_eq!(url_decode("a+b%20c"), "a b c");
        assert_eq!(url_decode("%7B%7D"), "{}");
        // 损坏的 % 序列保留字面量 %（便于 debug），而不是静默吃掉
        assert_eq!(url_decode("%%1"), "%%1");
        assert_eq!(url_decode("%"), "%");
        // 大写 hex 也支持（兼容部分客户端）
        assert_eq!(url_decode("%2B"), "+");
    }

    // ponytail: 集成 smoke — 用真实 HTTP 报文喂 classify_request。
    // 不测 emit（需要 mock AppHandle）；这层留给 e2e。
    // 关键是 OPTIONS 分支必须有覆盖：它就是 2026-10-10 那个「dev 登录弹
    // 安装版」的根因所在，而它此前完全不可测（逻辑内联在需要 AppHandle
    // 的 handle_conn 里）。
    #[test]
    fn classifies_callback_post() {
        let req = "POST /auth?state=xyz&token=tok HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(
            classify_request(req),
            AuthRequest::Callback {
                state: "xyz".into(),
                token: Some("tok".into()),
                device_code: None,
            }
        );
    }

    /// ⭐ plan 141 —— **新协议**：回调里带的是一次性 `device_code`，
    /// 浏览器那张会话 JWT 根本不会经过这个端口。
    #[test]
    fn classifies_device_code_callback() {
        let req = "POST /auth?state=xyz&device_code=dc1 HTTP/1.1\r\n\r\n";
        assert_eq!(
            classify_request(req),
            AuthRequest::Callback {
                state: "xyz".into(),
                token: None,
                device_code: Some("dc1".into()),
            }
        );
    }

    /// ⭐ plan 141 —— 两个都在时**都保留**（前端按 device_code 优先走新协议）。
    #[test]
    fn classifies_callback_with_both_credentials() {
        let req = "POST /auth?state=xyz&token=tok&device_code=dc1 HTTP/1.1\r\n\r\n";
        assert_eq!(
            classify_request(req),
            AuthRequest::Callback {
                state: "xyz".into(),
                token: Some("tok".into()),
                device_code: Some("dc1".into()),
            }
        );
    }

    #[test]
    fn classifies_url_encoded_credentials() {
        let req = "POST /auth?state=a%2Bb&token=t%3Dk HTTP/1.1\r\n\r\n";
        assert_eq!(
            classify_request(req),
            AuthRequest::Callback {
                state: "a+b".into(),
                token: Some("t=k".into()),
                device_code: None,
            }
        );
    }

    /// ⭐ plan 141 —— `device_code` 也要能被正确解码（base64url 里的 `-`/`_`
    /// 不受影响，但 `=` padding 会被编码成 `%3D`）。
    #[test]
    fn classifies_url_encoded_device_code() {
        let req = "POST /auth?state=a%2Bb&device_code=dc%3D1 HTTP/1.1\r\n\r\n";
        assert_eq!(
            classify_request(req),
            AuthRequest::Callback {
                state: "a+b".into(),
                token: None,
                device_code: Some("dc=1".into()),
            }
        );
    }

    #[test]
    fn classifies_preflight() {
        // 常规形态：带 Origin 的预检。
        let req = "OPTIONS /auth HTTP/1.1\r\nOrigin: http://localhost:8000\r\n\r\n";
        assert_eq!(classify_request(req), AuthRequest::Preflight);
        // CORS 允许 target 是字面量 `*`，不能被 /auth 路径规则筛掉 ——
        // 所以 OPTIONS 必须在路径判断之前返回。
        assert_eq!(classify_request("OPTIONS * HTTP/1.1\r\n\r\n"), AuthRequest::Preflight);
    }

    #[test]
    fn rejects_wrong_method() {
        // 修复前的实况：GET /auth 就是这一支（我拿它探测哪个端口是 auth
        // loopback 用的也是这个 405）。
        assert_eq!(
            classify_request("GET /auth HTTP/1.1\r\n\r\n"),
            AuthRequest::BadMethod
        );
    }

    #[test]
    fn rejects_wrong_target() {
        assert_eq!(
            classify_request("POST /notauth HTTP/1.1\r\n\r\n"),
            AuthRequest::BadTarget
        );
    }

    #[test]
    fn rejects_missing_credentials() {
        // 只缺一半也要拒：否则会 emit 一个 state 为空的回调给前端。
        // ⭐ plan 141 —— 「只有 state、没有凭证载体」同样要拒（新协议下凭证载体
        //   是 `device_code`；旧协议是 `token`；两个都没有 ⇒ 不是一次登录回调）。
        assert_eq!(
            classify_request("POST /auth?state=xyz HTTP/1.1\r\n\r\n"),
            AuthRequest::MissingCredentials
        );
        assert_eq!(
            classify_request("POST /auth HTTP/1.1\r\n\r\n"),
            AuthRequest::MissingCredentials
        );
        // 有 device_code 但缺 state ⇒ 同样拒（CSRF state 是必需项）。
        assert_eq!(
            classify_request("POST /auth?device_code=dc1 HTTP/1.1\r\n\r\n"),
            AuthRequest::MissingCredentials
        );
    }

    /// 把 `respond` 接到一条真实 TCP 连接上，断言**报头真的在字节流里**。
    ///
    /// 上面那些 classify 测试证的是「分支选对了」，证不了「CORS 头发出去了」
    /// —— 而后者才是这次修复的全部意义。所以这里做端到端：bind → connect →
    /// respond → 读回原始字节。这条不需要 AppHandle，可以直接测。
    #[tokio::test]
    async fn respond_emits_cors_headers() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            respond(&mut stream, 200, "OK").await;
        });

        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut buf = vec![0u8; 512];
        let n = client.read(&mut buf).await.unwrap();
        server.await.unwrap();
        let raw = String::from_utf8_lossy(&buf[..n]);

        // 这三条缺任意一条，浏览器都会把跨源 fetch 判失败。
        assert!(raw.contains("Access-Control-Allow-Origin: *"), "{raw}");
        assert!(raw.contains("Access-Control-Allow-Methods: POST, OPTIONS"), "{raw}");
        assert!(raw.contains("Access-Control-Allow-Headers: *"), "{raw}");
        // 普通响应仍要带长度，否则客户端会等一个永远不来的 body。
        assert!(raw.contains("Content-Length: 2"), "{raw}");
        assert!(raw.ends_with("\r\n\r\nOK"), "{raw}");
    }

    /// 204 是**无 body** 状态：既不能带 Content-Length，也不能带 body。
    ///
    /// 带错的话部分客户端会按声明的长度等 body，直接挂住 —— 这类 bug 在
    /// 单测里不写出来就只能靠线上偶发超时暴露。
    #[tokio::test]
    async fn respond_204_is_bodyless() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            respond(&mut stream, 204, "No Content").await;
        });

        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut buf = vec![0u8; 512];
        let n = client.read(&mut buf).await.unwrap();
        server.await.unwrap();
        let raw = String::from_utf8_lossy(&buf[..n]);

        assert!(raw.starts_with("HTTP/1.1 204"), "{raw}");
        assert!(!raw.contains("Content-Length"), "{raw}");
        assert!(raw.contains("Access-Control-Allow-Origin: *"), "{raw}");
        assert!(raw.ends_with("\r\n\r\n"), "{raw}");
    }
}