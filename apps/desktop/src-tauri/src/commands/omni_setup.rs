//! commands/omni_setup.rs —— 端侧 MiniCPM-o 4.5 的**硬件探测 + 一键流式下载器**。
//!
//! [DESKTOP-ONLY] plan 197 §18.2.2 ①③④：
//! - ① 硬件能力探测（OS / arch / Rosetta / 统一内存 / NVIDIA 显存 / 可用磁盘），
//!   前端用 `shared/model-hardware-gate.ts` 的纯函数矩阵做门禁判定；
//! - ③ 流式进度 + sha256 校验 + Range 断点续传 + 持久化状态 + 可取消的下载器；
//!   模型走 `hf-mirror.com`（国内可达，A0 实测），失败回退 `huggingface.co`。
//!
//! ⭐ 为什么下载器在 Rust 而不是 Bun sidecar（§18.2.1 取证）：
//!   `proxy_http_request` 返回整包 body，不适合 GB 级；本模块参照 `updater.rs`
//!   的分块回调 + `emit` 进度事件模式，零第三方下载依赖。

use futures_util::StreamExt;
use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use super::omni_voice::REQUIRED_MODEL_FILES;

/// 主下载源（hf-mirror，A0 实测可达）。
const MODEL_BASE_PRIMARY: &str = "https://hf-mirror.com/openbmb/MiniCPM-o-4_5-gguf/resolve/main";
/// 备用下载源。
const MODEL_BASE_FALLBACK: &str = "https://huggingface.co/openbmb/MiniCPM-o-4_5-gguf/resolve/main";
/// 官方 HF API（读取权威 LFS sha256，不硬编码哈希值，§1）。
const MODEL_TREE_API: &str = "https://hf-mirror.com/api/models/openbmb/MiniCPM-o-4_5-gguf/tree/main?recursive=true&expand=true";

/// 进度事件名（与 `updater.rs` 的 `app-update://progress` 同风格）。
pub const EVT_PROGRESS: &str = "omni-download://progress";
pub const EVT_DONE: &str = "omni-download://done";
pub const EVT_ERROR: &str = "omni-download://error";

/// 每个模型文件的预期字节数（A0 实测官方 GGUF 全套）。
pub const MODEL_ASSET_SIZES: &[(&str, u64)] = &[
    ("MiniCPM-o-4_5-Q4_K_M.gguf", 5_026_714_400),
    ("audio/MiniCPM-o-4_5-audio-F16.gguf", 660_167_904),
    ("tts/MiniCPM-o-4_5-tts-F16.gguf", 1_157_244_416),
    ("tts/MiniCPM-o-4_5-projector-F16.gguf", 14_948_640),
    ("token2wav-gguf/encoder.gguf", 151_339_008),
    ("token2wav-gguf/flow_extra.gguf", 13_663_328),
    ("token2wav-gguf/flow_matching.gguf", 458_250_240),
    ("token2wav-gguf/hifigan2.gguf", 83_242_816),
    ("token2wav-gguf/prompt_cache.gguf", 211_613_152),
    ("vision/MiniCPM-o-4_5-vision-F16.gguf", 1_095_113_184),
];

/// 模型套件总字节数（用于 UI 显示体积与百分比）。
pub const TOTAL_MODEL_BYTES: u64 = {
    let mut total = 0u64;
    let mut i = 0;
    while i < MODEL_ASSET_SIZES.len() {
        total += MODEL_ASSET_SIZES[i].1;
        i += 1;
    }
    total
};

static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

/// 硬件能力快照（单位 GB，未知字段为 `None`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmniHardwareCapabilities {
    pub platform: String,
    pub arch: String,
    pub rosetta: bool,
    pub unified_memory_gb: Option<f64>,
    pub nvidia_vram_gb: Option<f64>,
    pub available_disk_gb: Option<f64>,
}

/// 下载进度快照（供 UI 状态恢复与轮询）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmniDownloadStatus {
    pub downloading: bool,
    pub installed: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub current_file: Option<String>,
    pub completed_files: usize,
    pub total_files: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    file: String,
    file_index: usize,
    files_total: usize,
    downloaded_bytes: u64,
    total_bytes: u64,
    percent: f64,
}

fn sysctl_str(key: &str) -> Option<String> {
    let out = Command::new("sysctl").args(["-n", key]).output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!s.is_empty()).then_some(s)
}

