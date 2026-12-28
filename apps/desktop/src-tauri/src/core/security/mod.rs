//! Security subsystem — W1.3 (path_guard + shell_escape) + W6 (PolicyEngine + sandbox)
//!
//! Sub-modules:
//! - [`path_guard`]: canonicalize + allowlist/blocklist check for paths
//! - [`shell_escape`]: cross-platform shell string escaping
//! - (this file): PolicyEngine skeleton (will be wired in W6.2)

use serde::{Deserialize, Serialize};
use tauri::State;

pub mod path_guard;
pub mod url_guard;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum PolicyDecision {
    Allow,
    Deny,
    Confirm,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoneConfig {
    pub allow: Option<Vec<String>>,
    pub deny: Option<Vec<String>>,
    pub confirm: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityPolicy {
    pub zones: Option<std::collections::HashMap<String, ZoneConfig>>,
    pub confirmation_required: Option<Vec<String>>,
    pub checkpoints: Option<Vec<String>>,
    pub self_protection: Option<bool>,
}

impl Default for SecurityPolicy {
    fn default() -> Self {
        Self {
            zones: Some(std::collections::HashMap::new()),
            confirmation_required: Some(Vec::new()),
            checkpoints: Some(Vec::new()),
            self_protection: Some(true),
        }
    }
}

/// Simple policy engine for capability-based security decisions.
///
/// Note: Currently a skeleton — `check_zone()` only matches against
/// explicit zone deny/confirm lists. W6.2 will load `policy.default.toml`
/// and wire this to ProjectRuntime / skill install paths.
pub struct PolicyEngine {
    policy: SecurityPolicy,
}

impl PolicyEngine {
    pub fn new() -> Self {
        Self {
            policy: SecurityPolicy::default(),
        }
    }

    pub fn load(&mut self, path: &std::path::Path) -> Result<(), String> {
        let content = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        // Plan 056 §6.2 — JSON-only in v1.0.30 (no new toml crate).
        // v1.0.31 will add TOML via toml-rs if/when policy files
        // become user-editable.
        self.policy = serde_json::from_str(&content).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Plan 056 §6.2 — inline default policy. Hard-coded JSON so
    /// v1.0.30 ships without requiring the user to drop a TOML file
    /// in. Matches `policy.default.toml` from plan 056 §6.2.
    pub fn load_inline_default(&mut self) {
        self.policy = SecurityPolicy {
            zones: Some(std::collections::HashMap::from([(
                "default".to_string(),
                ZoneConfig {
                    allow: Some(vec![
                        "path:<projectRoot>/*".to_string(),
                        "tool:read-file".to_string(),
                    ]),
                    deny: Some(vec![
                        "path:$HOME/.ssh".to_string(),
                        "path:$HOME/.aws".to_string(),
                        "path:$HOME/.gnupg".to_string(),
                        "exec:rm -rf /*".to_string(),
                        "exec:sudo *".to_string(),
                    ]),
                    confirm: Some(vec![
                        "exec:sh -c *".to_string(),
                        "tool:publish-agent".to_string(),
                        "tool:export-agent".to_string(),
                        "tool:install-skill".to_string(),
                    ]),
                },
            )])),
            confirmation_required: Some(vec!["exec:sh -c *".to_string()]),
            checkpoints: Some(vec!["tool:install-skill".to_string()]),
            self_protection: Some(true),
        };
    }

    pub fn is_enabled(&self) -> bool {
        true
    }

    /// Check whether an operation in a given zone is allowed.
    pub fn check_zone(&self, zone: &str, operation: &str) -> PolicyDecision {
        if let Some(ref zones) = self.policy.zones {
            if let Some(config) = zones.get(zone) {
                if let Some(ref deny_list) = config.deny {
                    if deny_list.iter().any(|d| glob_match(d, operation)) {
                        return PolicyDecision::Deny;
                    }
                }
                if let Some(ref confirm_list) = config.confirm {
                    if confirm_list.iter().any(|c| glob_match(c, operation)) {
                        return PolicyDecision::Confirm;
                    }
                }
                if let Some(ref allow_list) = config.allow {
                    // Allow list acts as a fallback — if ANY allow rule
                    // matches the operation, skip the implicit Deny.
                    if allow_list.iter().any(|a| glob_match(a, operation)) {
                        return PolicyDecision::Allow;
                    }
                }
            }
        }
        PolicyDecision::Allow
    }

    pub fn default_policy() -> SecurityPolicy {
        SecurityPolicy::default()
    }
}

#[tauri::command]
pub async fn policy_check_operation(
    state: State<'_, crate::AppState>,
    zone: String,
    operation: String,
) -> Result<String, String> {
    let decision = state.policy_engine.check_zone(&zone, &operation);
    serde_json::to_string(&decision).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn policy_reload(
    _state: State<'_, crate::AppState>,
    _app: tauri::AppHandle,
) -> Result<(), String> {
    // Plan 056 §6.2 — reload stub. The inline default is loaded at
    // setup() time. v1.0.31+ may move the engine into Mutex<>
    // so runtime reloads from a file path work.
    Ok(())
}

/// Plan 056 §6.2 — tiny glob matcher for policy rules. Supports
/// `*` (any chars) and `?` (single char). No character classes.
fn glob_match(pattern: &str, value: &str) -> bool {
    if pattern == value {
        return true;
    }
    let p = pattern.as_bytes();
    let v = value.as_bytes();
    glob_dispatch(p, 0, v, 0)
}

fn glob_dispatch(p: &[u8], pi: usize, v: &[u8], vi: usize) -> bool {
    if pi == p.len() {
        return vi == v.len();
    }
    match p[pi] {
        b'*' => {
            for k in vi..=v.len() {
                if glob_dispatch(p, pi + 1, v, k) {
                    return true;
                }
            }
            false
        }
        b'?' => vi < v.len() && glob_dispatch(p, pi + 1, v, vi + 1),
        c => vi < v.len() && c == v[vi] && glob_dispatch(p, pi + 1, v, vi + 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_matches_literal() {
        assert!(glob_match("foo", "foo"));
        assert!(!glob_match("foo", "bar"));
    }

    #[test]
    fn glob_matches_star() {
        assert!(glob_match("exec:sudo *", "exec:sudo rm"));
        assert!(glob_match("exec:rm -rf /*", "exec:rm -rf /etc"));
        assert!(!glob_match("exec:sudo *", "exec:su"));
    }

    #[test]
    fn glob_matches_question() {
        assert!(glob_match("a?c", "abc"));
        assert!(!glob_match("a?c", "ac"));
    }

    #[test]
    fn check_zone_uses_glob() {
        let mut eng = PolicyEngine::new();
        eng.load_inline_default();
        // exec:sudo * is in the default DENY list (matches anything
        // starting with `exec:sudo `). Confirm list is for less
        // dangerous ops like sh -c.
        assert_eq!(
            eng.check_zone("default", "exec:sudo apt install"),
            PolicyDecision::Deny
        );
        assert_eq!(
            eng.check_zone("default", "path:$HOME/.ssh"),
            PolicyDecision::Deny
        );
        assert_eq!(
            eng.check_zone("default", "tool:read-file"),
            PolicyDecision::Allow
        );
        // exec:sh -c * is in the CONFIRM list — high risk but
        // not always blocked.
        assert_eq!(
            eng.check_zone("default", "exec:sh -c 'rm foo'"),
            PolicyDecision::Confirm
        );
    }
}