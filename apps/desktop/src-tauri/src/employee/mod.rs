//! v1.0.24 — Employee domain modules.
//!
//! Split into focused submodules so each one stays under the §10 单一机制
//! function-budget while keeping a small public surface:
//!
//! - `attempt_state` — A4 attemptState engine (SQLite durable writeback).

pub mod attempt_state;

pub use attempt_state::*;