/// Unix `statvfs` 取指定目录所在文件系统的可用字节数。
#[cfg(unix)]
fn available_disk_bytes(path: &Path) -> Option<u64> {
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    let cpath = std::ffi::CString::new(path.to_string_lossy().as_bytes()).ok()?;
    if unsafe { libc::statvfs(cpath.as_ptr(), &mut st) } != 0 {
        return None;
    }
    Some(u64::from(st.f_bavail).saturating_mul(u64::from(st.f_frsize)))
}

#[cfg(not(unix))]
fn available_disk_bytes(_path: &Path) -> Option<u64> {
    None
}

fn nvidia_vram_gb() -> Option<f64> {
    let out = Command::new("nvidia-smi")
        .args([
            "--query-gpu=memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .ok()?;
    let first = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    let mib: f64 = first.parse().ok()?;
    Some(mib / 1024.0)
}

/// 探测本机硬件能力（纯读取，无副作用）。
pub fn probe_hardware(data_dir: &Path) -> OmniHardwareCapabilities {
    let os = std::env::consts::OS.to_string();
    let raw_arch = std::env::consts::ARCH;
    let arch = match raw_arch {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => other,
    }
    .to_string();

    let (rosetta, unified_memory_gb) = if os == "macos" {
        let translated = sysctl_str("sysctl.proc_translated").as_deref() == Some("1");
        let mem = sysctl_str("hw.memsize")
            .and_then(|s| s.parse::<u64>().ok())
            .map(|bytes| bytes as f64 / (1024.0 * 1024.0 * 1024.0));
        (translated, mem)
    } else {
        (false, None)
    };

    OmniHardwareCapabilities {
        platform: os,
        arch,
        rosetta,
        unified_memory_gb,
        nvidia_vram_gb: nvidia_vram_gb(),
        available_disk_gb: available_disk_bytes(data_dir)
            .map(|b| b as f64 / (1024.0 * 1024.0 * 1024.0)),
    }
}

#[tauri::command]
pub fn omni_hardware_probe(app: AppHandle) -> OmniHardwareCapabilities {
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir());
    probe_hardware(&data_dir)
}

fn models_dir(app: &AppHandle) -> PathBuf {
    std::env::var("CLAWDAO_OMNI_MODELS")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            app.path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("models/minicpm-o-4-5-gguf")
        })
}

#[cfg(test)]
fn sha256_hex(bytes: &[u8]) -> String {
    use ring::digest::{digest, SHA256};
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let sum = digest(&SHA256, bytes);
    let mut out = String::with_capacity(64);
    for b in sum.as_ref() {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("打开文件失败：{e}"))?;
    let mut buf = [0u8; 1024 * 1024];
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("读取文件失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for b in hasher.finish().as_ref() {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    Ok(out)
}

/// 从官方 HF API 获取每个 GGUF 文件的权威 LFS sha256（失败返回空表，不阻断安装）。
async fn fetch_official_sha256() -> std::collections::HashMap<String, String> {
    let Ok(resp) = reqwest::get(MODEL_TREE_API).await else {
        return std::collections::HashMap::new();
    };
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return std::collections::HashMap::new();
    };
    let Some(items) = json.as_array() else {
        return std::collections::HashMap::new();
    };
    let mut map = std::collections::HashMap::new();
    for item in items {
        if let (Some(path), Some(hash)) = (
            item.get("path").and_then(|v| v.as_str()),
            item.get("lfs")
                .and_then(|l| l.get("sha256"))
                .and_then(|v| v.as_str()),
        ) {
            map.insert(path.to_string(), hash.to_string());
        }
    }
    map
}

pub(crate) fn is_installed(dir: &Path) -> bool {
    REQUIRED_MODEL_FILES.iter().all(|f| {
        let p = dir.join(f);
        std::fs::metadata(&p).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
    })
}

/// 前 `before_index` 个文件的已完成字节数（用于单文件进度计算，避免重复计入当前 `.part`）。
fn completed_bytes_before(dir: &Path, before_index: usize) -> u64 {
    MODEL_ASSET_SIZES
        .iter()
        .take(before_index)
        .map(|(rel, expected)| {
            if dir.join(rel).metadata().map(|m| m.len() >= *expected).unwrap_or(false) {
                *expected
            } else {
                dir.join(format!("{rel}.part"))
                    .metadata()
                    .map(|m| m.len().min(*expected))
                    .unwrap_or(0)
            }
        })
        .sum()
}

fn completed_bytes(dir: &Path) -> (usize, u64) {
    let mut files = 0;
    let mut bytes = 0;
    for (rel, expected) in MODEL_ASSET_SIZES {
        let final_path = dir.join(rel);
        if let Ok(m) = std::fs::metadata(&final_path) {
            if m.len() >= *expected {
                files += 1;
                bytes += *expected;
                continue;
            }
        }
        if let Ok(m) = std::fs::metadata(dir.join(format!("{rel}.part"))) {
            bytes += m.len().min(*expected);
        }
    }
    (files, bytes)
}

