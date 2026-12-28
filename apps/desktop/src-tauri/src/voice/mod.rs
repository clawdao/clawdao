//! Wake Word Detection Engine (v1.0.5)
//!
//! Architecture:
//! - Audio capture via cpal (16kHz, mono, f32)
//! - VAD gate (volume-based fallback when ONNX model unavailable)
//! - ONNX inference via tract-onnx (when models present)
//! - Event emission via Tauri

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use tauri::Emitter;

pub mod detector;
pub mod feature;

use detector::KeywordDetector;
use feature::{AudioFeatureExtractor, MelConfig};

/// Audio configuration
const SAMPLE_RATE: u32 = 16000;
const CHUNK_DURATION_MS: usize = 80;
const CHUNK_SAMPLES: usize = SAMPLE_RATE as usize * CHUNK_DURATION_MS / 1000; // 1280

/// Wake word detection event payload
#[derive(Clone, serde::Serialize)]
pub struct WakeWordEvent {
    pub keyword_id: String,
    pub confidence: f32,
    pub timestamp: u64,
}

// ─── Voice Session State (v2.2) ───

/// Session state constants for AtomicU8 storage.
/// 0=Inactive, 1=Active, 2=Sleeping
pub const VOICE_SESSION_INACTIVE: u8 = 0;
#[allow(dead_code)]
pub const VOICE_SESSION_ACTIVE: u8 = 1;
pub const VOICE_SESSION_SLEEPING: u8 = 2;

/// Session-changed event payload
#[derive(Clone, serde::Serialize)]
pub struct VoiceSessionEvent {
    pub state: u8,
    pub source: String,
    pub timestamp: u64,
}

/// Gate: should a wake-word-detected event be emitted given the current session state?
pub fn should_emit_wake_event(session_state: u8) -> bool {
    session_state == VOICE_SESSION_SLEEPING
}

/// Service state
pub struct WakeWordService {
    is_listening: Arc<AtomicBool>,
    audio_buffer: Arc<Mutex<Vec<f32>>>,
    /// Optional ONNX-based detector.
    ///
    /// ⭐ v1.0.37 / plan 152 —— `None` 不再意味着「退化到音量门限仿真」，
    /// 而是「**唤醒词不可用**」：`start_listening` 会直接报错，不打开麦克风。
    detector: Option<KeywordDetector>,
    /// Cooldown between detections
    last_detection: Arc<Mutex<Instant>>,
    cooldown: Duration,
    /// App handle for emitting events
    app_handle: Arc<Mutex<Option<tauri::AppHandle>>>,
    /// Voice session state (Inactive=0, Active=1, Sleeping=2)
    session_state: Arc<AtomicU8>,
    /// Voice session source ("stage" | "overlay")
    session_source: Arc<Mutex<String>>,
    /// User-configured wake word text (simulation mode uses this as keyword_id)
    wake_word_text: Arc<Mutex<String>>,
}

