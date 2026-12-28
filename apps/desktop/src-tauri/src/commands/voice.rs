//! Voice wake word IPC commands

use tauri::State;

#[tauri::command]
pub fn voice_start_wake_word_listening(
    state: State<'_, crate::AppState>,
) -> Result<(), String> {
    state.wake_word.start_listening()
}

#[tauri::command]
pub fn voice_stop_wake_word_listening(
    state: State<'_, crate::AppState>,
) -> Result<(), String> {
    state.wake_word.stop_listening();
    Ok(())
}

#[tauri::command]
pub fn voice_is_wake_word_listening(
    state: State<'_, crate::AppState>,
) -> Result<bool, String> {
    Ok(state.wake_word.is_listening())
}

#[tauri::command]
pub fn voice_load_keyword_model(
    _state: State<'_, crate::AppState>,
    _keyword_id: String,
    _model_path: String,
) -> Result<(), String> {
    // Note: WakeWordService needs interior mutability for this
    // For now, return not implemented
    Err("Runtime keyword model loading not yet implemented".to_string())
}

#[tauri::command]
pub fn voice_set_wake_word_threshold(
    _state: State<'_, crate::AppState>,
    threshold: f32,
) -> Result<(), String> {
    // ⭐ v1.0.37 / plan 152 —— **不再有效果**。
    //
    // 旧的「音量门限」触发（仿真模式）已删除：它让麦克风被永久打开，
    // 且环境里任何超过 -36dBFS 的声音都会触发一轮完整语音会话
    // （用户 2026-11-26 报「话筒是关闭状态，仍然能在录制和翻译声音」）。
    //
    // ⭐ 命令**保留**（sidecar 的 `native-only` 代理表里有它 ⇒ 删命令会破坏
    //   跨端契约），但不再有「音量门限触发」这回事。
    log::info!(
        "[WakeWord] volume threshold {} ignored (a real keyword model is required)",
        threshold
    );
    Ok(())
}

#[tauri::command]
pub fn voice_set_wake_word_text(
    state: State<'_, crate::AppState>,
    text: String,
) -> Result<(), String> {
    state.wake_word.set_wake_word_text(&text);
    Ok(())
}

// ─── Voice Session State (v2.2) ───

#[tauri::command]
pub fn voice_session_get_state(
    state: State<'_, crate::AppState>,
) -> Result<u8, String> {
    Ok(state.wake_word.get_session_state())
}

#[tauri::command]
pub fn voice_session_get_source(
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    Ok(state.wake_word.get_session_source())
}

#[tauri::command]
pub fn voice_session_set_state(
    _app: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    new_state: u8,
    source: String,
) -> Result<(), String> {
    if new_state > 2 {
        return Err(format!("Invalid session state: {} (valid: 0=Inactive, 1=Active, 2=Sleeping)", new_state));
    }
    state.wake_word.set_session_state(new_state, &source);
    Ok(())
}

// ── v1.0.14: voice clone history Tauri commands ──



