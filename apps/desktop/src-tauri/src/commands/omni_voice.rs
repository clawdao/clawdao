//! commands/omni_voice.rs —— 端侧 MiniCPM-o 4.5 全双工语音运行时的**原生进程管理**。
//!
//! [DESKTOP-ONLY] 本模块是 plan 197 A 线（用户 2026-12-25 授权放宽「CEO 大脑唯一」后落地）：
//! 桌面端负责启动 / 停止 / 探测本地 `llama-omni-server`（Metal / CUDA GGUF 推理进程），
//! Web 层通过 `ws://127.0.0.1:<port>/backend` 与之建立全双工语音会话。
//!
//! ## 为什么放 Rust（§4 的例外）
//!
//! 跨进程原生二进制的生命周期管理（spawn / 进程组 kill / 资源路径）无 Web 等价实现，
//! 且与本仓 `real_avatar` / `embedded` 的原生服务管理保持同一层；业务与音频处理
//! 全部留在 Web / Bun sidecar（见 `packages/web/src/services/voice/omniDuplex.ts`）。
//!
//! ## 定位规则（禁止硬编码绝对路径，§1）
//!
//! 1. 二进制：`CLAWDAO_OMNI_SERVER` > `<appData>/models/omni/llama-omni-server` >
//!    `<resourceDir>/embedded/omni/llama-omni-server` > **常见自编译 / Comni.app
//!    约定布局候选扫描**（`candidate_runtime_paths`，plan 197 §26：Finder 启动的
//!    App 读不到 shell 环境变量，必须按布局补扫）；
//! 2. 模型：`CLAWDAO_OMNI_MODELS` > `<appData>/models/minicpm-o-4-5-gguf`。
//!
//! 模型不进安装包（plan 197 §18.2.1），由用户按需安装；开发机可用上面两个环境变量
//! 指向本地已验证的构建与 GGUF 目录。
//!
//! ## ⭐ 启动速度（plan 197 §34，2026-12-26 用户反馈「引擎起来有点慢」）
//!
//! 三个改变（都不改协议）：
//! 1. **空闲保活**：页面卸载走 `omni_voice_release`（不杀进程，默认 5 分钟后才释放），
//!    显式 `omni_voice_stop`（✕ / 出错）仍立即杀；⇒ 再进对话页 / 点 🎙 不需重加载模型；
//! 2. **后台预热** `omni_voice_prewarm`：用 `/v1/stream/omni_init`（duplex+tts）
//!    先把 8.3 GB 模型加载进 `shared_octx`，WS `session.init` 直接复用；
//! 3. **快速失败 + 日志落盘**：stdout/stderr 写 `<appData>/logs/omni-voice.log`（以前丢
//!    `/dev/null`）；健康探测 500ms→100ms，且子进程一退出就立即报错（带日志尾），
//!    不再空等满 60 秒。
//!
//! ## ⭐ 协议坑（实测 2026-12-25）
//!
//! `session.init` **绝不能传 `system_prompt`**：llama.cpp-omni 复用 `shared_octx`
//! 时不清空 `omni_assistant_prompt`，一旦传过自定义提示词，后续所有会话都会
//! 一直只回 `kind=listen`、不再出声。默认 prompt 才是带 `<|audio_end|><|im_end|>`
//! 的正确全双工结构。因此本模块只启动 server，不代传任何提示词。

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{ Child, Command, Stdio };
use std::sync::atomic::{ AtomicBool, AtomicU64, Ordering };
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// 默认本地端口（A0 实测端口；避免与 5291/5292/18790 冲突）。
pub const DEFAULT_OMNI_PORT: u16 = 53977;

