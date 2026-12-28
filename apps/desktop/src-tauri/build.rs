//! build.rs — Tauri 2 build script for the ClawDao desktop crate.
//!
//! Responsibilities:
//!   1. Drive Tauri 2's `tauri-build` to read `tauri.conf.json`, embed
//!      the resource list, capabilities, and updater metadata.
//!   2. (Windows only) Stage the embedded `bun.exe` sidecar from the
//!      source resource tree into `<target>/<profile>/embedded/...`
//!      and emit `EMBEDDED_AGENT_SERVER_BIN_DIR` so the runtime can
//!      launch the COPY. See `stage_embedded_binaries` below for the
//!      full rationale.
//!
//! Release: the staged copy is unused by the bundled installer — the
//! Tauri resource bundler copies the *source* tree into
//! `<resource_dir>/embedded/...` per `tauri.conf.json`'s
//! `bundle.resources`, and `resolve_bin` in `service_loader.rs` falls
//! back to that path when the override env var's file is absent (which
//! is the case on the user's installed machine).

fn main() {
    tauri_build::build();
    stage_embedded_binaries();
}

/// Copy the embedded sidecar binary to a build-time location outside
/// the source tree, and tell the runtime about the staged copy.
///
/// Why: on Windows, the runtime launches `bin/bun.exe` from the source
/// path `apps/desktop/src-tauri/resources/embedded/agent-server/bin/bun.exe`.
/// tauri-build emits `cargo:rerun-if-changed=...bin/bun.exe` for that
/// source because of the `bundle.resources` mapping in
/// `tauri.conf.json`. The running bun.exe holds an exclusive handle on
/// the source, so the next cargo rebuild (triggered by any watched
/// file change) hits os error 32 (ERROR_SHARING_VIOLATION). Staging a
/// copy in `target/` decouples the runtime path from the watched
/// source path — the running app holds the COPY, cargo stat()s the
/// SOURCE.
///
/// Cross-platform: macOS / Linux don't suffer this lock conflict
/// (POSIX allows concurrent readers + the runtime doesn't take an
/// exclusive handle on the source), so we skip the copy on those
/// platforms entirely. No env var is set, so `resolve_bin` falls
/// through to its original behavior unchanged.
///
/// Release: the staged copy lives under `target/release/`, which
/// doesn't exist on the user's machine. The runtime's
/// `override_path.exists()` check fails, and `resolve_bin` falls back
/// to `<resource_dir>/embedded/...` — the path the bundler actually
/// populated. Net effect: zero impact on the packaged installer.
fn stage_embedded_binaries() {
    // Cross-platform gate. Mac/Linux: no-op, return early.
    if !cfg!(target_os = "windows") {
        return;
    }

    use std::env;
    use std::fs;
    use std::path::PathBuf;

    // OUT_DIR = target/<profile>/build/<crate-hash>/out  (default build)
    //         or target/<triple>/<profile>/build/<crate-hash>/out  (--target)
    // In both cases, `.ancestors().nth(3)` lands us on the profile dir
    // (the dir that contains `build/`), which is the right place to
    // drop our `embedded/` subdir.
    let out_dir = match env::var("OUT_DIR") {
        Ok(v) => PathBuf::from(v),
        Err(_) => return,
    };
    let profile_dir = match out_dir.ancestors().nth(3) {
        Some(p) => p.to_path_buf(),
        None => return,
    };

    // Source path: relative to the manifest dir, which is apps/desktop/src-tauri/.
    //
    // ⭐ plan 076 S1.1：核心服务树已从 `resources/embedded/agent-server/`
    //    迁到仓库的 `packages/clawdao/`（npm 包 = 源码即发布物）。
    //    ⇒ 这里的**源**路径变了，但**目标**路径不变 ——
    //    运行时仍按 `<resource_dir>/embedded/agent-server/bin/` 找二进制
    //    （那是 tauri.conf.json 的 bundle.resources 映射决定的），
    //    暂存副本的相对布局也必须保持一致。
    let bin_rel = "bin/bun.exe";
        //   ⚠️ 上溯**三**级才到仓库根：build script 的 cwd 是 crate 根
    //   （`apps/desktop/src-tauri/`）⇒ `../../` 只到 `apps/`。
    let src = PathBuf::from("../../../packages/clawdao").join(bin_rel);
    if !src.exists() {
        // setup-embedded-services.cjs hasn't run yet, or this is a
        // clean checkout without bundled binaries. The runtime falls
        // back to its normal resolution; do not fail the build.
        return;
    }

    let dst = profile_dir
        .join("embedded")
        .join("agent-server")
        .join(bin_rel);
    if let Some(parent) = dst.parent() {
        let _ = fs::create_dir_all(parent);
    }
    match fs::copy(&src, &dst) {
        Ok(_) => {
            if let Some(dir) = dst.parent() {
                println!(
                    "cargo:rustc-env=EMBEDDED_AGENT_SERVER_BIN_DIR={}",
                    dir.display()
                );
            }
            // Tell cargo to re-run this script when the source bun.exe
            // changes (so a freshly-updated sidecar is re-staged).
            println!("cargo:rerun-if-changed={}", src.display());
        }
        Err(e) => {
            // Don't fail the build — the runtime falls back to the
            // resource_dir path. We log via `cargo:warning=` so the
            // message surfaces in `cargo build -v` without aborting.
            println!(
                "cargo:warning=build.rs: failed to copy {} to {}: {}",
                src.display(),
                dst.display(),
                e
            );
        }
    }
}