impl WakeWordService {
    pub fn new(model_dir: Option<&Path>) -> Result<Self, String> {
        let detector = if let Some(dir) = model_dir {
            KeywordDetector::load_from_dir(dir).ok()
        } else {
            None
        };

        if detector.is_none() {
            log::info!("[WakeWord] No ONNX models found — running in simulation mode (volume gate)");
        }

        Ok(Self {
            is_listening: Arc::new(AtomicBool::new(false)),
            audio_buffer: Arc::new(Mutex::new(Vec::with_capacity(SAMPLE_RATE as usize * 2))),
            detector,
            last_detection: Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10))),
            cooldown: Duration::from_secs(2),
            app_handle: Arc::new(Mutex::new(None)),
            session_state: Arc::new(AtomicU8::new(VOICE_SESSION_INACTIVE)),
            session_source: Arc::new(Mutex::new("stage".to_string())),
            wake_word_text: Arc::new(Mutex::new(String::new())),
        })
    }

    pub fn set_app_handle(&self, handle: tauri::AppHandle) {
        if let Ok(mut guard) = self.app_handle.lock() {
            *guard = Some(handle);
        } else {
            log::error!("[WakeWord] Failed to lock app_handle mutex in set_app_handle");
        }
    }

    pub fn start_listening(&self) -> Result<(), String> {
        // ⭐⭐ v1.0.37 / plan 152 —— 唤醒词必须有**真实的关键词模型**。
        //
        // 旧行为：没有模型时进入「仿真模式」= **音量门限**
        //   （RMS > 0.015 ≈ -36dBFS 就算「唤醒」）
        //   ⇒ ① 麦克风被**永久**打开（用户报「话筒是关闭状态，仍然能在录制」）；
        //      ② 环境里任何一点声音（甚至呼吸声）都会触发一轮完整语音会话
        //      ⇒ 自动录音 → 自动转写 → 自动发送 ⇒ 「后台一直有一个声音在执行」。
        //
        // 而 `KeywordDetector::detect` 至今仍是 TODO 桩、模型目录 ClawDao 也从不
        // 下载 ⇒ 唤醒词**永远**是仿真模式 ⇒ 上面那条链路永远成立。
        //
        // ⇒ 现在：**没有模型就不启动**（如实报错），麦克风不会被打开。
        let Some(detector) = self.detector.as_ref() else {
            return Err(
                "唤醒词模型未安装，无法启用唤醒词监听（麦克风不会被打开）。请改用麦克风按钮手动说话。"
                    .to_string(),
            );
        };
        let _ = detector;

        if self.is_listening.load(Ordering::SeqCst) {
            return Ok(());
        }

        let host = cpal::default_host();
        let device = host
            .default_input_device()
            .ok_or_else(|| {
                "No default input device found. Please ensure a microphone is connected and the app has microphone permission (macOS: System Settings → Privacy & Security → Microphone).".to_string()
            })?;
        let config = device
            .default_input_config()
            .map_err(|e| {
                let msg = format!("{}", e);
                // Provide actionable guidance for known error patterns
                if msg.contains("coreaudio") || msg.contains("CoreAudio") {
                    format!(
                        "Microphone access failed: {}. This may be due to missing microphone permissions. Please check: macOS System Settings → Privacy & Security → Microphone → enable this app.",
                        msg
                    )
                } else {
                    format!("Microphone configuration error: {}", msg)
                }
            })?;

        log::info!(
            "[WakeWord] Using input device: {} @ {:?}",
            device.name().unwrap_or_default(),
            config
        );

        let buffer = self.audio_buffer.clone();

        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => build_stream(&device, &config.into(), buffer.clone()),
            cpal::SampleFormat::I16 => {
                build_stream_i16(&device, &config.into(), buffer.clone())
            }
            cpal::SampleFormat::U16 => {
                build_stream_u16(&device, &config.into(), buffer.clone())
            }
            _ => Err(format!("Unsupported sample format: {:?}", config.sample_format())),
        }?;

        stream.play().map_err(|e| format!("Failed to play stream: {}", e))?;
        self.is_listening.store(true, Ordering::SeqCst);

        // Spawn inference thread
        let service_ref = WakeWordServiceRef {
            is_listening: self.is_listening.clone(),
            audio_buffer: buffer,
            detector: self.detector.clone(),
            last_detection: self.last_detection.clone(),
            cooldown: self.cooldown,
            app_handle: self.app_handle.clone(),
            session_state: self.session_state.clone(),
            session_source: self.session_source.clone(),
            wake_word_text: self.wake_word_text.clone(),
        };

        thread::spawn(move || inference_loop(service_ref));

        // Keep stream alive — intentionally leaked as it must survive until stop_listening
        // or process exit. The stream is stopped when is_listening becomes false.
        Box::leak(Box::new(stream));

        Ok(())
    }

    pub fn stop_listening(&self) {
        self.is_listening.store(false, Ordering::SeqCst);
        log::info!("[WakeWord] Stopped listening");
    }

    pub fn is_listening(&self) -> bool {
        self.is_listening.load(Ordering::SeqCst)
    }

    /// Update wake word text (used as keyword_id in events)
    pub fn set_wake_word_text(&self, text: &str) {
        if let Ok(mut guard) = self.wake_word_text.lock() {
            *guard = text.to_string();
            log::info!("[WakeWord] Wake word text set to: '{}'", text);
        } else {
            log::error!("[WakeWord] Failed to lock wake_word_text mutex");
        }
    }

    // ─── Voice session state ───

    pub fn get_session_state(&self) -> u8 {
        self.session_state.load(Ordering::SeqCst)
    }

    pub fn get_session_source(&self) -> String {
        self.session_source.lock().map(|g| g.clone()).unwrap_or_else(|_| "stage".to_string())
    }

    pub fn set_session_state(&self, new_state: u8, source: &str) {
        let old = self.session_state.swap(new_state, Ordering::SeqCst);
        // Track which source owns the current state
        if let Ok(mut src) = self.session_source.lock() {
            *src = source.to_string();
        }
        if old != new_state {
            log::info!("[VoiceSession] state {} -> {} (source: {})", old, new_state, source);
            if let Ok(handle_guard) = self.app_handle.lock() {
                if let Some(ref handle) = *handle_guard {
                    let _ = handle.emit(
                        "voice:session-changed",
                        VoiceSessionEvent {
                            state: new_state,
                            source: source.to_string(),
                            timestamp: std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_millis() as u64,
                        },
                    );
                }
            }
        }
    }
}

