//! Common test utilities for integration tests
//!
//! Provides shared fixtures and helpers for:
//! - Database setup with in-memory SQLite
//! - State management for tests
//! - Process mock utilities

use sqlx::{sqlite::SqlitePoolOptions, Pool, Sqlite};
use std::sync::Arc;
use tokio::sync::Mutex;

/// Creates an in-memory SQLite pool for testing.
///
/// # Example
/// ```rust
/// #[tokio::test]
/// async fn test_db_connection() {
///     let pool = create_test_pool().await;
///     // use pool for tests
/// }
/// ```
pub async fn create_test_pool() -> Result<Pool<Sqlite>, sqlx::Error> {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
}

/// Test state wrapper for managing shared resources
pub struct TestState<T> {
    inner: Arc<Mutex<T>>,
}

impl<T> TestState<T> {
    pub fn new(value: T) -> Self {
        Self {
            inner: Arc::new(Mutex::new(value)),
        }
    }

    pub async fn get(&self) -> tokio::sync::MutexGuard<'_, T> {
        self.inner.lock().await
    }
}

/// Mock process for testing spawn/kill scenarios
pub struct MockProcess {
    pub id: String,
    pub should_fail: bool,
}

impl MockProcess {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_string(),
            should_fail: false,
        }
    }

    pub fn failing(id: &str) -> Self {
        Self {
            id: id.to_string(),
            should_fail: true,
        }
    }
}

/// Simulates port availability check
pub fn is_port_available(port: u16) -> bool {
    // In tests, we simulate port availability
    // Real implementation would check socket binding
    port != 0 && port < 65535
}

/// Creates a test timeout for async operations
pub fn test_timeout() -> std::time::Duration {
    std::time::Duration::from_secs(5)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_create_test_pool() {
        let pool = create_test_pool().await;
        assert!(pool.is_ok());
    }

    #[tokio::test]
    async fn test_state_wrapper() {
        let state = TestState::new(42);
        let value = state.get().await;
        assert_eq!(*value, 42);
    }

    #[test]
    fn test_mock_process() {
        let proc = MockProcess::new("test-1");
        assert_eq!(proc.id, "test-1");
        assert!(!proc.should_fail);

        let failing = MockProcess::failing("test-2");
        assert_eq!(failing.id, "test-2");
        assert!(failing.should_fail);
    }

    #[test]
    fn test_port_availability() {
        assert!(is_port_available(8080));
        assert!(!is_port_available(0));
    }
}