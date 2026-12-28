use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, mpsc, Mutex, RwLock};
use tokio::time::interval;
use tokio_tungstenite::tungstenite::Message as WsMessage;

/// ClawDao Module Bus WebSocket client with heartbeat, auto-reconnect, and consumer cache.
#[derive(Clone)]
pub struct DaoModuleBus {
    inner: Arc<BusInner>,
}

/// Info about a registered module on the bus.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleInfo {
    pub name: String,
    pub identity: serde_json::Value,
    pub possible_events: Vec<String>,
    pub announced_at: String,
}

struct BusInner {
    state: RwLock<BusState>,
    write_tx: Mutex<Option<mpsc::UnboundedSender<String>>>,
    event_tx: broadcast::Sender<DaoEvent>,
    /// Whether we should keep trying to reconnect
    should_reconnect: AtomicBool,
    /// Number of reconnect attempts since last successful connection
    reconnect_attempts: AtomicUsize,
    /// Monotonically increasing generation counter.
    /// Incremented on every connect() call so stale spawned loops
    /// can detect they are no longer the active connection.
    connect_generation: AtomicUsize,
    /// Last time a heartbeat was received
    last_heartbeat_at: Mutex<Instant>,
    /// Cached consumer registrations for restore on reconnect
    consumer_cache: Mutex<Vec<ConsumerReg>>,
    /// Registered modules (name -> info)
    modules: Mutex<HashMap<String, ModuleInfo>>,
    /// Deduplication timestamp for module:announced events
    last_announce_times: Mutex<HashMap<String, Instant>>,
    /// Configurable module:announced dedup window. Default 5 s
    /// (`DEFAULT_ANNOUNCE_DEDUP`). Override via
    /// `DaoModuleBus::with_announce_dedup(Duration)`. See ADR-034 §2.2.
    announce_dedup: Mutex<Duration>,
    /// Wall-clock time of last `transport:connection:heartbeat`. Pairs
    /// with `last_heartbeat_at` (Instant) so `get_state` / `get_health`
    /// can return an actual timestamp instead of faking "now".
    /// ADR-034 Stage 2b — replace the `chrono::Local::now()` overwrite
    /// antipattern with honest state.
    last_heartbeat_wall: Mutex<Option<chrono::DateTime<chrono::Utc>>>,
    /// v1.0.30 ADR-034 Stage 1: events queued while `write_tx` was None
    /// (the bus server-runtime at ws://127.0.0.1:18790 is not reachable
    /// in the packaged `.app`). Flushed after the next successful
    /// `try_connect`. Bounded by `OFFLINE_BUFFER_CAP` (oldest dropped on
    /// overflow) — see docs/adr/034-airi-bus-bounded-responsibility.md.
    offline_buffer: Mutex<VecDeque<DaoEvent>>,
}

/// Maximum events kept while `write_tx` is None. Older entries are
/// dropped on overflow. Bounded to keep startup-time buffering from
/// leaking unbounded state if `try_connect` never succeeds.
const OFFLINE_BUFFER_CAP: usize = 256;

/// ADR-034 Stage 2c — module:announced dedup window. 5 s prevents rapid
/// re-announce from server-runtime restart; configurable via
/// `DaoModuleBus::with_announce_dedup(Duration)`. See ADR-034 §2.2.
const DEFAULT_ANNOUNCE_DEDUP: Duration = Duration::from_secs(5);

/// ADR-034 Stage 2c — events this module publishes onto the bus. Per
/// ADR-034 §2.1, only cross-process contracts are declared here. The
/// IM sidecar exit `output:gen-ai:chat:message` is the single outbound
/// contract that crosses the bus / desktop boundary. Voice events
/// (`input:text` / `input:voice` / `input:text:voice`) are dead paths
/// and no longer declared.
const PUBLISHED_EVENT_TYPES: &[&str] = &["output:gen-ai:chat:message"];

