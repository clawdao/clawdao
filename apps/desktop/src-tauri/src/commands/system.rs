// ⭐ plan 076 W6：本模块原先还有 5 条**业务 DB 命令**
//   （`record_telemetry` / `get_telemetry` / `get_telemetry_stats` /
//     `export_data` / `import_data`），它们读写 Rust 侧的 `clawdao.db`。
//   ⇒ 那 5 条已**随 `src/database/` 整族退役**（Rust 不再打开业务库）。
//   ⇒ 它们的等价实现全在 sidecar：`packages/clawdao/src/server/commands/telemetry-data.ts`
//     （注册表见 `registry.ts`），**浏览器形态也能用**。
//   ⇒ 剩下的都是**真原生能力**（无 HTTP 等价物）⇒ 保留在 Rust。
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::command;

// ---------------------------------------------------------------------------
// App version — single source of truth
// ---------------------------------------------------------------------------

/// Returns the app version baked into the Rust binary at compile time.
///
/// Sourced from `Cargo.toml`'s `[package] version` field, which
/// `sync-version.mjs` keeps in lockstep with the root `package.json` and
/// `tauri.conf.json`. The frontend reads this on mount (e.g. for the
/// About dialog) so the displayed version always matches the version the
/// user actually installed — no chance of a hand-edited `CURRENT_VERSION`
/// constant drifting from the build.
#[command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ⭐⭐ 安全审计 2026-12-07：`execute_agent_command` 已**永久移除**。
//   它把前端传入的 `command` / `args` 直接交给 `tokio::process::Command::new()`
//   且无任何白名单 ⇒ renderer 一旦被注入（XSS / 恶意本地服务页）即为任意命令执行。
//   全仓检索确认：**前端零真实调用**（仅 `__tests__/adapter-contract-testkit.ts`
//   里有一条 mock 响应，无任何 `invoke('execute_agent_command')`）。
//   进程启动的真实需求由 `agent_runtime.rs` / `im_gateway.rs` / `js_runtime.rs`
//   等**固定入口**承担（命令路径来自受控配置，不是 renderer 自由字符串）。
//   ⇒ 直接删除实现 + 从 `lib.rs` 的 `generate_handler!` 移除，不保留逃生门。