/// Cloneable reference for the inference thread
#[derive(Clone)]
struct WakeWordServiceRef {
    is_listening: Arc<AtomicBool>,
    audio_buffer: Arc<Mutex<Vec<f32>>>,
    detector: Option<KeywordDetector>,
    last_detection: Arc<Mutex<Instant>>,
    cooldown: Duration,
    app_handle: Arc<Mutex<Option<tauri::AppHandle>>>,
    session_state: Arc<AtomicU8>,
    #[allow(dead_code)]
    session_source: Arc<Mutex<String>>,
    // ⭐ v1.0.37 / plan 152 —— 旧的音量门限仿真分支删除后，
    //   `wake_word_text` 在推理循环里不再被读取 ⇒ 标记为预留字段。
    #[allow(dead_code)]
    wake_word_text: Arc<Mutex<String>>,
}

fn inference_loop(service: WakeWordServiceRef) {
    let mut feature_extractor = AudioFeatureExtractor::new(MelConfig::default());
    let mut log_counter = 0u32;

    while service.is_listening.load(Ordering::SeqCst) {
        // Read a chunk from buffer
        let chunk = {
            let mut buf = service.audio_buffer.lock().unwrap();
            if buf.len() < CHUNK_SAMPLES {
                drop(buf);
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            let chunk: Vec<f32> = buf.drain(..CHUNK_SAMPLES).collect();
            chunk
        };

        // Compute RMS volume
        let rms = compute_rms(&chunk);

        // Periodic debug log (every ~5 seconds) to show mic is alive
        log_counter += 1;
        if log_counter % 600 == 0 {
            log::info!("[WakeWord] Mic alive — RMS {:.4}, session_state {}",
                rms, service.session_state.load(Ordering::SeqCst));
        }

        // Check cooldown
        let last = *service.last_detection.lock().unwrap();
        if last.elapsed() < service.cooldown {
            continue;
        }

        // ⭐ v1.0.37 / plan 152 —— **只走真实关键词模型**。
        //   旧的「仿真模式」（音量门限）已删除：它让麦克风常驻打开，
        //   且环境噪音就能触发一轮完整语音会话（用户 2026-11-26 报）。
        //   `start_listening` 已在无模型时直接报错 ⇒ 这里到不了「无模型」分支。
        if let Some(ref detector) = service.detector {
            let features = feature_extractor.process(&chunk);
            if let Some(keywords) = detector.detect(&features) {
                for (keyword_id, confidence) in keywords {
                    emit_wake_event(&service, keyword_id, confidence);
                }
            }
        } else {
            log::info!("[WakeWord] No keyword model — inference loop exiting");
            break;
        }
    }

    log::info!("[WakeWord] inference_loop exited");
}

fn emit_wake_event(service: &WakeWordServiceRef, keyword_id: String, confidence: f32) {
    // Gate: only emit wake word events when session state is Sleeping
    let session_state = service.session_state.load(Ordering::SeqCst);
    if !should_emit_wake_event(session_state) {
        log::info!("[WakeWord] Event blocked — session_state={} (need SLEEPING={})", session_state, VOICE_SESSION_SLEEPING);
        return;
    }

    *service.last_detection.lock().unwrap() = Instant::now();

    log::info!(
        "[WakeWord] Detected '{}' with confidence {:.3}",
        keyword_id,
        confidence
    );

    if let Ok(handle_guard) = service.app_handle.lock() {
        if let Some(ref handle) = *handle_guard {
            let _ = handle.emit(
                "voice:wake-word-detected",
                WakeWordEvent {
                    keyword_id,
                    confidence,
                    timestamp: std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64,
                },
            );
        }
    }
}

fn compute_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = samples.iter().map(|s| s * s).sum();
    (sum_sq / samples.len() as f32).sqrt()
}