/// ⭐ plan 197 §34 —— 空闲保活时长（秒）：离开页面后模型仍驻留，超时才释放。
///
/// 为什么不是「卸载即杀」：进程活着 ⇒ 8.3 GB 模型留在服务端 `shared_octx`，
/// 再进对话页/点 🎙 只需重建 WS（**不再重新加载模型**，实测重载一趟 1.5~3.9s）。
/// 代价：常驻内存约 8.3 GB（模型 mmap + KV/TTS/vision 上下文），故给 5 分钟空闲上限。
pub const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 300;
/// 可用环境变量覆盖空闲保活时长（0 = 关掉空闲自动释放，一直保活到显式 stop）。
pub const IDLE_TIMEOUT_ENV: &str = "CLAWDAO_OMNI_IDLE_TIMEOUT_SECS";
/// 健康探测间隔：服务就绪（HTTP 监听）实测 ~0.3s，100ms 一轮把空等压到 0.2s 内。
pub const START_POLL_INTERVAL_MS: u64 = 100;
/// 启动最长等待（秒）：模型加载在 `session.init` 时发生，这里只管「服务监听 = 就绪」。
pub const START_MAX_WAIT_SECS: u64 = 60;
/// 子进程日志（stdout/stderr）落盘文件名（写进 `<appData>/logs/`）。
pub const SERVER_LOG_FILE: &str = "omni-voice.log";

/// 模型套件必需文件（相对模型根目录）。
pub const REQUIRED_MODEL_FILES: &[&str] = &[
    "MiniCPM-o-4_5-Q4_K_M.gguf",
    "audio/MiniCPM-o-4_5-audio-F16.gguf",
    "tts/MiniCPM-o-4_5-tts-F16.gguf",
    "tts/MiniCPM-o-4_5-projector-F16.gguf",
    "token2wav-gguf/encoder.gguf",
    "token2wav-gguf/flow_extra.gguf",
    "token2wav-gguf/flow_matching.gguf",
    "token2wav-gguf/hifigan2.gguf",
    "token2wav-gguf/prompt_cache.gguf",
    "vision/MiniCPM-o-4_5-vision-F16.gguf",
];

/// 运行时探测结果（供前端门禁与回落使用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmniVoiceProbe {
    /// 二进制与模型是否齐备。
    pub available: bool,
    /// 本地服务当前是否健康（可由本进程或外部开发实例提供）。
    pub running: bool,
    /// WebSocket 全双工端点（仅 `running == true` 时有值）。
    pub ws_url: Option<String>,
    /// 解析到的二进制路径。
    pub server_path: Option<String>,
    /// 解析到的模型目录。
    pub models_dir: Option<String>,
    /// 不可用原因（中文，直接展示给用户）。
    pub reason: Option<String>,
    /// 8.3 GB 模型套件是否已完整安装（false ⇒ UI 提供「去模型管理下载」）。
    pub installed: bool,
    /// 本机硬件能力快照（用于 §18.2.2 门禁矩阵）。
    pub hardware: Option<super::omni_setup::OmniHardwareCapabilities>,
}

static OMNI_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

fn child_slot() -> &'static Mutex<Option<Child>> {
    OMNI_CHILD.get_or_init(|| Mutex::new(None))
}

/// 空闲停止的「代次」：每次 start/release/stop 都 +1，延迟任务只在代次未变时才杀进程。
static OMNI_IDLE_EPOCH: AtomicU64 = AtomicU64::new(0);
/// 模型是否已在当前的 server 进程里预热（`/v1/stream/omni_init` 成功过）。
static OMNI_PREWARMED: AtomicBool = AtomicBool::new(false);

fn bump_epoch() -> u64 {
    OMNI_IDLE_EPOCH.fetch_add(1, Ordering::SeqCst) + 1
}

/// 解析空闲保活秒数（纯函数，便于单测）：非法值回落到默认值，`0` = 关闭空闲释放。
pub fn idle_timeout_secs_from(raw: Option<&str>) -> u64 {
    match raw.map(|s| s.trim()).and_then(|s| s.parse::<u64>().ok()) {
        Some(v) => v,
        None => DEFAULT_IDLE_TIMEOUT_SECS,
    }
}

fn idle_timeout_secs() -> u64 {
    idle_timeout_secs_from(std::env::var(IDLE_TIMEOUT_ENV).ok().as_deref())
}

/// 延迟杀进程的守门（纯函数，便于单测）：代次没被别的动作顶掉才允许杀。
pub fn should_idle_stop(scheduled_epoch: u64, current_epoch: u64) -> bool {
    scheduled_epoch == current_epoch
}

/// 取日志尾部若干行（纯函数，便于单测）：启动失败时把服务端最后一句原因带给用户。
pub fn tail_lines(text: &str, max_lines: usize) -> String {
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = all.len().saturating_sub(max_lines);
    all[start..].join(" | ")
}