// ---------------------------------------------------------------------------
// HTTP Proxy — bypass browser CORS by routing all local-service requests
// through the Rust backend. Supports JSON and multipart/form-data POST.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// HTTP Stream Proxy — SSE streaming support for ai-sdk streamText
// Uses reqwest (async) instead of ureq (blocking) to support response streams.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyHttpStreamRequest {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body_json: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ProxyHttpStreamEvent {
    #[serde(rename_all = "camelCase")]
    Headers { status: u16, content_type: Option<String> },
    #[serde(rename_all = "camelCase")]
    Data { chunk: String },
    #[serde(rename_all = "camelCase")]
    Error { message: String },
    End,
}
#[command]
pub async fn proxy_http_request_stream(
    req: ProxyHttpStreamRequest,
    on_event: tauri::ipc::Channel<ProxyHttpStreamEvent>,
) -> Result<(), String> {
    // ⭐⭐ 安全审计 2026-12-07：此前直接 `client.get(&req.url)` 零校验 ⇒
    //   renderer 可借 Rust 进程访问云元数据/内网服务并把响应经 Channel 外带
    //   （SSRF + 数据外带）。现在跑与 sidecar `checkProxyUrl` 同源的判据。
    //   ⚠️ 本命令的合法用途是**远程 LLM 流**（公网）；本地模型流走 sidecar
    //   的 `proxy_http_request`（带 localEndpoint 标记）⇒ 拒绝 loopback 不破坏功能。
    let decision = crate::core::security::url_guard::check_proxy_url(&req.url);
    if !decision.is_ok() {
        return Err(format!(
            "URL_NOT_ALLOWED: {} (url={})",
            decision.reason(),
            req.url
        ));
    }

    let client = reqwest::Client::new();

    let method = req.method.to_ascii_uppercase();
    let mut request_builder = match method.as_str() {
        "GET" => client.get(&req.url),
        "POST" => client.post(&req.url),
        "PUT" => client.put(&req.url),
        "DELETE" => client.delete(&req.url),
        "PATCH" => client.patch(&req.url),
        _ => client.request(reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET), &req.url),
    };

    // Apply headers
    if let Some(headers) = &req.headers {
        for (k, v) in headers {
            request_builder = request_builder.header(k, v);
        }
    }

    // Apply body
    if let Some(json) = req.body_json {
        request_builder = request_builder.json(&json);
    }

    // Execute request
    let response = request_builder
        .send()
        .await
        .map_err(|e| format!("HTTP request failed: {}", e))?;

    let status = response.status().as_u16();

    // Send headers event
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let _ = on_event.send(ProxyHttpStreamEvent::Headers { status, content_type });

    // If non-2xx status, read the full error body and send as single data event
    if !response.status().is_success() {
        let body = response
            .text()
            .await
            .unwrap_or_default();
        let _ = on_event.send(ProxyHttpStreamEvent::Data { chunk: body });
        let _ = on_event.send(ProxyHttpStreamEvent::End);
        return Ok(());
    }

    // Stream the response body line by line (SSE format)
    let mut stream = response.bytes_stream();

    use futures_util::StreamExt;

    while let Some(chunk_result) = stream.next().await {
        match chunk_result {
            Ok(bytes) => {
                match String::from_utf8(bytes.to_vec()) {
                    Ok(text) => {
                        let _ = on_event.send(ProxyHttpStreamEvent::Data { chunk: text });
                    }
                    Err(_) => {
                        // Binary data — encode as base64 for text transport
                        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                        let _ = on_event.send(ProxyHttpStreamEvent::Data { chunk: b64 });
                    }
                }
            }
            Err(e) => {
                let _ = on_event.send(ProxyHttpStreamEvent::Error {
                    message: format!("Stream read error: {}", e),
                });
                break;
            }
        }
    }

    let _ = on_event.send(ProxyHttpStreamEvent::End);
    Ok(())
}

