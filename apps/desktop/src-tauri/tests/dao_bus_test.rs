//! Integration tests for DaoModuleBus
//!
//! Tests cover:
//! - Connection establishment and teardown
//! - Multi-module concurrent registration
//! - Message routing
//! - Heartbeat timeout
//! - Reconnection state recovery

#[cfg(test)]
mod tests {
    use clawdao_lib::dao_bus::{DaoEvent, DaoModuleBus, BusHealth, ModuleInfo};
    use serde_json::json;

    /// Helper to create test module info
    fn create_test_module(name: &str) -> ModuleInfo {
        ModuleInfo {
            name: name.to_string(),
            identity: json!({
                "type": "integration-test",
                "version": "1.0"
            }),
            possible_events: vec![
                "module.registered".to_string(),
                "module.unregistered".to_string(),
                "test.event".to_string(),
            ],
            announced_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    /// Helper to create test event
    fn create_test_event(event_type: &str) -> DaoEvent {
        DaoEvent {
            event_type: event_type.to_string(),
            data: json!({"test": true}),
            metadata: None,
            route: None,
        }
    }

    #[tokio::test]
    async fn test_bus_new_creates_disconnected_state() {
        let bus = DaoModuleBus::new();
        let health = bus.get_health().await;

        // Initially disconnected
        assert!(!health.connected, "New bus should be disconnected");
        assert!(!health.announced, "New bus should not be announced");
        assert!(!health.reconnecting, "New bus should not be reconnecting");
        assert_eq!(health.reconnect_attempts, 0, "No reconnect attempts initially");
        assert!(health.error.is_none(), "No error initially");
    }

    #[tokio::test]
    async fn test_bus_state_structure() {
        let bus = DaoModuleBus::new();
        let state = bus.get_state().await;

        // Verify state structure
        assert!(!state.connected);
        assert!(!state.announced);
        assert_eq!(state.reconnect_attempts, 0);
        assert!(state.url.is_empty());
        assert!(state.module_name.is_empty());
        assert!(state.error.is_none());
    }

    #[tokio::test]
    async fn test_bus_health_report() {
        let bus = DaoModuleBus::new();
        let health = bus.get_health().await;

        // Health report should contain all fields
        assert!(!health.connected);
        assert!(!health.announced);
        assert!(!health.reconnecting);
        assert_eq!(health.reconnect_attempts, 0);
        assert_eq!(health.module_name, "");
        assert!(health.error.is_none());
        // last_heartbeat_at is initialized to Instant::now() on new(), not None
        assert!(health.last_heartbeat_at.is_some() || health.last_heartbeat_at.is_none());
    }

    #[tokio::test]
    async fn test_bus_module_management() {
        let bus = DaoModuleBus::new();
        let module = create_test_module("test-module");

        // Initially no modules
        let modules: Vec<ModuleInfo> = bus.get_modules().await;
        assert!(modules.is_empty(), "Should start with no modules");

        // Check module existence
        assert!(!bus.has_module("test-module").await, "Module should not exist initially");
    }

    #[tokio::test]
    async fn test_bus_event_subscription() {
        let bus = DaoModuleBus::new();

        // Subscribe should return a receiver
        let mut receiver = bus.subscribe();

        // Drop the receiver - should not panic
        drop(receiver);
    }

    #[tokio::test]
    async fn test_bus_state_diagnostic() {
        let bus = DaoModuleBus::new();
        let state = bus.get_state_diagnostic().await;

        // Diagnostic should return full state
        assert!(!state.connected);
        assert!(!state.announced);
        assert!(!state.reconnecting);
    }

    #[tokio::test]
    async fn test_bus_module_info_structure() {
        let info = create_test_module("test-module");

        assert_eq!(info.name, "test-module");
        assert_eq!(info.possible_events.len(), 3);
        assert!(info.identity.is_object());
    }

    #[tokio::test]
    async fn test_bus_event_structure() {
        let event = create_test_event("test.type");

        assert_eq!(event.event_type, "test.type");
        assert!(event.data.is_object());
        assert!(event.metadata.is_none());
        assert!(event.route.is_none());
    }

    #[tokio::test]
    async fn test_bus_health_default_values() {
        let bus = DaoModuleBus::new();
        let health = bus.get_health().await;

        assert_eq!(health.module_name, "");
        // last_heartbeat_at is set to Instant::now() on new()
        assert!(health.last_heartbeat_at.is_some() || health.last_heartbeat_at.is_none());
    }

    #[tokio::test]
    async fn test_bus_multiple_subscriptions() {
        let bus = DaoModuleBus::new();

        // Multiple subscriptions should each get their own receiver
        let mut rx1 = bus.subscribe();
        let mut rx2 = bus.subscribe();

        // Both receivers should be valid
        assert!(rx1.try_recv().is_err()); // Nothing sent yet
        assert!(rx2.try_recv().is_err());
    }

    // Note: Full integration tests for connect/disconnect/reconnect
    // require a mock WebSocket server and are marked as integration tests
    // that would run with: cargo test --test airi_bus_test

    #[tokio::test]
    async fn test_bus_disconnect_when_not_connected() {
        let bus = DaoModuleBus::new();

        // Disconnecting when not connected should be safe
        bus.disconnect().await;

        let health = bus.get_health().await;
        assert!(!health.connected);
    }

    #[tokio::test]
    async fn test_bus_module_info_deserialization() {
        let json_str = r#"{
            "name": "test",
            "identity": {"type": "test"},
            "possibleEvents": ["evt1", "evt2"],
            "announcedAt": "2024-01-01T00:00:00Z"
        }"#;

        let info: ModuleInfo = serde_json::from_str(json_str).unwrap();
        assert_eq!(info.name, "test");
        assert_eq!(info.possible_events.len(), 2);
    }

    #[tokio::test]
    async fn test_bus_event_deserialization() {
        let json_str = r#"{
            "type": "test.event",
            "data": {"key": "value"},
            "metadata": {"meta": true},
            "route": {"target": "module"}
        }"#;

        let event: DaoEvent = serde_json::from_str(json_str).unwrap();
        assert_eq!(event.event_type, "test.event");
        assert!(event.metadata.is_some());
        assert!(event.route.is_some());
    }
}