#[tauri::command]
pub fn omni_download_status(app: AppHandle) -> OmniDownloadStatus {
    let dir = models_dir(&app);
    let installed = is_installed(&dir);
    let (completed_files, downloaded_bytes) = if installed {
        (MODEL_ASSET_SIZES.len(), TOTAL_MODEL_BYTES)
    } else {
        completed_bytes(&dir)
    };
    OmniDownloadStatus {
        downloading: DOWNLOADING.load(Ordering::Relaxed),
        installed,
        downloaded_bytes,
        total_bytes: TOTAL_MODEL_BYTES,
        percent: if TOTAL_MODEL_BYTES == 0 {
            0.0
        } else {
            (downloaded_bytes as f64 / TOTAL_MODEL_BYTES as f64 * 100.0).min(100.0)
        },
        current_file: None,
        completed_files,
        total_files: MODEL_ASSET_SIZES.len(),
        error: None,
    }
}

#[tauri::command]
pub fn omni_download_cancel() -> bool {
    if DOWNLOADING.load(Ordering::Relaxed) {
        CANCEL_REQUESTED.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

async fn download_one(
    client: &reqwest::Client,
    base: &str,
    dir: &Path,
    rel: &str,
    expected: u64,
    official_sha: Option<&str>,
    app: &AppHandle,
    file_index: usize,
    completed_before: u64,
) -> Result<(), String> {
    let dest = dir.join(rel);
    let part = dir.join(format!("{rel}.part"));
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建模型目录失败：{e}"))?;
    }
    if std::fs::metadata(&dest).map(|m| m.len() >= expected).unwrap_or(false) {
        return Ok(());
    }

    let mut resume_from = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if resume_from >= expected {
        resume_from = 0;
        let _ = std::fs::remove_file(&part);
    }

    let url = format!("{base}/{rel}");
    let mut req = client.get(&url).timeout(Duration::from_secs(1800));
    if resume_from > 0 {
        req = req.header("Range", format!("bytes={resume_from}-"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("连接下载源失败（{url}）：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败 HTTP {}（{url}）", resp.status()));
    }
    let appending = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT && resume_from > 0;
    let content_len = resp.content_length();
    let mut file = if appending {
        let mut f = OpenOptions::new()
            .append(true)
            .open(&part)
            .map_err(|e| format!("打开断点文件失败：{e}"))?;
        f.seek(SeekFrom::End(0))
            .map_err(|e| format!("定位断点失败：{e}"))?;
        f
    } else {
        resume_from = 0;
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&part)
            .map_err(|e| format!("创建下载文件失败：{e}"))?
    };

    let mut stream = resp.bytes_stream();
    let mut written = resume_from;
    let mut last_emit = Instant::now();
    while let Some(chunk) = stream.next().await {
        if CANCEL_REQUESTED.load(Ordering::Relaxed) {
            return Err("下载已取消（已保留分片，下次可断点续传）".to_string());
        }
        let chunk = chunk.map_err(|e| format!("下载中断：{e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("写入文件失败：{e}"))?;
        written += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(200) {
            last_emit = Instant::now();
            let total_done = completed_before + written.min(expected);
            let _ = app.emit(
                EVT_PROGRESS,
                ProgressEvent {
                    file: rel.to_string(),
                    file_index,
                    files_total: MODEL_ASSET_SIZES.len(),
                    downloaded_bytes: total_done,
                    total_bytes: TOTAL_MODEL_BYTES,
                    percent: (total_done as f64 / TOTAL_MODEL_BYTES as f64 * 100.0).min(100.0),
                },
            );
        }
    }
    file.flush().map_err(|e| format!("刷新文件失败：{e}"))?;
    drop(file);

    // 长度校验（防截断导致后续 GGUF 加载崩溃）。
    let actual = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if content_len.is_some_and(|len| actual < resume_from.saturating_add(len)) {
        return Err(format!("{rel} 下载不完整（{} / {} 字节）", actual, expected));
    }
    // sha256 校验：官方 LFS 哈希优先；无权威值时计算并落盘 `.sha256` 清单供后续核对。
    if let Some(expected_sha) = official_sha {
        let got = sha256_file(&part)?;
        if !got.eq_ignore_ascii_case(expected_sha) {
            let _ = std::fs::remove_file(&part);
            return Err(format!("{rel} sha256 校验不通过，已删除损坏分片"));
        }
    } else {
        let got = sha256_file(&part)?;
        let _ = std::fs::write(dir.join(format!("{rel}.sha256")), got);
    }
    std::fs::rename(&part, &dest).map_err(|e| format!("完成文件落盘失败：{e}"))?;
    Ok(())
}

async fn run_download(app: AppHandle, dir: PathBuf) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("构建 HTTP 客户端失败：{e}"))?;
    let official_sha = fetch_official_sha256().await;
    for (idx, (rel, expected)) in MODEL_ASSET_SIZES.iter().enumerate() {
        if CANCEL_REQUESTED.load(Ordering::Relaxed) {
            return Err("下载已取消（已保留分片，下次可断点续传）".to_string());
        }
        let sha = official_sha.get(*rel).map(|s| s.as_str());
        let completed_before = completed_bytes_before(&dir, idx);
        if let Err(e) = download_one(
            &client,
            MODEL_BASE_PRIMARY,
            &dir,
            rel,
            *expected,
            sha,
            &app,
            idx,
            completed_before,
        )
        .await
        {
            // 主源失败 ⇒ 退到备用源重试一次（保留 .part 断点）。
            if CANCEL_REQUESTED.load(Ordering::Relaxed) {
                return Err(e);
            }
            download_one(
                &client,
                MODEL_BASE_FALLBACK,
                &dir,
                rel,
                *expected,
                sha,
                &app,
                idx,
                completed_before,
            )
            .await?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn omni_download_start(app: AppHandle) -> Result<OmniDownloadStatus, String> {
    if !DOWNLOADING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok() {
        return Err("已有下载任务正在进行".to_string());
    }
    CANCEL_REQUESTED.store(false, Ordering::Relaxed);
    let dir = models_dir(&app);
    let app_for_task = app.clone();
    let status = omni_download_status(app.clone());
    if status.installed {
        DOWNLOADING.store(false, Ordering::Release);
        return Ok(status);
    }
    tauri::async_runtime::spawn(async move {
        let result = run_download(app_for_task.clone(), dir).await;
        DOWNLOADING.store(false, Ordering::Release);
        let cancelled = CANCEL_REQUESTED.swap(false, Ordering::Relaxed);
        match result {
            Ok(()) => {
                let _ = app_for_task.emit(EVT_DONE, "MiniCPM-o 4.5 端侧语音模型已安装完成");
            }
            Err(e) => {
                let msg = if cancelled { e } else { format!("模型下载失败：{e}") };
                let _ = app_for_task.emit(EVT_ERROR, msg);
            }
        }
    });
    Ok(omni_download_status(app))
}

/// 云端备选通道配置（默认关闭；API Key 仅落本机配置文件，不进代码仓库）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmniCloudConfig {
    pub enabled: bool,
    pub api_key: String,
}

fn cloud_config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("config/omni-cloud.json")
}

#[tauri::command]
pub fn omni_cloud_config_get(app: AppHandle) -> OmniCloudConfig {
    let path = cloud_config_path(&app);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return OmniCloudConfig {
            enabled: false,
            api_key: String::new(),
        };
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return OmniCloudConfig {
            enabled: false,
            api_key: String::new(),
        };
    };
    OmniCloudConfig {
        enabled: value.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
        api_key: value.get("apiKey").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    }
}

#[tauri::command]
pub fn omni_cloud_config_set(app: AppHandle, enabled: bool, api_key: String) -> Result<(), String> {
    let path = cloud_config_path(&app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let payload = serde_json::json!({ "enabled": enabled, "apiKey": api_key.trim() });
    std::fs::write(&path, payload.to_string()).map_err(|e| format!("保存配置失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 资产清单与必需文件一一对应且总字节合理() {
        assert_eq!(MODEL_ASSET_SIZES.len(), REQUIRED_MODEL_FILES.len());
        for ((rel, size), required) in MODEL_ASSET_SIZES.iter().zip(REQUIRED_MODEL_FILES.iter()) {
            assert_eq!(rel, required);
            assert!(*size > 0);
        }
        // Q4_K_M 全套约 8.3 GB，下限 8 GB、上限 9 GB（防清单被误删文件）。
        assert!(TOTAL_MODEL_BYTES > 8_000_000_000);
        assert!(TOTAL_MODEL_BYTES < 9_000_000_000);
    }

    #[test]
    fn sha256_hex_与标准向量一致() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn 空目录的进度为零且未安装() {
        let dir = std::env::temp_dir().join("clawdao-omni-status-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!is_installed(&dir));
        assert_eq!(completed_bytes(&dir), (0, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
