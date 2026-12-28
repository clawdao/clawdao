//! service_loader.rs — load embedded-service manifests from disk.
//!
//! A "service" is a bundled sidecar described by a `manifest.json`
//! under `resources/embedded/<name>/manifest.json`. Two kinds of
//! manifests exist:
//!
//!   1. **Bundled** — shipped inside the .app under
//!      `<resource_dir>/embedded/<name>/manifest.json`. These are
//!      always auto-started.
//!   2. **Runtime-loaded** — user-placed at
//!      `~/.clawdao/services/<name>.json`. These are registered with
//!      the service registry but only auto-started if
//!      `manifest.lifecycle.autoStart == true`.
//!
//! The runtime-loaded variants support an additional `runtime: "remote"`
//! kind where the sidecar is not spawned at all — the Rust side just
//! proxies HTTP requests to `manifest.proxyBaseUrl`.
//!
//! ponytail: parsing is hand-rolled (not serde_json::from_value with a
//! derived struct) so we can pick-and-choose the fields we care about
//! without inventing a complete schema type for every possible variant.
//! The function returns a flat `ServiceManifest` that's good enough for
//! spawning; the rich schema validation lives in the JS-side
//! `scripts/validate-service-config.mjs` validator.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ServiceRuntime {
    Bun,
    Node,
    /// Service is a remote HTTP endpoint; Rust just proxies to it.
    /// `proxyBaseUrl` must be set when this is selected.
    Remote,
}