/// 校验模型目录是否齐备（纯函数，便于单测）。
pub fn validate_models_dir(dir: &Path) -> Result<(), String> {
    let missing: Vec<&str> = REQUIRED_MODEL_FILES
        .iter()
        .filter(|f| !dir.join(f).is_file())
        .copied()
        .collect();
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "端侧语音模型未安装完整（缺 {} 个文件，首个：{}）；需在「模型管理」安装 MiniCPM-o 4.5 GGUF 全套（约 8.3 GB）。",
            missing.len(),
            missing[0]
        ))
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var("HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// 常见**自编译 / 官方安装**位置的候选扫描（全部相对 `$HOME` 或系统目录，无硬编码绝对路径 §1）。
///
/// 背景：`CLAWDAO_OMNI_SERVER` 只对终端启动的进程可见；Finder / Dock 启动的 App 读不到
/// shell 环境变量（plan 197 §26 真机事故：模型已装、编译好的运行时却探测不到）。
/// 因此按约定布局补扫：plan 197 §22 的开发机构建布局 + 官方 Comni.app 的常规安装位置。
pub fn candidate_runtime_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let Some(home) = home else { return Vec::new() };
    vec![
        // plan 197 §22 A0 的构建布局（`~/ClawDao/runtimes/omni/src/build/bin`）
        home.join("ClawDao/runtimes/omni/src/build/bin/llama-omni-server"),
        // 通用 llama.cpp-omni 构建布局
        home.join("llama.cpp-omni/build/bin/llama-omni-server"),
        // 官方 Comni.dmg 拖入 /Applications 后二进制所在位置
        PathBuf::from("/Applications/Comni.app/Contents/MacOS/llama-omni-server"),
        home.join("Applications/Comni.app/Contents/MacOS/llama-omni-server"),
        home.join("Downloads/Comni.app/Contents/MacOS/llama-omni-server"),
    ]
}

/// 从候选里挑第一个真实存在的文件（纯函数，便于单测）。
pub fn first_existing_candidate(paths: Vec<PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|p| p.is_file())
}

fn resolve_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法读取应用数据目录：{e}"))?;
    let resource_dir = app.path().resource_dir().ok();

    let default_server = data_dir.join("models/omni/llama-omni-server");
    let server = env_path("CLAWDAO_OMNI_SERVER")
        .filter(|p| p.is_file())
        .or_else(|| Some(default_server.clone()).filter(|p| p.is_file()))
        .or_else(|| {
            resource_dir
                .map(|r| r.join("embedded/omni/llama-omni-server"))
                .filter(|p| p.is_file())
        })
        .or_else(|| first_existing_candidate(candidate_runtime_paths(home_dir().as_deref())))
        // 兜底保留默认路径，probe 的 reason 能给用户一个明确的「没找到在哪」。
        .unwrap_or(default_server);
    let models = env_path("CLAWDAO_OMNI_MODELS").unwrap_or_else(|| data_dir.join("models/minicpm-o-4-5-gguf"));

    Ok((server, models))
}

