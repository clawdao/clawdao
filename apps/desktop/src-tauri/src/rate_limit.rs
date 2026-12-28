//! Per-actor rate limiter — sliding window (W1.2, plan 051 §1.2).
//!
//! ponytail: stdlib sliding window over `Vec<Instant>` instead of the
//! `governor` crate. ~80 lines, zero deps, fine for the 60 ops/min target.
//! Upgrade path: governor's GCRA is more memory-efficient at high
//! concurrency; revisit if W6 shows >100 actors with bursty traffic.
//!
//! Default budget: 60 ops/min/actor. Configure via `RateLimiter::with_budget`.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RateLimitError {
    pub actor: String,
    pub retry_after: Duration,
    pub limit_per_minute: u32,
}

impl std::fmt::Display for RateLimitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "rate limit exceeded for actor '{}': retry after {:?} (limit {} ops/min)",
            self.actor, self.retry_after, self.limit_per_minute
        )
    }
}

impl std::error::Error for RateLimitError {}

#[derive(Debug)]
pub struct RateLimiter {
    state: Mutex<HashMap<String, Vec<Instant>>>,
    /// ops per actor per window
    budget: u32,
    window: Duration,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::with_budget(60, Duration::from_secs(60))
    }
}

impl RateLimiter {
    pub fn with_budget(limit_per_window: u32, window: Duration) -> Self {
        Self {
            state: Mutex::new(HashMap::new()),
            budget: limit_per_window,
            window,
        }
    }

    /// Record an op for `actor` and return Ok if within budget, Err otherwise.
    /// Caller should treat Err as "drop the request".
    pub fn check(&self, actor: &str) -> Result<(), RateLimitError> {
        self.check_n(actor, 1)
    }

    /// Reserve N ops at once (for batch endpoints).
    pub fn check_n(&self, actor: &str, n: u32) -> Result<(), RateLimitError> {
        let now = Instant::now();
        let mut state = self.state.lock().expect("rate limiter mutex poisoned");
        let entries = state.entry(actor.to_string()).or_default();

        // Drop expired
        entries.retain(|t| now.duration_since(*t) < self.window);

        if entries.len() as u32 + n > self.budget {
            // Compute retry_after = how long until the oldest entry expires.
            let retry_after = entries
                .first()
                .map(|oldest| self.window.saturating_sub(now.duration_since(*oldest)))
                .unwrap_or(Duration::ZERO);
            return Err(RateLimitError {
                actor: actor.to_string(),
                retry_after,
                limit_per_minute: self.budget,
            });
        }

        for _ in 0..n {
            entries.push(now);
        }
        Ok(())
    }

    /// Test helper — wipe an actor's history.
    pub fn reset(&self, actor: &str) {
        self.state.lock().expect("rate limiter mutex poisoned").remove(actor);
    }

    /// Test helper — total actors tracked.
    pub fn actor_count(&self) -> usize {
        self.state.lock().expect("rate limiter mutex poisoned").len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_up_to_budget() {
        let rl = RateLimiter::with_budget(3, Duration::from_secs(60));
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_err());
    }

    #[test]
    fn isolates_actors() {
        let rl = RateLimiter::with_budget(1, Duration::from_secs(60));
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_err());
        assert!(rl.check("b").is_ok()); // different actor, separate budget
    }

    #[test]
    fn batch_check_n() {
        let rl = RateLimiter::with_budget(5, Duration::from_secs(60));
        assert!(rl.check_n("a", 5).is_ok());
        assert!(rl.check_n("a", 1).is_err());
        assert!(rl.check_n("a", 3).is_err()); // partial also rejected
    }

    #[test]
    fn reset_clears_history() {
        let rl = RateLimiter::with_budget(1, Duration::from_secs(60));
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_err());
        rl.reset("a");
        assert!(rl.check("a").is_ok());
    }

    #[test]
    fn retry_after_is_positive_when_recently_used() {
        let rl = RateLimiter::with_budget(1, Duration::from_secs(60));
        rl.check("a").unwrap();
        let err = rl.check("a").unwrap_err();
        // Should be > 0 and <= window
        assert!(err.retry_after > Duration::ZERO);
        assert!(err.retry_after <= Duration::from_secs(60));
    }

    #[test]
    fn expired_entries_dont_count() {
        let rl = RateLimiter::with_budget(2, Duration::from_millis(50));
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_ok());
        assert!(rl.check("a").is_err());
        std::thread::sleep(Duration::from_millis(60));
        assert!(rl.check("a").is_ok());
    }

    #[test]
    fn default_is_60_per_minute() {
        let rl = RateLimiter::default();
        for _ in 0..60 {
            assert!(rl.check("a").is_ok());
        }
        assert!(rl.check("a").is_err());
    }
}