impl ServiceRuntime {
    fn from_str(s: &str) -> Self {
        match s {
            "bun" => ServiceRuntime::Bun,
            "node" => ServiceRuntime::Node,
            "remote" => ServiceRuntime::Remote,
            other => {
                eprintln!(
                    "[service_loader] unknown runtime {:?}, defaulting to Bun",
                    other
                );
                ServiceRuntime::Bun
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct ServiceManifest {
    pub name: String,
    pub version: String,
    #[allow(dead_code)] // exposed for future UI / proxy inspection
    pub description: Option<String>,
    pub runtime: ServiceRuntime,
    /// Path to the entry script, relative to the service directory.
    /// `None` for `runtime = Remote`.
    pub entry: Option<String>,
    /// Port the service listens on (or — for Remote — the local port
    /// to bind on top of). Read from `manifest.ports.default`.
    pub port: u16,
    /// ⭐ v1.0.33：**开发态**端口（`manifest.ports.dev`）。
    ///
    /// dev 与生产**必须**用不同端口 —— 共用时 `tauri dev` 启动会按
    /// 「端口被占 ⇒ 清掉占用者」的逻辑把**生产实例的 sidecar 杀了**
    /// （归属判定只看「是不是自家进程」，生产实例也是自家进程）。
    /// 详见 `crate::gateway_port`。
    pub dev_port: Option<u16>,
    /// Hostname the service binds on. Defaults to "127.0.0.1".
    pub hostname: String,
    /// For bundled services: absolute path of the directory holding
    /// `manifest.json`. For runtime-loaded: path to the JSON file itself.
    pub root: PathBuf,
    /// True when this manifest was loaded from the bundled resource_dir
    /// (vs `~/.clawdao/services/*.json`).
    #[allow(dead_code)]
    pub bundled: bool,
    /// `runtime = Remote` only: upstream URL the Rust proxy forwards to.
    #[allow(dead_code)]
    pub proxy_base_url: Option<String>,
    /// Whether to auto-start on app launch. Defaults to true for
    /// bundled services, false for runtime-loaded.
    pub auto_start: bool,
    /// Free-form env vars to inject when spawning.
    pub env: HashMap<String, String>,
    /// Raw manifest, preserved for inspection.
    pub raw: Value,
}

impl ServiceManifest {
    /// Look up the binary path for the current host under
    /// `manifest.platforms.<os>.bin` (or
    /// `manifest.platforms.<os>.arch.<arch>` if present).
    ///
    /// On Windows dev builds, `EMBEDDED_AGENT_SERVER_BIN_DIR` is set
    /// by `build.rs` to a path under `<target>/<profile>/embedded/`
    /// where `bin/bun.exe` has been staged. When that env var is set
    /// AND the staged copy exists, we use it instead of the source
    /// path — the source is the same file tauri-build watches for
    /// `cargo:rerun-if-changed`, and launching the source bun.exe
    /// holds an exclusive handle that breaks the next incremental
    /// rebuild with os error 32 (ERROR_SHARING_VIOLATION). On macOS,
    /// Linux, and Windows release the env var is unset or the
    /// override path is absent, so the original `<root>/bin/...`
    /// path is returned unchanged.
    pub fn resolve_bin(&self, host_os: &str, host_arch: &str) -> Option<PathBuf> {
        let rel = self.resolve_bin_rel(host_os, host_arch)?;
        let override_dir = option_env!("EMBEDDED_AGENT_SERVER_BIN_DIR");
        self.resolve_bin_with_override(&rel, override_dir)
    }

    /// Pull the bin path (relative to the manifest root) out of the
    /// raw JSON. Pulled out of `resolve_bin` so the override layer
    /// below can be tested independently of the manifest-parse
    /// logic.
    fn resolve_bin_rel(&self, host_os: &str, host_arch: &str) -> Option<String> {
        let platforms = self.raw.get("platforms")?.as_object()?;
        let os_entry = platforms.get(host_os)?.as_object()?;
        let arch_map = os_entry.get("arch").and_then(|v| v.as_object());
        if let Some(map) = arch_map {
            if let Some(p) = map.get(host_arch).and_then(|v| v.as_str()) {
                return Some(p.to_string());
            }
        }
        os_entry
            .get("bin")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    }

    /// Resolve the bin to either the staged override (when present)
    /// or the original `<root>/<rel>` path. `override_dir` is the
    /// directory set by `EMBEDDED_AGENT_SERVER_BIN_DIR`; the staged
    /// file lives at `<override_dir>/<file_name_of_rel>`.
    fn resolve_bin_with_override(
        &self,
        rel: &str,
        override_dir: Option<&str>,
    ) -> Option<PathBuf> {
        let resolved = self.root.join(rel);
        if let Some(dir) = override_dir {
            if let Some(name) = std::path::Path::new(rel).file_name() {
                let staged = std::path::Path::new(dir).join(name);
                if staged.exists() {
                    return Some(staged);
                }
            }
        }
        Some(resolved)
    }
}

/// Read a `manifest.json` and produce a `ServiceManifest`.
///
/// `root` is the directory holding `manifest.json` for bundled services,
/// or the parent of the JSON file for runtime-loaded services.
/// `bundled` distinguishes the two paths.
pub fn load_manifest_from_file(path: &Path, bundled: bool) -> Result<ServiceManifest, String> {
    let raw_str = std::fs::read_to_string(path)
        .map_err(|e| format!("read {}: {}", path.display(), e))?;
    let raw: Value = serde_json::from_str(&raw_str)
        .map_err(|e| format!("parse {}: {}", path.display(), e))?;

    let name = raw
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("{}: missing required key 'name'", path.display()))?
        .to_string();
    let version = raw
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("0.0.0")
        .to_string();
    let description = raw
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let runtime = ServiceRuntime::from_str(
        raw.get("runtime")
            .and_then(|v| v.as_str())
            .unwrap_or("bun"),
    );
    let entry = raw
        .get("entry")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let port = raw
        .get("ports")
        .and_then(|p| p.get("default"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u16)
        .or_else(|| {
            // Fallback: read `PORT` from env block if present.
            raw.get("env")
                .and_then(|e| e.get("PORT"))
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<u16>().ok())
        })
        .unwrap_or(18790);
    // ⭐ v1.0.33：开发态端口（`ports.dev`）—— 没有它，dev 与生产就会抢同一个
    // 端口 ⇒ `tauri dev` 一启动就把生产实例的 sidecar 杀掉。
    let dev_port = raw
        .get("ports")
        .and_then(|p| p.get("dev"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u16);
    let hostname = raw
        .get("env")
        .and_then(|e| e.get("HOSTNAME"))
        .and_then(|v| v.as_str())
        .unwrap_or("127.0.0.1")
        .to_string();
    let proxy_base_url = raw
        .get("proxyBaseUrl")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let auto_start = raw
        .get("lifecycle")
        .and_then(|l| l.get("autoStart"))
        .and_then(|v| v.as_bool())
        .unwrap_or(bundled);

    let mut env = HashMap::new();
    if let Some(obj) = raw.get("env").and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                env.insert(k.clone(), expand_env_placeholders(s));
            }
        }
    }

    let root = if bundled {
        path.parent()
            .ok_or_else(|| format!("{}: no parent dir", path.display()))?
            .to_path_buf()
    } else {
        path.parent()
            .ok_or_else(|| format!("{}: no parent dir", path.display()))?
            .to_path_buf()
    };

    Ok(ServiceManifest {
        name,
        version,
        description,
        runtime,
        entry,
        port,
        dev_port,
        hostname,
        root,
        bundled,
        proxy_base_url,
        auto_start,
        env,
        raw,
    })
}

/// Expand `${HOME}`, `${PORT}`, etc. in a string. Unknown placeholders
/// are left as-is so we don't silently corrupt paths.
fn expand_env_placeholders(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'$' && bytes[i + 1] == b'{' {
            // Find the closing brace.
            if let Some(end) = s[i + 2..].find('}') {
                let key = &s[i + 2..i + 2 + end];
                match std::env::var(key) {
                    Ok(val) => out.push_str(&val),
                    Err(_) => {
                        // Leave the placeholder as-is so config errors
                        // are diagnosable rather than silently dropped.
                        out.push_str(&s[i..i + 2 + end + 1]);
                    }
                }
                i += 2 + end + 1;
                continue;
            }
        }
        out.push(s[i..].chars().next().unwrap());
        i += s[i..].chars().next().unwrap().len_utf8();
    }
    out
}