async fn is_healthy(port: u16) -> bool {
    let url = format!("http://127.0.0.1:{port}/v1/health");
    match reqwest::get(&url).await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

fn ws_url(port: u16) -> String {
    format!("ws://127.0.0.1:{port}/backend")
}

/// 服务端 stdout/stderr 的落盘位置（`<appData>/logs/omni-voice.log`）。
///
/// 以前两路都丢 `/dev/null` ⇒ 启动失败时用户只能看到「超时 60 秒」，
/// 无从得知服务端到底怎么退的（plan 197 §34 实测取证靠的就是这份日志）。
fn server_log_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("logs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(SERVER_LOG_FILE))
}

fn read_log_tail(path: Option<&Path>, max_lines: usize) -> String {
    let Some(p) = path else { return String::new() };
    let text = std::fs::read_to_string(p).unwrap_or_default();
    tail_lines(&text, max_lines)
}

/// 子进程是否已退出（已退出则把句柄取走并返回退出码）：用于启动**快速失败**。
fn child_exit_code() -> Option<String> {
    let mut slot = child_slot().lock().ok()?;
    let status = slot.as_mut()?.try_wait().ok()??;
    *slot = None;
    OMNI_PREWARMED.store(false, Ordering::SeqCst);
    Some(match status.code() {
        Some(c) => c.to_string(),
        None => "signal".to_string(),
    })
}

/// 启动 `llama-omni-server`（已在跑则不动）。
fn spawn_server(app: &AppHandle, server: &Path, models: &Path) -> Result<(), String> {
    let main_model = models.join(REQUIRED_MODEL_FILES[0]);
    let mut cmd = Command::new(server);
    cmd.current_dir(models)
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &DEFAULT_OMNI_PORT.to_string(),
            "-m",
            &main_model.to_string_lossy(),
            "-ngl",
            "99",
            "-c",
            "4096",
        ])
        .stdin(Stdio::null());
    match server_log_path(app).and_then(|p| {
        let file = std::fs::File::create(&p).ok()?;
        file.try_clone().ok().map(|err| (file, err))
    }) {
        Some((out, err)) => {
            cmd.stdout(Stdio::from(out)).stderr(Stdio::from(err));
        }
        None => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // 独立进程组 ⇒ stop 时可以连同派生线程一起清理，避免端口残留。
        cmd.process_group(0);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("启动端侧语音运行时失败：{e}"))?;
    *child_slot().lock().map_err(|e| format!("进程锁异常：{e}"))? = Some(child);
    OMNI_PREWARMED.store(false, Ordering::SeqCst);
    Ok(())
}

/// 排一个「空闲 N 秒后自动停止」（N 取自 `IDLE_TIMEOUT_ENV`，0 = 不排）。
fn arm_idle_stop() {
    let epoch = bump_epoch();
    let secs = idle_timeout_secs();
    if secs == 0 {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(secs)).await;
        if should_idle_stop(epoch, OMNI_IDLE_EPOCH.load(Ordering::SeqCst)) {
            let _ = stop_child();
        }
    });
}

