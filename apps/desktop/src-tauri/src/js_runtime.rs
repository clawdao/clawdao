//! JS runtime resolution — **the single source of truth** for
//! "which JavaScript runtime binary do we spawn our sidecars with".
//!
//! ## Why this module exists (v1.0.34 plan 096)
//!
//! `im_gateway.rs` used to do `Command::new("node")` — a **bare name**, so
//! the OS resolved it through `PATH`. A packaged `.app` launched from
//! Finder / Dock inherits a minimal `PATH`:
//!
//! ```text
//! PATH=/usr/bin:/bin:/usr/sbin:/sbin
//! ```
//!
//! On such a `PATH` there is **no node at all** (the user's node usually
//! lives in `~/.nvm/versions/node/<v>/bin/node`, which is never on the
//! default `PATH`). `Command::spawn` then fails with
//!
//! ```text
//! Failed to spawn sidecar: No such file or directory (os error 2)
//! ```
//!
//! — the error the user reported. The desktop app **already ships** a bun
//! runtime (`Resources/embedded/agent-server/bin/bun`), so the fix is to
//! resolve the runtime the same way the agent-server does instead of
//! assuming the user's machine has node.
//!
//! ## Rules
//!
//! * **One runtime, everywhere** — the IM sidecar and the module bus
//!   must be spawned with the *same* resolved runtime (no "two
//!   implementations coexisting" split between dev and release; same
//!   decision plan 076 already made for the agent-server).
//! * **Never depend on the user's `PATH`** in a packaged build — the
//!   bundled runtime wins.
//! * **Fail loudly** — when nothing resolves, the error must list every
//!   candidate we tried. `os error 2` alone is unactionable.
//!
//! ## Candidate order
//!
//! | # | Candidate | Origin | Notes |
//! |---|---|---|---|
//! | 1 | `<resource_dir>/embedded/agent-server/bin/bun[.exe]` | `bundled` | production `.app` — already shipped, zero extra size |
//! | 2 | `<ancestor>/packages/clawdao/bin/bun[.exe]` | `dev-tree` | dev / `cargo run` |
//! | 3 | `<dir>/node[.exe]` for every `PATH` entry | `path` | dev fallback |
//! | 4 | well-known absolute paths (homebrew, `/usr/local`, `/usr/bin`, nvm, …) | `known-path` | GUI-launched dev builds |

use std::path::{Path, PathBuf};

/// A resolved JavaScript runtime binary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsRuntime {
    /// Absolute path (or bare name, for `PATH` hits) of the runtime binary.
    pub bin: String,
    /// Which candidate rule produced it — used in logs and error messages
    /// so a user can tell "bundled runtime" from "your system node".
    pub origin: &'static str,
}

/// File name of the bun binary on this platform.
fn bun_file_name() -> &'static str {
    if cfg!(windows) {
        "bun.exe"
    } else {
        "bun"
    }
}

/// File name of the node binary on this platform.
fn node_file_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// Well-known absolute locations of a node binary.
///
/// Covers the two common "GUI app can't see my node" shapes:
/// * system-wide installs (homebrew / `/usr/local` / `/usr/bin`);
/// * nvm, whose per-version dirs are **not** on the default `PATH`
///   (`~/.nvm/versions/node/<version>/bin/node`).
fn known_node_paths() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let name = node_file_name();

    for p in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
        "/snap/bin/node",
    ] {
        out.push(PathBuf::from(p));
    }

    if let Some(home) = dirs::home_dir() {
        out.push(home.join(".local/bin").join(name));
        out.push(home.join(".nvm/versions/node/current/bin").join(name));
        // nvm keeps one dir per installed version — pick the highest
        // version directory when `current` is missing (nvm's `current`
        // symlink only exists after `nvm use`).
        let versions_dir = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&versions_dir) {
            let mut versions: Vec<PathBuf> = entries
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            // Sort by version-ish descending: `v24.21.0` > `v9.11.2`
            // lexicographically, so a plain reverse sort is good enough.
            versions.sort();
            versions.reverse();
            for v in versions {
                out.push(v.join("bin").join(name));
            }
        }
    }

    out
}