/// Discover every bundled service manifest under
/// `<resource_dir>/embedded/*/manifest.json` and parse each one.
#[allow(dead_code)] // exposed for future Phase 1.5 wiring
pub fn discover_bundled_services(resource_dir: &Path) -> Vec<ServiceManifest> {
    let embedded = resource_dir.join("embedded");
    let entries = match std::fs::read_dir(&embedded) {
        Ok(e) => e,
        Err(err) => {
            eprintln!(
                "[service_loader] no embedded dir at {} ({})",
                embedded.display(),
                err
            );
            return Vec::new();
        }
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let manifest_path = entry.path().join("manifest.json");
        if !manifest_path.exists() {
            eprintln!(
                "[service_loader] skipping {} (no manifest.json)",
                entry.path().display()
            );
            continue;
        }
        match load_manifest_from_file(&manifest_path, true) {
            Ok(m) => out.push(m),
            Err(e) => eprintln!("[service_loader] {}: {}", manifest_path.display(), e),
        }
    }
    out
}

// ⭐ 2026-10-22 / plan 076 W4：`discover_runtime_services` 已随
//   `commands/services.rs` 的退役而**没有调用方**了
//   （那 5 条 `*_services` 命令现在都由 sidecar 托管）⇒ 删除，避免留下死代码。
//
//   ⚠️ 但 `~/.clawdao/services/*.json` 这份**清单本身**仍然有效：
//   sidecar 的 `commands/services.ts` 读的是同一份清单 ⇒ 数据源没变。

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn expand_replaces_known_env_var() {
        std::env::set_var("FOO_TEST_X", "hello");
        assert_eq!(expand_env_placeholders("a ${FOO_TEST_X} b"), "a hello b");
    }

    #[test]
    fn expand_leaves_unknown_placeholder() {
        assert_eq!(
            expand_env_placeholders("a ${NOT_SET_XYZ} b"),
            "a ${NOT_SET_XYZ} b"
        );
    }

    #[test]
    fn expand_passthrough_when_no_placeholder() {
        assert_eq!(expand_env_placeholders("/literal/path"), "/literal/path");
    }

    // ── resolve_bin_with_override ────────────────────────────────────
    //
    // These cover the Windows-dev override path. The test creates a
    // real file in a per-process temp dir so the `exists()` check
    // inside the function is exercised end-to-end. Cleanup happens
    // at the end of each test.

    /// Build a minimal `ServiceManifest` whose `resolve_bin_rel`
    /// returns the given `bin_rel` (for win32/x86_64) and whose
    /// `root` is the supplied path. Other fields are zeroed.
    fn make_test_manifest(root: PathBuf, bin_rel: &str) -> ServiceManifest {
        let raw = serde_json::json!({
            "platforms": { "win32": { "bin": bin_rel } }
        });
        ServiceManifest {
            name: "test".into(),
            version: "0.0.0".into(),
            description: None,
            runtime: ServiceRuntime::Bun,
            entry: None,
            port: 0,
            dev_port: None,
            hostname: "127.0.0.1".into(),
            root,
            bundled: false,
            proxy_base_url: None,
            auto_start: false,
            env: HashMap::new(),
            raw,
        }
    }

    /// Allocate a unique temp dir for one test. The `pid` +
    /// `AtomicU64` counter guards against concurrent tests in the
    /// same process picking the same path.
    fn unique_temp_subdir(label: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        std::env::temp_dir()
            .join(format!("clawdao-resolve-bin-test-{}-{}-{}", std::process::id(), n, label))
    }

    #[test]
    fn resolve_bin_uses_staged_copy_when_override_file_exists() {
        // Set up a staging dir mirroring build.rs's output:
        //   <staging>/agent-server/bin/bun.exe
        // build.rs puts the bin under `<staging>/bin/bun.exe` (the
        // override dir is the immediate parent of the bin), so the
        // staged file is at `<override>/bun.exe`.
        let staging = unique_temp_subdir("override-hit");
        let staged_bin = staging.join("bun.exe");
        fs::create_dir_all(&staging).unwrap();
        fs::write(&staged_bin, b"fake bun").unwrap();

        let manifest = make_test_manifest(
            PathBuf::from("/nonexistent/source/agent-server"),
            "bin/bun.exe",
        );

        let result = manifest.resolve_bin_with_override(
            "bin/bun.exe",
            Some(staging.to_str().unwrap()),
        );
        assert_eq!(result, Some(staged_bin), "override should win");

        fs::remove_dir_all(&staging).ok();
    }

    #[test]
    fn resolve_bin_falls_back_when_override_file_missing() {
        // Override dir set but doesn't contain the bin file. We must
        // return the original `<root>/<rel>` path unchanged.
        let staging = unique_temp_subdir("override-miss");
        fs::create_dir_all(&staging).unwrap(); // exists, but no bun.exe inside

        let root = PathBuf::from("/some/source/agent-server");
        let manifest = make_test_manifest(root.clone(), "bin/bun.exe");

        let result = manifest.resolve_bin_with_override(
            "bin/bun.exe",
            Some(staging.to_str().unwrap()),
        );
        assert_eq!(result, Some(root.join("bin/bun.exe")));

        fs::remove_dir_all(&staging).ok();
    }

    #[test]
    fn resolve_bin_falls_back_when_no_override_env() {
        // No override env (Mac / Linux / Windows release) — original
        // path is returned verbatim.
        let root = PathBuf::from("/some/source/agent-server");
        let manifest = make_test_manifest(root.clone(), "bin/bun.exe");

        let result = manifest.resolve_bin_with_override("bin/bun.exe", None);
        assert_eq!(result, Some(root.join("bin/bun.exe")));
    }

    #[test]
    fn resolve_bin_uses_arch_specific_override_path() {
        // The override is the immediate parent of the bin file, so
        // arch-specific bins (darwin uses `bin/bun`, win32 uses
        // `bin/bun.exe`) are picked up by file_name(), not by the
        // full `rel` path. Verify with a different file_name.
        let staging = unique_temp_subdir("arch-specific");
        let staged_bin = staging.join("bun");
        fs::create_dir_all(&staging).unwrap();
        fs::write(&staged_bin, b"fake bun").unwrap();

        let manifest = make_test_manifest(
            PathBuf::from("/nonexistent/source/agent-server"),
            "bin/bun",
        );

        let result = manifest.resolve_bin_with_override(
            "bin/bun",
            Some(staging.to_str().unwrap()),
        );
        assert_eq!(result, Some(staged_bin));

        fs::remove_dir_all(&staging).ok();
    }
}