// ─── Stream builders ───

fn build_stream(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    buffer: Arc<Mutex<Vec<f32>>>,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let sample_rate = config.sample_rate.0;

    device
        .build_input_stream(
            config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                let mono = if channels == 1 && sample_rate == SAMPLE_RATE {
                    data.to_vec()
                } else {
                    convert_to_mono(data, channels, sample_rate)
                };
                buffer.lock().unwrap().extend_from_slice(&mono);
            },
            |err| log::error!("[WakeWord] Audio stream error: {}", err),
            None,
        )
        .map_err(|e| format!("Build stream failed: {}", e))
}

fn build_stream_i16(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    buffer: Arc<Mutex<Vec<f32>>>,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let sample_rate = config.sample_rate.0;

    device
        .build_input_stream(
            config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                let f32_data: Vec<f32> = data.iter().map(|&s| s as f32 / i16::MAX as f32).collect();
                let mono = if channels == 1 && sample_rate == SAMPLE_RATE {
                    f32_data
                } else {
                    convert_to_mono(&f32_data, channels, sample_rate)
                };
                buffer.lock().unwrap().extend_from_slice(&mono);
            },
            |err| log::error!("[WakeWord] Audio stream error: {}", err),
            None,
        )
        .map_err(|e| format!("Build stream failed: {}", e))
}

fn build_stream_u16(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    buffer: Arc<Mutex<Vec<f32>>>,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let sample_rate = config.sample_rate.0;

    device
        .build_input_stream(
            config,
            move |data: &[u16], _: &cpal::InputCallbackInfo| {
                let f32_data: Vec<f32> = data.iter().map(|&s| (s as f32 / u16::MAX as f32) * 2.0 - 1.0).collect();
                let mono = if channels == 1 && sample_rate == SAMPLE_RATE {
                    f32_data
                } else {
                    convert_to_mono(&f32_data, channels, sample_rate)
                };
                buffer.lock().unwrap().extend_from_slice(&mono);
            },
            |err| log::error!("[WakeWord] Audio stream error: {}", err),
            None,
        )
        .map_err(|e| format!("Build stream failed: {}", e))
}