/// Every candidate we would try, in priority order.
///
/// `prefer_resource_dir` decides whether the **bundled** runtime (inside the
/// app's resource dir) outranks the **dev tree** one:
///
/// * `true` (release) — the `.app`'s own resources win.
/// * `false` (debug / `tauri dev`) — the **repo tree** wins, because in dev
///   Tauri's `resource_dir()` points at the **cargo target dir**, which is a
///   *build leftover*. Measured on a real checkout: the dev copy of
///   `embedded/agent-server/bin/bun` was two months stale while the repo's
///   `packages/clawdao/bin/bun` was current ⇒ dev would silently run an
///   old runtime.
///
/// Exposed so the error message can list them (and so tests can assert
/// the ordering deterministically, independent of the build profile).
pub fn js_runtime_candidates_ordered(
    resource_dir: Option<&Path>,
    prefer_resource_dir: bool,
) -> Vec<(PathBuf, &'static str)> {
    let mut out: Vec<(PathBuf, &'static str)> = Vec::new();

    let bundled = |out: &mut Vec<(PathBuf, &'static str)>| {
        if let Some(rd) = resource_dir {
            out.push((
                rd.join("embedded")
                    .join("agent-server")
                    .join("bin")
                    .join(bun_file_name()),
                "bundled",
            ));
        }
    };

    // 1. bundled runtime shipped inside the .app
    if prefer_resource_dir {
        bundled(&mut out);
    }

    // 2. dev tree: <repo>/packages/clawdao/bin/bun
    let mut probes: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        probes.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            probes.push(parent.to_path_buf());
        }
    }
    for probe in probes {
        let mut dir: Option<&Path> = Some(probe.as_path());
        while let Some(d) = dir {
            out.push((
                d.join("packages")
                    .join("clawdao")
                    .join("bin")
                    .join(bun_file_name()),
                "dev-tree",
            ));
            dir = d.parent();
        }
    }

    if !prefer_resource_dir {
        bundled(&mut out);
    }

    // 3. node on PATH
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            out.push((dir.join(node_file_name()), "path"));
        }
    }

    // 4. well-known absolute paths
    for p in known_node_paths() {
        out.push((p, "known-path"));
    }

    out
}

/// Whether the app's own **resource dir** should outrank the repo tree.
///
/// ⭐ The repo's established dev/prod discriminator (`gateway_port.rs`):
/// `tauri dev` is a **debug** build, `tauri build` is a **release** build.
///
/// * release → `resource_dir()` = `.app/Contents/Resources` ⇒ bundled runtime ✓
/// * debug   → `resource_dir()` = **cargo target dir** ⇒ a stale build
///   leftover ⇒ the repo tree is the fresher source of truth.
pub fn prefer_resource_dir() -> bool {
    !cfg!(debug_assertions)
}

/// Resolve the JavaScript runtime to spawn sidecars with.
///
/// Returns the **first** candidate that exists as a file. `None` means no
/// runtime could be found at all — callers must surface the full candidate
/// list (see [`js_runtime_diagnostic`]) so the user can act on it.
pub fn resolve_js_runtime(resource_dir: Option<&Path>) -> Option<JsRuntime> {
    resolve_js_runtime_with(resource_dir, prefer_resource_dir())
}

/// Profile-independent variant of [`resolve_js_runtime`] (tests use it to
/// pin the ordering deterministically).
pub fn resolve_js_runtime_with(
    resource_dir: Option<&Path>,
    prefer_resource_dir: bool,
) -> Option<JsRuntime> {
    js_runtime_candidates_ordered(resource_dir, prefer_resource_dir)
        .into_iter()
        .find(|(path, _)| path.is_file())
        .map(|(path, origin)| JsRuntime {
            bin: path.to_string_lossy().into_owned(),
            origin,
        })
}