// ---------------------------------------------------------------------------
// EdgeTTS — Microsoft Edge Read Aloud API via Rust backend
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeTTSVoice {
    pub name: String,
    pub short_name: Option<String>,
    pub gender: Option<String>,
    pub locale: Option<String>,
    pub friendly_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeTTSSynthesizeRequest {
    pub text: String,
    pub voice_name: String,
    pub rate: Option<i32>,
    pub pitch: Option<i32>,
    pub volume: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeTTSSynthesizeResponse {
    pub audio_base64: String,
    pub audio_format: String,
}

// ⭐ plan 197 §30 —— voice 列表进程级缓存：此前**每句合成**都重新拉一次
//   voices list（一次额外外网 HTTPS 请求），句连发时加剧服务端连接重置
//   （真机取证：`os error 54` 连发，见 2026-12-26 截图）。列表在会话内
//   基本不变 ⇒ 缓存原始 `msedge_tts::voice::Voice` 一次即可（保留
//   `suggested_codec` 供合成时选用编解码）。
static EDGE_TTS_VOICES_CACHE: std::sync::OnceLock<Vec<msedge_tts::voice::Voice>> =
    std::sync::OnceLock::new();

fn edge_tts_voices_cached() -> Result<&'static Vec<msedge_tts::voice::Voice>, String> {
    if let Some(v) = EDGE_TTS_VOICES_CACHE.get() {
        return Ok(v);
    }
    let voices = msedge_tts::voice::get_voices_list()
        .map_err(|e| format!("Failed to fetch voices: {}", e))?;
    let _ = EDGE_TTS_VOICES_CACHE.set(voices);
    Ok(EDGE_TTS_VOICES_CACHE
        .get()
        .ok_or_else(|| "voices cache unavailable".to_string())?)
}

#[command]
pub async fn edge_tts_list_voices() -> Result<Vec<EdgeTTSVoice>, String> {
    tokio::task::spawn_blocking(|| {
        // ⭐ plan 197 §30 —— 缓存未命中时拉一次并写入；命中则直接映射返回。
        Ok(edge_tts_voices_cached()?
            .iter()
            .map(|v| EdgeTTSVoice {
                name: v.name.clone(),
                short_name: v.short_name.clone(),
                gender: v.gender.clone(),
                locale: v.locale.clone(),
                friendly_name: v.friendly_name.clone(),
            })
            .collect())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[command]
pub async fn edge_tts_synthesize(
    req: EdgeTTSSynthesizeRequest,
) -> Result<EdgeTTSSynthesizeResponse, String> {
    tokio::task::spawn_blocking(move || {
        let mut config = msedge_tts::tts::SpeechConfig {
            voice_name: req.voice_name,
            audio_format: "audio-24khz-48kbitrate-mono-mp3".to_string(),
            pitch: req.pitch.unwrap_or(0),
            rate: req.rate.unwrap_or(0),
            volume: req.volume.unwrap_or(0),
        };

        // ⭐ plan 197 §30 —— voice 列表走缓存（此前每句一次外网请求，
        //   加剧连续快连被服务端重置：`os error 54`）。
        if let Some(voice) = edge_tts_voices_cached()?
            .iter()
            .find(|v| v.name == config.voice_name)
        {
            if let Some(ref codec) = voice.suggested_codec {
                config.audio_format = codec.clone();
            }
        }

        // ⭐ plan 197 §30 —— 连接 / 合成失败重试（3 次，退避 400ms/900ms）：
        //   Edge 服务端对「每句新建 WS」的连续快连会偶发重置连接
        //   （`tungstenite ... Connection reset by peer (os error 54)`），
        //   单次失败不该让整句朗读消失。spawn_blocking 内 sleep 安全。
        let mut last_err = String::new();
        for attempt in 0..3u32 {
            if attempt > 0 {
                std::thread::sleep(std::time::Duration::from_millis(if attempt == 1 {
                    400
                } else {
                    900
                }));
            }
            match msedge_tts::tts::client::connect() {
                Ok(mut client) => match client.synthesize(&req.text, &config) {
                    Ok(audio) => {
                        return Ok(EdgeTTSSynthesizeResponse {
                            audio_base64: base64::Engine::encode(
                                &base64::engine::general_purpose::STANDARD,
                                &audio.audio_bytes,
                            ),
                            audio_format: config.audio_format,
                        });
                    }
                    Err(e) => last_err = format!("Synthesis failed: {}", e),
                },
                Err(e) => last_err = format!("Failed to connect to Edge TTS: {}", e),
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

// ---------------------------------------------------------------------------
// System Info
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub os: String,
    pub arch: String,
}

#[command]
pub fn get_system_info() -> Result<SystemInfo, String> {
    let os = std::env::consts::OS.to_string();
    let mut arch = std::env::consts::ARCH.to_string();

    // On macOS, detect actual hardware architecture even when running under Rosetta 2
    if os == "macos" {
        if let Ok(output) = std::process::Command::new("sysctl")
            .args(["-n", "hw.optional.arm64"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if stdout == "1" {
                arch = "aarch64".to_string();
            }
        }
    }

    Ok(SystemInfo { os, arch })
}

// ---------------------------------------------------------------------------
// Data Export / Import
// ---------------------------------------------------------------------------
// ⭐ plan 076 W6：`export_data` / `import_data` **已退役**（它们要读写业务库）。
//   ⇒ 等价实现见 sidecar `packages/clawdao/src/server/commands/telemetry-data.ts`
//     （`exportData` / `importData`）—— 读写的表清单与排序都照搬了旧 Rust 版。
//   ⇒ 前端 `packages/web/src/components/SettingsPanel/DataTab.tsx` 走
//     `invoke('export_data')` ⇒ 由路由表自动改走 gateway（sidecar）。

// ---------------------------------------------------------------------------
// Workspace file operations (bypass plugin-fs scope for user-writable paths)
//
// ⭐⭐ 安全审计 2026-12-07：这三条命令的 path 来自 renderer，此前**零校验**
//    ⇒ 可 `remove_directory("$HOME")` 或删除任意目录。现在统一走
//    `core::security::path_guard`：
//      - `check_scope_only(PathScope::UserHome, ...)` —— 路径须在 `$HOME` 下
//        （项目目录可被用户选在 home 任意位置，故用 UserHome 而非 ClawDaoHome）；
//      - blocklist **恒定生效** —— `$HOME/.ssh|.aws|.gnupg|.config/gh|.kube|
//        .docker|.npmrc|.netrc` 与 `/etc`、`/var`、`/usr/lib` 等系统目录一律拒绝，
//        且 canonicalize 解析符号链接后再判 ⇒ 挡住 symlink 逃逸。
//    此处是「写侧高危命令」，fail-closed —— 校验失败直接返回 Err。
// ---------------------------------------------------------------------------

use crate::core::security::path_guard::{check_scope_only, PathScope};

/// 校验 renderer 传入的路径：必须落在 `$HOME` 内且不命中敏感目录黑名单。
fn guard_workspace_path(path: &str) -> Result<std::path::PathBuf, String> {
    if path.is_empty() {
        return Err("path must not be empty".to_string());
    }
    let p = std::path::Path::new(path);
    if !p.is_absolute() {
        return Err(format!("path must be absolute: {}", path));
    }
    check_scope_only(PathScope::UserHome, p)
        .map(|_| p.to_path_buf())
        .map_err(|e| format!("path rejected by security policy: {}", e))
}

#[command]
pub async fn ensure_directory(path: String) -> Result<(), String> {
    let p = guard_workspace_path(&path)?;
    std::fs::create_dir_all(&p)
        .map_err(|e| format!("Failed to create directory '{}': {}", path, e))
}

/// 检查路径是否存在（文件或目录）。
///
/// 前端用途：应用市场安装任务完成后探测安装目录（registerMarketplaceProject）、
/// projectDiscovery 的 git clone 容错分支、piRuntimeManager 的 FsWriter.exists。
/// 此前前端已在调用 `invoke('path_exists')` 但 Rust 端从未注册过该命令，
/// 所有调用静默失败 —— 2026-08-21 补上。
#[command]
pub async fn path_exists(path: String) -> Result<bool, String> {
    let p = guard_workspace_path(&path)?;
    Ok(p.exists())
}

// ⭐⭐ 安全审计 2026-12-07：`write_binary_file` 已**永久移除**。
//   前端任意路径 + 任意字节写入 ⇒ 可覆盖 `~/.ssh/authorized_keys` 等实现持久化。
//   全仓检索确认前端零调用（唯一写入口是 fs 插件 `fs:allow-write-file`，它受
//   `capabilities/default.json` 的 fs scope + deny list 约束）。
//   ⇒ 删除实现 + 从 `lib.rs` 移除注册。

#[command]
pub async fn remove_directory(path: String) -> Result<(), String> {
    let p = guard_workspace_path(&path)?;
    if !p.exists() {
        return Ok(()); // 目录已不存在，视为成功
    }
    std::fs::remove_dir_all(&p)
        .map_err(|e| format!("Failed to remove directory '{}': {}", path, e))
}

// ---------------------------------------------------------------------------
// DevTools — toggle WebView devtools from the renderer so right-click
// "Inspect Element" works in packaged builds. `tauri.conf.json` already
// has `app.windows[0].devtools: true`; this command gives the renderer
// a way to flip the toggle on demand instead of forcing it open at
// startup. Dev builds auto-show devtools on right-click; this command
// is the missing piece for production.
//
// Tauri 2.x note: open_devtools/is_devtools_open/close_devtools live
// on the inner `Webview`, not on `WebviewWindow`. `WebviewWindow`
// exposes `AsRef<Webview>` so we go through that.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevtoolsStatus {
    pub open: bool,
}

#[command]
pub fn toggle_devtools(window: tauri::WebviewWindow) -> Result<DevtoolsStatus, String> {
    let webview: &tauri::Webview = window.as_ref();
    let open = webview.is_devtools_open();
    if open {
        webview.close_devtools();
    } else {
        webview.open_devtools();
    }
    Ok(DevtoolsStatus { open: !open })
}