#[derive(Debug, Clone)]
struct ConsumerReg {
    event: String,
    mode: String,
    group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusState {
    pub connected: bool,
    pub announced: bool,
    pub url: String,
    pub module_name: String,
    pub error: Option<String>,
    pub reconnecting: bool,
    pub reconnect_attempts: usize,
    pub last_heartbeat_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaoEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub data: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<serde_json::Value>,
}

/// Health metrics exposed via IPC.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusHealth {
    pub connected: bool,
    pub announced: bool,
    pub reconnecting: bool,
    pub reconnect_attempts: usize,
    pub last_heartbeat_at: Option<String>,
    pub module_name: String,
    pub error: Option<String>,
}

impl DaoModuleBus {
    pub fn new() -> Self {
        let (event_tx, _event_rx) = broadcast::channel::<DaoEvent>(256);

        let inner = Arc::new(BusInner {
            state: RwLock::new(BusState {
                connected: false,
                announced: false,
                url: String::new(),
                module_name: String::new(),
                error: None,
                reconnecting: false,
                reconnect_attempts: 0,
                last_heartbeat_at: None,
            }),
            write_tx: Mutex::new(None),
            event_tx,
            should_reconnect: AtomicBool::new(true),
            reconnect_attempts: AtomicUsize::new(0),
            connect_generation: AtomicUsize::new(0),
            last_heartbeat_at: Mutex::new(Instant::now()),
            consumer_cache: Mutex::new(Vec::new()),
            modules: Mutex::new(HashMap::new()),
            last_announce_times: Mutex::new(HashMap::new()),
            announce_dedup: Mutex::new(DEFAULT_ANNOUNCE_DEDUP),
            last_heartbeat_wall: Mutex::new(None),
            offline_buffer: Mutex::new(VecDeque::new()),
        });

        Self { inner }
    }

    /// ADR-034 Stage 2c — override the module:announced dedup window.
    /// Default 5 s (`DEFAULT_ANNOUNCE_DEDUP`). Use `Duration::ZERO` to
    /// disable dedup. Async because `announce_dedup` is held inside a
    /// tokio `Mutex`. Call before sharing the bus — once another
    /// `Arc<BusInner>` clone exists, `Arc::get_mut` returns `None` and
    /// the override is a no-op (logged at warn level).
    pub async fn with_announce_dedup(mut self, dedup: Duration) -> Self {
        if let Some(inner) = Arc::get_mut(&mut self.inner) {
            *inner.announce_dedup.lock().await = dedup;
        } else {
            eprintln!("[DaoBus] with_announce_dedup: bus already shared; ignoring late override");
        }
        self
    }

    /// Connect to ClawDao server-runtime and auto-announce.
    /// If connection drops, auto-reconnect with exponential backoff.
    pub async fn connect(&self, url: &str, module_name: &str) -> Result<(), String> {
        // If already connected, disconnect first to avoid duplicate connections
        {
            let st = self.inner.state.read().await;
            if st.connected {
                drop(st);
                self.disconnect().await;
            }
        }

        {
            let mut st = self.inner.state.write().await;
            st.url = url.to_string();
            st.module_name = module_name.to_string();
            st.error = None;
            st.reconnecting = false;
        }

        self.inner.should_reconnect.store(true, Ordering::SeqCst);
        self.inner.reconnect_attempts.store(0, Ordering::SeqCst);

        self.try_connect(url, module_name).await
    }