/// Human-readable diagnostic used when no runtime could be resolved.
///
/// Deliberately explicit: the original failure (`os error 2`) gave the user
/// nothing to act on.
pub fn js_runtime_diagnostic(resource_dir: Option<&Path>) -> String {
    let candidates = js_runtime_candidates_ordered(resource_dir, prefer_resource_dir());
    let mut msg = String::from(
        "未找到可用的 JavaScript 运行时（sidecar 无法启动）。已尝试以下候选路径：\n",
    );
    for (path, origin) in &candidates {
        msg.push_str(&format!("  - [{}] {}\n", origin, path.display()));
    }
    msg.push_str(
        "\n提示：打包版 .app 自带 bun 运行时（Resources/embedded/agent-server/bin/bun），\n\
         若该路径不存在，说明 .app 构建产物不完整，请重新安装最新版本。\n\
         开发环境可安装 Node.js 或 Bun，或执行 `yarn rebuild` 重新准备运行时。",
    );
    msg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_runtime_wins_over_everything() {
        let tmp = std::env::temp_dir().join("clawdao-js-runtime-test");
        let bun = tmp.join("embedded/agent-server/bin").join(bun_file_name());
        std::fs::create_dir_all(bun.parent().unwrap()).unwrap();
        std::fs::write(&bun, b"#!/bin/sh\nexit 0\n").unwrap();

        let rt = resolve_js_runtime_with(Some(&tmp), true)
            .expect("bundled bun should resolve");
        assert_eq!(rt.origin, "bundled");
        assert_eq!(rt.bin, bun.to_string_lossy());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// ⭐ v1.0.34 plan 096 W4 — **dev 形态**：debug 构建下 `resource_dir`
    /// 指向 **cargo target 目录**（构建残留，实测比仓库里那份旧两个月）
    /// ⇒ dev 必须优先用**仓库树**。
    #[test]
    fn dev_tree_wins_when_resource_dir_is_a_build_leftover() {
        let tmp = std::env::temp_dir().join("clawdao-js-runtime-dev");
        let bun = tmp.join("embedded/agent-server/bin").join(bun_file_name());
        std::fs::create_dir_all(bun.parent().unwrap()).unwrap();
        std::fs::write(&bun, b"#!/bin/sh\nexit 0\n").unwrap();

        // dev 模式（prefer_resource_dir = false）⇒ 仓库树优先
        let candidates = js_runtime_candidates_ordered(Some(&tmp), false);
        let first = candidates
            .iter()
            .find(|(path, _)| path.is_file())
            .expect("应能找到一个存在的候选");
        assert_ne!(
            first.1,
            "bundled",
            "dev 模式下不该用 resource_dir 里的构建残留（cargo target 目录）"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn candidate_order_puts_bundled_first() {
        let tmp = std::env::temp_dir().join("clawdao-js-runtime-order");
        let candidates = js_runtime_candidates_ordered(Some(&tmp), true);
        assert_eq!(candidates[0].1, "bundled");
        assert!(candidates[0].0.ends_with(bun_file_name()));
        // dev-tree / path / known-path must all be represented
        let origins: Vec<&str> = candidates.iter().map(|(_, o)| *o).collect();
        assert!(origins.contains(&"dev-tree"));
        assert!(origins.contains(&"path") || origins.contains(&"known-path"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn diagnostic_lists_candidates() {
        let msg = js_runtime_diagnostic(None);
        assert!(msg.contains("未找到可用的 JavaScript 运行时"));
        assert!(msg.contains("候选路径"));
        // The message must be actionable — it names the bundled runtime.
        assert!(msg.contains("embedded/agent-server/bin"));
    }

    /// ⭐ v1.0.34 plan 096 W2 — **形态守卫**：sidecar 的 spawn 点不得再用
    /// 裸 `node`。
    ///
    /// 解析器的单测证明不了「调用方真的用了它」—— 有人把
    /// `Command::new(&runtime.bin)` 改回 `Command::new("node")`，
    /// 所有单测照样全绿，但打包版又回到 ENOENT。
    ///
    /// ⚠️ 必须**先剥注释**再匹配：源码注释里就写着那个反面示例
    ///    （本仓 Δ155 / Δ164 / fix-39 三次踩过「读源码不剥注释」的坑）。
    fn strip_rust_comments(src: &str) -> String {
        src.lines()
            .map(|line| {
                // 朴素地去掉行注释。字符串字面量里出现 `//`（如 "ws://…"）
                // 会让这一行被截短 —— 对本守卫无害（我们只找 spawn 调用）。
                match line.find("//") {
                    Some(i) => &line[..i],
                    None => line,
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn sidecar_spawn_must_not_use_bare_node() {
        let src = strip_rust_comments(include_str!("im_gateway.rs"));
        assert!(
            !src.contains("Command::new(\"node\")"),
            "im_gateway.rs 又出现了裸 `Command::new(\"node\")` ⇒ 打包版 .app 的 \
             PATH 上没有 node，spawn 必然 ENOENT（用户报的 os error 2）。\
             请改用 `Command::new(&runtime.bin)`（runtime 来自 resolve_js_runtime）。"
        );
        assert!(
            src.contains("Command::new(&runtime.bin)"),
            "im_gateway.rs 的 spawn 点没有使用解析出来的 runtime。"
        );
    }

    /// 同样地，总线的 spawn 点也必须用解析出来的 runtime。
    #[test]
    fn server_runtime_spawn_must_not_use_bare_node() {
        let src = strip_rust_comments(include_str!("lib.rs"));
        assert!(
            !src.contains("Command::new(\"node\")"),
            "lib.rs 又出现了裸 `Command::new(\"node\")` ⇒ 总线在打包版起不来。"
        );
        assert!(
            src.contains("Command::new(&runtime.bin)"),
            "lib.rs 的 server-runtime spawn 点没有使用解析出来的 runtime。"
        );
    }
}
