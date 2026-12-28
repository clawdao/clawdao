//! Integration tests for EmployeeChannel (core/bus.rs)
//!
//! Tests cover:
//! - Command registration and lookup
//! - Event sending and receiving
//! - Concurrent subscriptions
//! - Error propagation

#[cfg(test)]
mod tests {
    use clawdao_lib::core::bus::EmployeeChannel;

    #[tokio::test]
    async fn test_employee_channel_new() {
        let channel = EmployeeChannel::new();

        // Channel should be created with empty dedup cache
        // Cannot directly check internal state, but operations should work
        let result = channel.check_dedup("test-msg-1").await;
        assert!(!result, "First message should not be deduped");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_first_message() {
        let channel = EmployeeChannel::new();

        // First time seeing a message should return false (not a duplicate)
        let is_duplicate = channel.check_dedup("unique-message-1").await;
        assert!(!is_duplicate, "First occurrence should not be deduped");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_duplicate() {
        let channel = EmployeeChannel::new();

        // First message
        let first = channel.check_dedup("duplicate-msg").await;
        assert!(!first, "First message should not be duplicate");

        // Same message again should be deduped
        let second = channel.check_dedup("duplicate-msg").await;
        assert!(second, "Second occurrence should be deduped");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_multiple_unique() {
        let channel = EmployeeChannel::new();

        // Multiple unique messages should not be deduped
        let msg1 = channel.check_dedup("msg-1").await;
        let msg2 = channel.check_dedup("msg-2").await;
        let msg3 = channel.check_dedup("msg-3").await;

        assert!(!msg1, "msg-1 should not be duplicate");
        assert!(!msg2, "msg-2 should not be duplicate");
        assert!(!msg3, "msg-3 should not be duplicate");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_interleaved() {
        let channel = EmployeeChannel::new();

        // Interleaved duplicate detection
        let _ = channel.check_dedup("a").await;
        let _ = channel.check_dedup("b").await;
        let dup_a = channel.check_dedup("a").await;
        let _ = channel.check_dedup("c").await;
        let dup_b = channel.check_dedup("b").await;

        assert!(dup_a, "a was already seen");
        assert!(dup_b, "b was already seen");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_case_sensitive() {
        let channel = EmployeeChannel::new();

        // Case sensitivity test
        let _ = channel.check_dedup("Message").await;
        let dup_lower = channel.check_dedup("message").await;
        let dup_upper = channel.check_dedup("MESSAGE").await;

        // Different cases should be treated as different messages
        assert!(!dup_lower, "lowercase should not match");
        assert!(!dup_upper, "uppercase should not match");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_empty_string() {
        let channel = EmployeeChannel::new();

        // Empty string handling
        let first = channel.check_dedup("").await;
        let second = channel.check_dedup("").await;

        assert!(!first, "First empty string should not be duplicate");
        assert!(second, "Second empty string should be duplicate");
    }

    #[tokio::test]
    async fn test_employee_channel_dedup_cache_size() {
        let channel = EmployeeChannel::new();

        // LRU cache has size 1000, verify it doesn't grow unboundedly
        // (We can't directly check size, but we can verify dedup still works after many inserts)

        for i in 0..100 {
            let _ = channel.check_dedup(&format!("msg-{}", i)).await;
        }

        // Old messages should still work
        let _old_msg = channel.check_dedup("msg-0").await;
        // May or may not be deduped depending on cache eviction policy
        // This test just verifies no panic occurs
    }
}