/// 真正杀进程（不碰代次）：三个入口共用。
fn stop_child() -> Result<bool, String> {
    let mut slot = child_slot().lock().map_err(|e| format!("进程锁异常：{e}"))?;
    let Some(mut child) = slot.take() else {
        return Ok(false);
    };
    OMNI_PREWARMED.store(false, Ordering::SeqCst);
    #[cfg(unix)]
    {
        crate::port_allocator::kill_process_group(child.id());
        let _ = child.wait();
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(true)
}

#[tauri::command]
pub async fn omni_voice_probe(app: AppHandle) -> OmniVoiceProbe {
    let (server, models) = match resolve_paths(&app) {
        Ok(p) => p,
        Err(e) => {
            let hardware = app
                .path()
                .app_data_dir()
                .ok()
                .map(|d| super::omni_setup::probe_hardware(&d));
            return OmniVoiceProbe {
                available: false,
                running: false,
                ws_url: None,
                server_path: None,
                models_dir: None,
                reason: Some(e),
                installed: false,
                hardware,
            };
        }
    };

    let hardware = super::omni_setup::probe_hardware(&models);
    let installed = super::omni_setup::is_installed(&models);
    let running = is_healthy(DEFAULT_OMNI_PORT).await;
    let reason = if !server.is_file() {
        Some(format!(
            "未找到端侧语音运行时（已检查 CLAWDAO_OMNI_SERVER、应用数据目录、内嵌资源与常见自编译 / Comni.app 位置）。请安装官方 Comni，或把编译好的 llama-omni-server 放到 ~/ClawDao/runtimes/omni/ 并设置 CLAWDAO_OMNI_SERVER。"
        ))
    } else {
        validate_models_dir(&models).err()
    };

    OmniVoiceProbe {
        available: reason.is_none(),
        running,
        ws_url: running.then(|| ws_url(DEFAULT_OMNI_PORT)),
        server_path: Some(server.to_string_lossy().to_string()),
        models_dir: Some(models.to_string_lossy().to_string()),
        reason,
        installed,
        hardware: Some(hardware),
    }
}

#[tauri::command]
pub async fn omni_voice_start(app: AppHandle) -> Result<OmniVoiceProbe, String> {
    let probe = omni_voice_probe(app.clone()).await;
    if !probe.available {
        return Err(probe.reason.unwrap_or_else(|| "端侧语音运行时不可用".to_string()));
    }
    if probe.running {
        return Ok(probe);
    }

    // 取消可能在途的空闲释放（用户又回来了）。
    bump_epoch();

    let (server, models) = resolve_paths(&app)?;
    let log_path = server_log_path(&app);
    spawn_server(&app, &server, &models)?;

    // 服务监听就绪实测 ~0.3s（模型是在首帧 session.init 才加载的）⇒
    // 100ms 一轮把空等压到 0.2s 内；子进程若已退出则**立即失败**（带日志尾），
    // 不再空等满 60 秒然后只说一句「启动超时」。
    let rounds = START_MAX_WAIT_SECS * 1000 / START_POLL_INTERVAL_MS;
    for _ in 0..rounds {
        if is_healthy(DEFAULT_OMNI_PORT).await {
            return Ok(omni_voice_probe(app).await);
        }
        if let Some(code) = child_exit_code() {
            let tail = read_log_tail(log_path.as_deref(), 3);
            let where_ = log_path
                .map(|p| format!("日志：{}", p.to_string_lossy()))
                .unwrap_or_default();
            return Err(format!(
                "端侧语音运行时启动后立即退出（exit={code}）{}。{tail}",
                if where_.is_empty() { String::new() } else { format!("（{where_}）") }
            ));
        }
        tokio::time::sleep(Duration::from_millis(START_POLL_INTERVAL_MS)).await;
    }
    let _ = omni_voice_stop().await;
    Err(format!(
        "端侧语音运行时启动超时（{START_MAX_WAIT_SECS} 秒），请查看日志或检查模型文件完整性"
    ))
}

/// ⭐ plan 197 §34 —— **空闲释放**：页面卸载时调用，不立即杀进程。
///
/// 模型（8.3 GB）留在运行中的 server 进程里，再进对话页 / 点 🎙 即时可用；
/// 超过 `DEFAULT_IDLE_TIMEOUT_SECS`（默认 5 分钟）无新动作才真正释放
/// （`omni_voice_start` / `omni_voice_prewarm` 会取消这个计时）。
#[tauri::command]
pub async fn omni_voice_release() -> Result<bool, String> {
    let running = child_slot()
        .lock()
        .map_err(|e| format!("进程锁异常：{e}"))?
        .is_some();
    if !running {
        return Ok(false);
    }
    arm_idle_stop();
    Ok(true)
}

/// ⭐ plan 197 §34 —— **后台预热**：提前把 8.3 GB 模型加载进 server 的 `shared_octx`。
///
/// 用 `/v1/stream/omni_init`（`duplex_mode=true` + `use_tts=true`）：WS `session.init`
/// 走的 `create_session_octx` 会**复用**同参数（duplex/use_tts）的 `shared_octx`
/// ⇒ 用户点 🎙 时只需建 WS，不再等模型加载。幂等：已预热直接返回。
#[tauri::command]
pub async fn omni_voice_prewarm(app: AppHandle) -> Result<bool, String> {
    bump_epoch();
    let probe = omni_voice_start(app).await?;
    if probe.ws_url.is_none() {
        return Ok(false);
    }
    if OMNI_PREWARMED.load(Ordering::SeqCst) {
        arm_idle_stop();
        return Ok(true);
    }
    let url = format!("http://127.0.0.1:{DEFAULT_OMNI_PORT}/v1/stream/omni_init");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("预热端侧语音引擎失败：{e}"))?;
    let resp = client
        .post(&url)
        .json(&serde_json::json!({ "msg_type": 2, "use_tts": true, "duplex_mode": true }))
        .send()
        .await
        .map_err(|e| format!("预热端侧语音引擎失败：{e}"))?;
    let ok = resp.status().is_success();
    OMNI_PREWARMED.store(ok, Ordering::SeqCst);
    arm_idle_stop();
    if ok {
        Ok(true)
    } else {
        Err(format!("预热端侧语音引擎失败：HTTP {}", resp.status().as_u16()))
    }
}