    async fn try_connect(&self, url: &str, module_name: &str) -> Result<(), String> {
        // Manually connect TCP to avoid MaybeTlsStream Send issues
        let addr = url.strip_prefix("ws://")
            .and_then(|s| s.split('/').next())
            .ok_or("Invalid ws:// URL")?;
        let stream = tokio::net::TcpStream::connect(addr)
            .await
            .map_err(|e| format!("TCP connect failed: {}", e))?;
        let (ws_stream, _) = tokio_tungstenite::client_async(url, stream)
            .await
            .map_err(|e| format!("WebSocket handshake failed: {}", e))?;

        let (ws_write, ws_read) = ws_stream.split();

        {
            let mut st = self.inner.state.write().await;
            st.connected = true;
            st.error = None;
            st.reconnecting = false;
        }

        // Reset reconnect attempts on success
        self.inner.reconnect_attempts.store(0, Ordering::SeqCst);

        // Send announce
        let announce = DaoEvent {
            event_type: "module:announce".to_string(),
            data: json!({
                "name": module_name,
                "identity": {
                    "id": module_name,
                    "kind": "plugin",
                    "plugin": {
                        "id": "clawdao-bridge",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                },
                "possibleEvents": PUBLISHED_EVENT_TYPES
            }),
            metadata: None,
            route: None,
        };

        let announce_json = serde_json::to_string(&json!({ "json": announce, "meta": {} }))
            .map_err(|e| format!("Serialize announce failed: {}", e))?;

        let mut ws_write = ws_write;
        ws_write
            .send(WsMessage::Text(announce_json))
            .await
            .map_err(|e| format!("Send announce failed: {}", e))?;

        {
            let mut st = self.inner.state.write().await;
            st.announced = true;
        }

        // Restore cached consumers
        {
            let cache = self.inner.consumer_cache.lock().await;
            for reg in cache.iter() {
                let reg_event = DaoEvent {
                    event_type: "module:consumer:register".to_string(),
                    data: json!({
                        "event": reg.event,
                        "mode": reg.mode,
                        "group": reg.group,
                    }),
                    metadata: None,
                    route: None,
                };
                let json = serde_json::to_string(&json!({ "json": reg_event, "meta": {} })).unwrap_or_default();
                let _ = ws_write.send(WsMessage::Text(json)).await;
            }
        }

        // Bump generation so stale loops from previous connections won't
        // overwrite state on exit.
        let gen = self.inner.connect_generation.fetch_add(1, Ordering::SeqCst);

        // Create write channel
        let (write_tx, mut write_rx) = mpsc::unbounded_channel::<String>();
        {
            let mut tx_lock = self.inner.write_tx.lock().await;
            *tx_lock = Some(write_tx);
        }

        // ADR-034 Stage 1: drain anything that landed while write_tx was
        // None (e.g. module:announced emitted during early startup).
        self.flush_offline_buffer().await;

        // Shared state for loops
        let inner_write = self.inner.clone();
        let inner_read = self.inner.clone();
        let inner_heartbeat = self.inner.clone();


        // Spawn write loop
        tokio::spawn(async move {
            while let Some(json) = write_rx.recv().await {
                if ws_write.send(WsMessage::Text(json)).await.is_err() {
                    let mut st = inner_write.state.write().await;
                    st.connected = false;
                    st.error = Some("WebSocket write failed".into());
                    break;
                }
            }
            // Clear write_tx on disconnect
            let mut tx_lock = inner_write.write_tx.lock().await;
            *tx_lock = None;
        });

        // Spawn read loop
        let _inner_reconnect = self.inner.clone();
        tokio::spawn(async move {
            let mut read = ws_read;
            while let Some(msg) = read.next().await {
                match msg {
                    Ok(WsMessage::Text(text)) => {
                        let parsed: Result<serde_json::Value, _> = serde_json::from_str(&text);
                        match parsed {
                            Ok(val) if val.get("json").is_some() => {
                                if let Ok(event) = serde_json::from_value::<DaoEvent>(val["json"].clone()) {
                                    Self::handle_incoming(&inner_read, event).await;
                                }
                            }
                            Ok(_) => {
                                if let Ok(event) = serde_json::from_str::<DaoEvent>(&text) {
                                    Self::handle_incoming(&inner_read, event).await;
                                }
                            }
                            Err(e) => {
                                eprintln!("[DaoBus] JSON parse error: {} -> raw: {}", e, text);
                            }
                        }
                    }
                    Ok(WsMessage::Close(_)) => {
                        let mut st = inner_read.state.write().await;
                        st.connected = false;
                        st.announced = false;
                        break;
                    }
                    Ok(WsMessage::Ping(_)) => {
                        let mut hb = inner_read.last_heartbeat_at.lock().await;
                        *hb = Instant::now();
                    }
                    Ok(WsMessage::Pong(_)) => {
                        let mut hb = inner_read.last_heartbeat_at.lock().await;
                        *hb = Instant::now();
                    }
                    Err(e) => {
                        eprintln!("[DaoBus] WebSocket error: {}", e);
                        let mut st = inner_read.state.write().await;
                        st.error = Some(e.to_string());
                        st.connected = false;
                        break;
                    }
                    _ => {}
                }
            }

            // Connection dropped — set reconnect flag and let monitor handle it.
            // Only act if we are still the active generation (i.e. no newer
            // connection has already been established), to prevent a race
            // where a stale read loop overwrites state from a fresh connection.
            if inner_read.should_reconnect.load(Ordering::SeqCst) {
                let current_gen = inner_read.connect_generation.load(Ordering::SeqCst);
                if gen < current_gen {
                    // A newer connection already exists — do nothing.
                    return;
                }
                let mut st = inner_read.state.write().await;
                st.connected = false;
                st.announced = false;
                st.reconnecting = true;
            }
        });

        // Reconnect monitor is managed externally (lib.rs) to avoid Send bound issues
        // with tungstenite streams. The reconnecting flag is set above when connection drops.

        // Spawn heartbeat loop
        tokio::spawn(async move {
            let mut tick = interval(Duration::from_secs(15)); // ping every 15s
            loop {
                tick.tick().await;

                // Check if we should still be running
                if !inner_heartbeat.should_reconnect.load(Ordering::SeqCst) {
                    break;
                }

                let st = inner_heartbeat.state.read().await;
                if !st.connected {
                    break;
                }
                drop(st);

                // Check last heartbeat age
                let hb = inner_heartbeat.last_heartbeat_at.lock().await;
                let elapsed = hb.elapsed();
                drop(hb);

                if elapsed > Duration::from_secs(60) {
                    eprintln!("[DaoBus] Heartbeat timeout (>60s). Triggering reconnect.");
                    // Only act if still the active generation
                    let current_gen = inner_heartbeat.connect_generation.load(Ordering::SeqCst);
                    if gen < current_gen { break; }
                    let mut st = inner_heartbeat.state.write().await;
                    st.connected = false;
                    st.announced = false;
                    st.reconnecting = true;
                    break;
                }

                // Send heartbeat ping
                let ping = DaoEvent {
                    event_type: "transport:connection:heartbeat".to_string(),
                    data: json!({"kind": "ping", "message": "ping"}),
                    metadata: None,
                    route: None,
                };
                let json = serde_json::to_string(&json!({ "json": ping, "meta": {} })).unwrap_or_default();

                let tx_lock = inner_heartbeat.write_tx.lock().await;
                if let Some(tx) = tx_lock.as_ref() {
                    let _ = tx.send(json);
                }
            }
        });

        Ok(())
    }

    /// Manually re-establish the bus connection using the last known URL and
    /// module name (set by the original `connect()` call from `lib.rs`).
    /// Used by the renderer's "重连" button to recover from a disconnected
    /// bus without restarting the app. Returns the post-reconnect state so
    /// the caller can update the UI without a follow-up `get_state()` round
    /// trip.
    pub async fn reconnect(&self) -> Result<BusState, String> {
        let (url, module_name) = {
            let st = self.inner.state.read().await;
            if st.url.is_empty() || st.module_name.is_empty() {
                return Err(
                    "No previous connection recorded; cannot reconnect. \
                     The bus must be initialized via connect() first."
                        .to_string(),
                );
            }
            (st.url.clone(), st.module_name.clone())
        };

        self.connect(&url, &module_name).await?;
        Ok(self.get_state().await)
    }

    /// Gracefully stop reconnecting and close connection.
    pub async fn disconnect(&self) {
        self.inner.should_reconnect.store(false, Ordering::SeqCst);
        {
            let mut tx_lock = self.inner.write_tx.lock().await;
            *tx_lock = None;
        }
        {
            let mut st = self.inner.state.write().await;
            st.connected = false;
            st.announced = false;
            st.reconnecting = false;
        }
    }

    pub async fn get_state(&self) -> BusState {
        let mut st = self.inner.state.read().await.clone();
        let wall = self.inner.last_heartbeat_wall.lock().await;
        // ADR-034 Stage 2b — report the *actual* last-heartbeat wall time
        // (or None if no heartbeat has arrived yet), instead of faking
        // "now" — the latter made health checks report "heartbeat just
        // arrived" forever, masking stale buses.
        st.last_heartbeat_at = wall.map(|t| t.to_rfc3339());
        drop(wall);
        st.reconnect_attempts = self.inner.reconnect_attempts.load(Ordering::SeqCst);
        st
    }

    /// Return *actual* last heartbeat time for diagnostics (when it was, not "now").
    pub async fn get_state_diagnostic(&self) -> BusState {
        let mut st = self.inner.state.read().await.clone();
        let hb = self.inner.last_heartbeat_at.lock().await;
        // Use chrono to convert Instant to a human-readable time
        let elapsed = hb.elapsed();
        let secs = elapsed.as_secs();
        let ago = if secs < 60 {
            format!("{}s ago", secs)
        } else if secs < 3600 {
            format!("{}m{}s ago", secs / 60, secs % 60)
        } else {
            format!("{}h{}m ago", secs / 3600, (secs % 3600) / 60)
        };
        st.last_heartbeat_at = Some(ago);
        drop(hb);
        st.reconnect_attempts = self.inner.reconnect_attempts.load(Ordering::SeqCst);
        st
    }

    pub async fn get_health(&self) -> BusHealth {
        let st = self.inner.state.read().await;
        let wall = self.inner.last_heartbeat_wall.lock().await;
        // ADR-034 Stage 2b — same fix as `get_state`: stop faking
        // "now"; surface `None` when no heartbeat has been received.
        let last_heartbeat_at = wall.map(|t| t.to_rfc3339());
        drop(wall);
        BusHealth {
            connected: st.connected,
            announced: st.announced,
            reconnecting: st.reconnecting,
            reconnect_attempts: self.inner.reconnect_attempts.load(Ordering::SeqCst),
            last_heartbeat_at,
            module_name: st.module_name.clone(),
            error: st.error.clone(),
        }
    }

    pub async fn send_event(&self, event: DaoEvent) -> Result<(), String> {
        let envelope = serde_json::to_string(&json!({ "json": event, "meta": {} }))
            .map_err(|e| format!("Serialize failed: {}", e))?;
        let tx_lock = self.inner.write_tx.lock().await;
        if let Some(tx) = tx_lock.as_ref() {
            tx.send(envelope).map_err(|e| format!("Send failed: {}", e))
        } else {
            // ADR-034 Stage 1: the 18790 bus is not reachable in production
            // (no `bus` sidecar is launched from the `.app`). Buffer the
            // event so module-discovery announces + early tool-call
            // rounds survive the startup race instead of returning
            // Err("Not connected") and surfacing in the IM reply
            // pipeline (fault B).
            let evt_type = event.event_type.clone();
            let mut buf = self.inner.offline_buffer.lock().await;
            if buf.len() >= OFFLINE_BUFFER_CAP {
                buf.pop_front();
            }
            buf.push_back(event);
            eprintln!(
                "[DaoBus] send_event: write_tx=None, buffered event type={} (cap={}, depth={})",
                evt_type,
                OFFLINE_BUFFER_CAP,
                buf.len()
            );
            Ok(())
        }
    }

    /// ADR-034 Stage 1: drain the offline buffer into the active
    /// `write_tx`. Called from `try_connect` immediately after the write
    /// channel is installed. No-op when disconnected (defensive — caller
    /// in `try_connect` only invokes after `write_tx` is `Some`) or when
    /// the buffer is empty. Holds both locks for the duration of the
    /// drain so a concurrent `send_event` can't append-and-flush at the
    /// same time; bounded by `OFFLINE_BUFFER_CAP` so the window is short.
    async fn flush_offline_buffer(&self) {
        let tx_lock = self.inner.write_tx.lock().await;
        let Some(tx) = tx_lock.as_ref() else { return };
        let mut buf = self.inner.offline_buffer.lock().await;
        if buf.is_empty() {
            return;
        }
        let drained = buf.len();
        for (i, evt) in buf.drain(..).enumerate() {
            let envelope = match serde_json::to_string(&json!({ "json": evt, "meta": {} })) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("[DaoBus] flush: serialize failed at index {}: {}", i, e);
                    continue;
                }
            };
            if let Err(e) = tx.send(envelope) {
                let remaining = drained.saturating_sub(i + 1);
                eprintln!(
                    "[DaoBus] flush: send failed at index {}/{} ({}); dropping {} remainder",
                    i,
                    drained,
                    e,
                    remaining
                );
                return;
            }
        }
        eprintln!(
            "[DaoBus] flush_offline_buffer: drained {} event(s) into active write_tx",
            drained
        );
    }

    pub async fn register_consumer(
        &self,
        event: &str,
        mode: &str,
        group: Option<&str>,
    ) -> Result<(), String> {
        // Cache registration for reconnect restore
        {
            let mut cache = self.inner.consumer_cache.lock().await;
            cache.push(ConsumerReg {
                event: event.to_string(),
                mode: mode.to_string(),
                group: group.map(|s| s.to_string()),
            });
        }

        let reg_event = DaoEvent {
            event_type: "module:consumer:register".to_string(),
            data: json!({
                "event": event,
                "mode": mode,
                "group": group,
            }),
            metadata: None,
            route: None,
        };
        self.send_event(reg_event).await
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DaoEvent> {
        self.inner.event_tx.subscribe()
    }

    /// Get list of all registered modules.
    pub async fn get_modules(&self) -> Vec<ModuleInfo> {
        let modules = self.inner.modules.lock().await;
        modules.values().cloned().collect()
    }

    /// Check if a module with the given name is registered.
    pub async fn has_module(&self, name: &str) -> bool {
        let modules = self.inner.modules.lock().await;
        modules.contains_key(name)
    }

    /// Route an event to a specific target module by name.
    /// The event will be wrapped with route metadata so the server-runtime
    /// can forward it to the correct module.
    pub async fn route_event_to_module(
        &self,
        target_module: &str,
        event: DaoEvent,
    ) -> Result<(), String> {
        // Log warning if module is not in local cache, but still forward
        // to server-runtime which is the source of truth for module registry.
        {
            let modules = self.inner.modules.lock().await;
            if !modules.contains_key(target_module) {
                eprintln!("[DaoBus] Warning: Target module '{}' not in local registry, forwarding to server-runtime anyway", target_module);
            }
        }

        // Build routed envelope: the server-runtime expects events sent to ws
        // to have a `route` field for module-targeted delivery.
        let routed_event = DaoEvent {
            event_type: event.event_type,
            data: event.data,
            metadata: event.metadata,
            route: Some(json!({
                "target": target_module,
                "strategy": "round-robin"
            })),
        };

        self.send_event(routed_event).await
    }

    async fn handle_incoming(inner: &Arc<BusInner>, event: DaoEvent) {
        match event.event_type.as_str() {
            "module:announced" => {
                // Deduplicate: skip if same module announced within the
                // configured window (default 5 s; see DEFAULT_ANNOUNCE_DEDUP).
                if let Some(name) = event.data.get("name").and_then(|v| v.as_str()) {
                    let now = Instant::now();
                    let dedup = *inner.announce_dedup.lock().await;
                    let mut last_times = inner.last_announce_times.lock().await;
                    if let Some(last) = last_times.get(name) {
                        if now.duration_since(*last) < dedup {
                            return;
                        }
                    }
                    last_times.insert(name.to_string(), now);
                }
                println!("[DaoBus] Module announced: {:?}", event.data);
                // Parse and store module info
                if let Some(name) = event.data.get("name").and_then(|v| v.as_str()) {
                    let possible_events = event.data
                        .get("possibleEvents")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default();
                    let module_info = ModuleInfo {
                        name: name.to_string(),
                        identity: event.data.get("identity").cloned().unwrap_or(json!({})),
                        possible_events,
                        announced_at: chrono::Local::now().to_rfc3339(),
                    };
                    let mut modules = inner.modules.lock().await;
                    modules.insert(name.to_string(), module_info);
                }
            }
            "module:de-announced" => {
                println!("[DaoBus] Module de-announced: {:?}", event.data);
                if let Some(name) = event.data.get("name").and_then(|v| v.as_str()) {
                    let mut modules = inner.modules.lock().await;
                    modules.remove(name);
                }
            }
            "registry:modules:sync" => {
                println!("[DaoBus] Registry sync: {:?}", event.data);
                // Batch update modules from registry sync
                if let Some(modules_arr) = event.data.get("modules").and_then(|v| v.as_array()) {
                    let mut modules = inner.modules.lock().await;
                    modules.clear();
                    for m in modules_arr {
                        if let Some(name) = m.get("name").and_then(|v| v.as_str()) {
                            let possible_events = m
                                .get("possibleEvents")
                                .and_then(|v| v.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let module_info = ModuleInfo {
                                name: name.to_string(),
                                identity: m.get("identity").cloned().unwrap_or(json!({})),
                                possible_events,
                                announced_at: chrono::Local::now().to_rfc3339(),
                            };
                            modules.insert(name.to_string(), module_info);
                        }
                    }
                }
            }
            "transport:connection:heartbeat" => {
                // Update heartbeat timestamp on any incoming message (including pong).
                // Both the monotonic `Instant` (used for staleness checks) and the
                // wall-clock time (exposed via `last_heartbeat_wall` for honest
                // `get_state` / `get_health` output — see ADR-034 Stage 2b).
                let mut hb = inner.last_heartbeat_at.lock().await;
                *hb = Instant::now();
                drop(hb);
                let mut wall = inner.last_heartbeat_wall.lock().await;
                *wall = Some(chrono::Utc::now());
            }
            "error" => {
                let mut st = inner.state.write().await;
                st.error = event.data.get("message").and_then(|v| v.as_str()).map(|s| s.to_string());
                eprintln!("[DaoBus] Server error: {:?}", event.data);
            }
            _ => {}
        }
        let _ = inner.event_tx.send(event);
    }
}

impl Default for DaoModuleBus {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn evt(t: &str) -> DaoEvent {
        DaoEvent {
            event_type: t.into(),
            data: json!({}),
            metadata: None,
            route: None,
        }
    }

    /// ADR-034 Stage 1: with no connection, `send_event` must NOT return
    /// `Err("Not connected")` — it must buffer instead. This is the
    /// minimum contract that closes fault B in the IM reply pipeline.
    #[tokio::test]
    async fn send_event_offline_buffers_when_disconnected() {
        let bus = DaoModuleBus::new();
        // Bus::new() never calls connect(), so write_tx stays None.
        assert!(bus.send_event(evt("module:announced")).await.is_ok(),
            "send_event should buffer instead of returning Err(\"Not connected\")");

        let buf = bus.inner.offline_buffer.lock().await;
        assert_eq!(buf.len(), 1, "offline_buffer should hold the event");
        assert_eq!(buf[0].event_type, "module:announced");
    }

    /// ADR-034 Stage 1: events buffered while disconnected must reach
    /// the active `write_tx` after `try_connect` installs it. Verifies
    /// the flush is wired and the buffer is drained (not duplicated).
    #[tokio::test]
    async fn flush_buffer_on_reconnect() {
        let bus = DaoModuleBus::new();

        // Buffer two events while disconnected.
        bus.send_event(evt("a")).await.unwrap();
        bus.send_event(evt("b")).await.unwrap();
        {
            let buf = bus.inner.offline_buffer.lock().await;
            assert_eq!(buf.len(), 2);
        }

        // Simulate try_connect installing write_tx.
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        {
            let mut tx_lock = bus.inner.write_tx.lock().await;
            *tx_lock = Some(tx);
        }
        bus.flush_offline_buffer().await;

        // Both events arrived on the channel, in FIFO order.
        let m1 = rx.recv().await.expect("first event");
        let m2 = rx.recv().await.expect("second event");
        assert!(m1.contains("\"type\":\"a\""), "got: {}", m1);
        assert!(m2.contains("\"type\":\"b\""), "got: {}", m2);

        // Buffer empty after flush, and no spurious third event. Drop the
        // sender first (rx.recv() would otherwise block forever waiting
        // for more messages on a live channel).
        {
            let mut tx_lock = bus.inner.write_tx.lock().await;
            *tx_lock = None;
        }
        assert!(rx.recv().await.is_none(), "no extra events expected");
        let buf = bus.inner.offline_buffer.lock().await;
        assert!(buf.is_empty(), "offline_buffer should be empty after flush");
    }

    /// ADR-034 Stage 2a — `register_consumer` MUST update
    /// `consumer_cache`. The old `commands/bus.rs::register_module_consumer`
    /// bypassed the cache (called `send_event` directly) so registrations
    /// were lost on every reconnect.
    #[tokio::test]
    async fn register_consumer_updates_cache() {
        let bus = DaoModuleBus::new();
        bus.register_consumer("module:announced", "broadcast", None)
            .await
            .expect("register_consumer should succeed");

        let cache = bus.inner.consumer_cache.lock().await;
        assert_eq!(cache.len(), 1, "cache should hold one entry");
        assert_eq!(cache[0].event, "module:announced");
        assert_eq!(cache[0].mode, "broadcast");
        assert_eq!(cache[0].group, None);
    }

    /// ADR-034 Stage 2b — `get_state` must NOT fake `last_heartbeat_at`.
    /// Before any heartbeat arrives it must be `None`, not "now".
    #[tokio::test]
    async fn get_state_returns_honest_last_heartbeat() {
        let bus = DaoModuleBus::new();
        let st = bus.get_state().await;
        assert!(
            st.last_heartbeat_at.is_none(),
            "fresh bus must report last_heartbeat_at=None, got {:?}",
            st.last_heartbeat_at
        );
    }

    /// ADR-034 Stage 2c — `with_announce_dedup` overrides the default 5 s
    /// dedup window. Setting it to `Duration::ZERO` disables dedup.
    #[tokio::test]
    async fn with_announce_dedup_overrides_default() {
        let bus = DaoModuleBus::new().with_announce_dedup(Duration::from_secs(1)).await;
        let dedup = *bus.inner.announce_dedup.lock().await;
        assert_eq!(dedup, Duration::from_secs(1));
    }

    /// ADR-034 Stage 2c — default dedup is 5 s (matches the previous
    /// hardcoded literal so behavior is unchanged for existing callers).
    #[tokio::test]
    async fn default_announce_dedup_is_five_seconds() {
        let bus = DaoModuleBus::new();
        let dedup = *bus.inner.announce_dedup.lock().await;
        assert_eq!(dedup, DEFAULT_ANNOUNCE_DEDUP);
        assert_eq!(dedup, Duration::from_secs(5));
    }
}
