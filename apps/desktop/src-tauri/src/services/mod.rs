//! apps/desktop/src-tauri/src/services/
//!
//! Unified embedded-service subsystem (plan 006).
//!
//! Replaces the previous `commands/gateway.rs` ad-hoc subsystem with
//! ad-hoc subsystem pair with a single, manifest-driven launcher that
//! can spawn any number of Bun/Node sidecars from `manifest.json`
//! descriptors shipped under
//! `apps/desktop/src-tauri/resources/embedded/<name>/`.
//!
//! Adding a new embedded service is now: drop a directory + a
//! `manifest.json` under `resources/embedded/`. No Rust change required.
//!
//! Backwards compatibility:
//!   - `services::embedded::AgentServerService` mirrors the public API
//!     of the old `commands::gateway::GatewayService` so existing
//!     renderer code (gatewayService.ts) keeps working unchanged.
//!   - `commands/gateway::*` is now a thin shim that delegates to
//!     `services::embedded::AgentServerService`.
//!   - `server_runtime` (the openclaw Node sidecar, port 18790) is kept
//!     as-is. It is a different subsystem with a different runtime and
//!     different responsibilities (openclaw runtime bus) — the plan's
//!     "collapse to one" framing turned out to be inaccurate on closer
//!     inspection, so it stays separate.

pub mod embedded;
pub mod service_loader;
pub mod service_proxy;

// ClawDao 侧仅保留 TS 薄壳 services/livestudio/，Rust 直连 client 已移除。