fn convert_to_mono(input: &[f32], channels: usize, sample_rate: u32) -> Vec<f32> {
    if channels == 0 {
        return input.to_vec();
    }
    // Average channels
    let frame_count = input.len() / channels;
    let mut mono = Vec::with_capacity(frame_count);
    for i in 0..frame_count {
        let mut sum = 0.0;
        for ch in 0..channels {
            sum += input[i * channels + ch];
        }
        mono.push(sum / channels as f32);
    }
    // Simple resample if needed (nearest neighbor for now)
    if sample_rate != SAMPLE_RATE {
        resample_nearest(&mono, sample_rate, SAMPLE_RATE)
    } else {
        mono
    }
}

fn resample_nearest(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate {
        return input.to_vec();
    }
    let ratio = to_rate as f64 / from_rate as f64;
    let new_len = (input.len() as f64 * ratio) as usize;
    let mut output = Vec::with_capacity(new_len);
    for i in 0..new_len {
        let src_idx = (i as f64 / ratio) as usize;
        output.push(input[src_idx.min(input.len() - 1)]);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_session_state_constants() {
        assert_eq!(VOICE_SESSION_INACTIVE, 0);
        assert_eq!(VOICE_SESSION_ACTIVE, 1);
        assert_eq!(VOICE_SESSION_SLEEPING, 2);
    }

    #[test]
    fn test_should_emit_wake_event_inactive() {
        assert!(!should_emit_wake_event(VOICE_SESSION_INACTIVE));
    }

    #[test]
    fn test_should_emit_wake_event_active() {
        assert!(!should_emit_wake_event(VOICE_SESSION_ACTIVE));
    }

    #[test]
    fn test_should_emit_wake_event_sleeping() {
        assert!(should_emit_wake_event(VOICE_SESSION_SLEEPING));
    }

    #[test]
    fn test_should_emit_wake_event_invalid() {
        // Unknown state values should not emit
        assert!(!should_emit_wake_event(255));
        assert!(!should_emit_wake_event(3));
    }

    #[test]
    fn test_atomic_u8_initial_value() {
        let atomic = AtomicU8::new(VOICE_SESSION_INACTIVE);
        assert_eq!(atomic.load(Ordering::SeqCst), 0);
    }

    /// ⭐ v1.0.37 / plan 152 —— **没有真实关键词模型 ⇒ 拒绝启动**。
    ///
    /// 旧行为：进入「仿真模式」（音量门限）⇒ ① 麦克风被**永久**打开
    ///   （用户报「话筒是关闭状态，仍然能在录制和翻译声音」）；
    ///   ② 任何超过 -36dBFS 的声音都算「唤醒」⇒ 自动开启一轮语音会话。
    #[test]
    fn test_start_listening_without_model_is_refused() {
        let service = WakeWordService::new(None).expect("service should build");
        let err = service
            .start_listening()
            .expect_err("must refuse to start without a keyword model");
        assert!(
            err.contains("唤醒词模型未安装"),
            "unexpected error message: {}",
            err
        );
        // ⭐ 拒绝 ⇒ 绝不能处于「正在监听」状态（否则麦克风会被打开）。
        assert!(!service.is_listening());
    }

    #[test]
    fn test_atomic_u8_thread_safety() {
        use std::thread;
        let atomic = Arc::new(AtomicU8::new(VOICE_SESSION_INACTIVE));
        let mut handles = vec![];

        for i in 0..4 {
            let a = atomic.clone();
            handles.push(thread::spawn(move || {
                let val = if i % 2 == 0 { VOICE_SESSION_ACTIVE } else { VOICE_SESSION_SLEEPING };
                a.store(val, Ordering::SeqCst);
                a.load(Ordering::SeqCst);
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        // After all threads, the value should be one of the valid states
        let final_val = atomic.load(Ordering::SeqCst);
        assert!(final_val == VOICE_SESSION_INACTIVE
            || final_val == VOICE_SESSION_ACTIVE
            || final_val == VOICE_SESSION_SLEEPING,
            "final state {} is not a valid session state", final_val);
    }
}