/// 显式停止（用户点 ✕ / 出错回落）：立即杀进程，不保活。
#[tauri::command]
pub async fn omni_voice_stop() -> Result<bool, String> {
    bump_epoch();
    stop_child()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 默认端口不与既有服务冲突() {
        assert_ne!(DEFAULT_OMNI_PORT, 5291);
        assert_ne!(DEFAULT_OMNI_PORT, 5292);
        assert_ne!(DEFAULT_OMNI_PORT, 18790);
        assert_eq!(ws_url(DEFAULT_OMNI_PORT), "ws://127.0.0.1:53977/backend");
    }

    #[test]
    fn 模型目录缺文件时如实报错() {
        let dir = std::env::temp_dir().join("clawdao-omni-gate-test-empty");
        let _ = std::fs::create_dir_all(&dir);
        let err = validate_models_dir(&dir).unwrap_err();
        assert!(err.contains("10 个文件"));
        assert!(err.contains(REQUIRED_MODEL_FILES[0]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 候选运行时路径按约定布局且无绝对硬编码家目录() {
        let home = Path::new("/fake-home");
        let candidates = candidate_runtime_paths(Some(home));
        // 首位是 plan 197 §22 的开发机构建布局；末位是 Downloads 里的 Comni.app。
        assert_eq!(
            candidates[0],
            PathBuf::from("/fake-home/ClawDao/runtimes/omni/src/build/bin/llama-omni-server")
        );
        assert!(candidates
            .iter()
            .any(|p| *p == PathBuf::from("/Applications/Comni.app/Contents/MacOS/llama-omni-server")));
        assert!(candidates
            .iter()
            .all(|p| p.starts_with(home) || p.starts_with("/Applications")));
        // 没有 $HOME（异常环境）时如实返回空。
        assert!(candidate_runtime_paths(None).is_empty());
    }

    #[test]
    fn 候选扫描命中真实存在的第一个文件() {
        let base = std::env::temp_dir().join("clawdao-omni-candidate-test");
        let hit = base.join("a/llama-omni-server");
        let _ = std::fs::create_dir_all(&hit.parent().unwrap());
        std::fs::write(&hit, b"stub").unwrap();
        let miss = base.join("b/llama-omni-server");
        let found = first_existing_candidate(vec![miss, hit.clone()]);
        assert_eq!(found, Some(hit));
        let _ = std::fs::remove_dir_all(&base);
    }

    // ── plan 197 §34（启动加速）──

    #[test]
    fn 空闲保活时长可配置且非法值回落默认() {
        assert_eq!(idle_timeout_secs_from(None), DEFAULT_IDLE_TIMEOUT_SECS);
        assert_eq!(idle_timeout_secs_from(Some("0")), 0); // 0 = 关闭空闲释放
        assert_eq!(idle_timeout_secs_from(Some(" 600 ")), 600);
        assert_eq!(idle_timeout_secs_from(Some("abc")), DEFAULT_IDLE_TIMEOUT_SECS);
        assert_eq!(idle_timeout_secs_from(Some("")), DEFAULT_IDLE_TIMEOUT_SECS);
    }

    #[test]
    fn 空闲停止只在代次未被顶掉时生效() {
        // 排程后没有任何 start/release/stop ⇒ 代次不变 ⇒ 允许释放。
        assert!(should_idle_stop(3, 3));
        // 期间用户又点了一次 🎙（代次 +1）⇒ 不得杀进程。
        assert!(!should_idle_stop(3, 4));
    }

    #[test]
    fn 启动失败时把日志尾部带给用户() {
        let text = "line1\n\nline2\nline3\nline4\n";
        assert_eq!(tail_lines(text, 2), "line3 | line4");
        assert_eq!(tail_lines("", 3), "");
        // 行数不足时全部给出，不越界。
        assert_eq!(tail_lines("only", 5), "only");
    }

    #[test]
    fn 启动探测间隔比旧口径更密且上限不变() {
        // 旧：500ms × 120 = 60s；新：100ms 一轮、总时长仍为 60s。
        assert_eq!(START_POLL_INTERVAL_MS, 100);
        assert_eq!(START_MAX_WAIT_SECS * 1000 / START_POLL_INTERVAL_MS, 600);
    }
}
