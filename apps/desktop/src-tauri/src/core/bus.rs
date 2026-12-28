use lru::LruCache;
use std::num::NonZeroUsize;
use tauri::{Emitter, State};
use tokio::sync::Mutex;

/// Inter-employee communication channel with dedup support.
pub struct EmployeeChannel {
    dedup_cache: Mutex<LruCache<String, ()>>,
}

impl EmployeeChannel {
    pub fn new() -> Self {
        Self {
            dedup_cache: Mutex::new(LruCache::new(NonZeroUsize::new(1000).unwrap())),
        }
    }

    /// Check if message_id was recently seen (dedup).
    /// Returns true if already cached (duplicate), false otherwise.
    /// Inserts the id into the cache on first sight.
    pub async fn check_dedup(&self, message_id: &str) -> bool {
        let mut cache = self.dedup_cache.lock().await;
        if cache.contains(message_id) {
            return true;
        }
        cache.put(message_id.to_string(), ());
        false
    }

    /// Route a message to an employee by emitting a Tauri event.
    pub async fn route_message(
        &self,
        app_handle: &tauri::AppHandle,
        from: &str,
        to: &str,
        content: &str,
    ) {
        let _ = app_handle.emit(
            "bus:employee-message",
            serde_json::json!({
                "from": from,
                "to": to,
                "content": content,
                "timestamp": chrono::Utc::now().to_rfc3339(),
            }),
        );
    }
}

#[tauri::command]
pub async fn bus_send_employee_message(
    state: State<'_, crate::AppState>,
    app: tauri::AppHandle,
    from: String,
    to: String,
    content: String,
    message_id: String,
) -> Result<(), String> {
    // Check dedup first
    if state.employee_channel.check_dedup(&message_id).await {
        // Already processed this message
        return Ok(());
    }
    // Route the message via event
    state
        .employee_channel
        .route_message(&app, &from, &to, &content)
        .await;
    Ok(())
}

#[tauri::command]
pub async fn bus_notify_turn_state(
    _state: State<'_, crate::AppState>,
    app: tauri::AppHandle,
    employee_id: String,
    turn_state: String,
) -> Result<(), String> {
    let _ = app.emit(
        "bus:turn-state",
        serde_json::json!({
            "employeeId": employee_id,
            "state": turn_state,
            "timestamp": chrono::Utc::now().to_rfc3339(),
        }),
    );
    Ok(())
}
