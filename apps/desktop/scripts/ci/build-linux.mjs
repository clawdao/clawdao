#!/usr/bin/env node
/**
 * Cross-platform Tauri Linux build wrapper with explicit arch.
 *
 * Mirrors build-win.mjs: arch detection → rustup target → tauri build →
 * auto-consolidate. The wrapper exists so that `yarn build:linux` (and
 * `yarn build` on Linux hosts) drop a consolidated `release/<version>/`
 * next to the per-arch `target/<triple>/release/bundle/`, matching the
 * layout that `upload-release.mjs` and `generate-manifest.mjs` already
 * expect (see scripts/upload-release.mjs:107-114 and
 * scripts/generate-manifest.mjs:489-520). Without it, a bare
 * `yarn tauri build` would leave the installer at
 * `target/release/bundle/` only — and consolidate's
 * `autoDetectTriples()` would silently miss it because the default-arch
 * dir has no triple suffix.
 *
 * Usage:
 *   node scripts/ci/build-linux.mjs                # default x64 (host arch detection)
 *   node scripts/ci/build-linux.mjs --arch x64
 *   node scripts/ci/build-linux.mjs --arch arm64
 *
 * Tauri 2 on Linux uses webkit2gtk-4.1. The runner must have:
 *   - Rust toolchain (rustup, cargo)
 *   - webkit2gtk-4.1, libayatana-appindicator3, librsvg2, pkg-config,
 *     build-essential, libssl-dev (see vm-bootstrap.sh)
 *   - rustup target x86_64-unknown-linux-gnu or aarch64-unknown-linux-gnu
 *
 * Host arch detection on Linux is straightforward — `process.arch` is
 * reliable (no WOW64-style rewrites like Windows on ARM). We don't
 * import the Windows-only detect-windows-arch helper here; the one-
 * liner `process.arch === "arm64" ? "arm64" : "x64"` in detectHostArch()
 * below is the entire Linux path.
 *
 * Cross-arch builds (host x86_64 → arm64 target, or vice versa) are
 * gated by `CLAWDAO_ALLOW_LINUX_CROSS=1` — Tauri 2 cannot cross-compile
 * Linux without a cross-toolchain, and the WebKit/ayatana C-deps make
 * the build fragile without one.
 *
 * Exit codes:
 *   0 — success
 *   1 — unsupported arch
 *   2 — host/arch mismatch (Tauri can't cross-compile by default)
 *   3 — required tool missing
 *   4 — tauri build failed
 *   5 — consolidate-bundles failed
 */

import { execSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Side-effect import: loads .env / .env.local / .env.production /
// .env.production.local into process.env so the spawned `yarn tauri
// build` sees the same UPDATER_KEY_B64 / UPDATER_KEY_PASSWORD values
// a developer would expect. See load-build-env.mjs for loading order.
import "./load-build-env.mjs";
// Side-effect import: translates UPDATER_KEY_B64 (just loaded) into
// TAURI_SIGNING_PRIVATE_KEY (+ UPDATER_KEY_PASSWORD →
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD). Without this, Tauri 2 sees the
// embedded `tauri.conf.json -> updater.pubkey` but no private key in
// the env and aborts after a successful Rust compile with:
//   "A public key has been found, but no private key. Make sure to
//    set `TAURI_SIGNING_PRIVATE_KEY` environment variable."
// (Mac and Windows wrappers already import this; this brings Linux
// in lockstep — see v1.0.27 audit docs/guides/2-build-and-release.md
// §12.4 for the canonical incident writeup.)
// Skips with a warning if UPDATER_KEY_B64 is unset, so a keyless
// local build still works (Tauri will simply not sign the manifest).
import "./load-updater-key.mjs";
import { archLabelsForTriple } from "../lib/release-artifacts.mjs";
import { cleanBeforeBuild } from "../lib/build-clean.mjs";
import { detectHostArch as detectHostArchShared } from "../lib/host-arch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");

const ARCHS = {
  x64: {
    triple: "x86_64-unknown-linux-gnu",
    rustupTarget: "x86_64-unknown-linux-gnu",
  },
  arm64: {
    triple: "aarch64-unknown-linux-gnu",
    rustupTarget: "aarch64-unknown-linux-gnu",
  },
};

function parseArgs() {
  const args = process.argv.slice(2);
  let arch = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--arch" && args[i + 1]) {
      arch = args[++i];
    }
  }
  return { arch };
}

function detectHostArch() {
  // 宿主架构以 rustc 的 host triple 为准（lib/host-arch.mjs），不是 Node 的自述。
  //
  // 旧注释说"Linux 上 process.arch 可靠，没有 Windows on ARM 那种 WOW64 改写"
  // —— 这话对**原生** Node 成立，对**跑在模拟层里的 Node** 不成立：
  // aarch64 Linux 上装 x64 Node（box64 / 构建容器 / qemu-user 交叉环境）
  // 时 `process.arch === "x64"`，而 `rustc -vV` 老实说 aarch64-unknown-linux-gnu。
  // 后果与 Windows 那次同构：把原生构建误判成交叉构建，或反过来把
  // `--arch arm64` 拒成跨架构。三个平台共用一份判定，别再各写一行三元式。
  return detectHostArchShared().arch;
}

function ensureRustupTarget(target) {
  // First: does rustup exist? If so, use it for target management.
  const hasRustup = (() => {
    try {
      execSync(`command -v rustup`, { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  if (!hasRustup) {
    // Fallback: apt-installed rustc (Debian/Ubuntu) only supports the
    // host triple. Verify the host triple matches the requested target.
    // If the user wants cross-arch, they need rustup + `rustup target add`.
    let hostTriple = null;
    try {
      const out = execSync(`rustc -vV`, { stdio: "pipe" }).toString();
      hostTriple = out.match(/^host:\s*(\S+)/m)?.[1] ?? null;
    } catch (error) {
      console.error(`[build-linux] Neither rustup nor rustc is on PATH: ${error.message}`);
      console.error(`  Install Rust via https://rustup.rs  OR  apt install rustc cargo`);
      process.exit(3);
    }
    if (hostTriple !== target) {
      console.error(
        `[build-linux] rustup not available; host rustc only supports ${hostTriple}, ` +
          `but build target is ${target}.`,
      );
      console.error(`  Either install rustup (https://rustup.rs) and run:`);
      console.error(`    rustup target add ${target}`);
      console.error(`  Or set --arch to your host arch (${hostTriple.startsWith("aarch64") ? "arm64" : "x64"}).`);
      process.exit(2);
    }
    console.log(
      `[build-linux] rustup not present, but host rustc supports ${hostTriple} natively — using that.`,
    );
    return;
  }

  // Standard rustup path.
  try {
    const installed = execSync(`rustup target list --installed`, { stdio: "pipe" })
      .toString()
      .trim();
    if (!installed.split(/\s+/).includes(target)) {
      console.log(`[build-linux] Installing rustup target ${target}...`);
      execSync(`rustup target add ${target}`, { stdio: "inherit" });
    }
  } catch (error) {
    console.error(`[build-linux] rustup target install failed: ${error.message}`);
    console.error(`  Try: rustup target add ${target}`);
    process.exit(3);
  }
}

/**
 * Best-effort probe for the Tauri 2 Linux runtime deps. Tauri docs
 * (https://v2.tauri.app/start/prerequisites/#linux) require:
 *   - libwebkit2gtk-4.1-dev
 *   - libayatana-appindicator3-dev
 *   - librsvg2-dev
 *   - pkg-config, build-essential, libssl-dev
 *
 * We only check for pkg-config + the .pc files; missing libs surface as
 * a Cargo build failure with a clearer message than a silent Tauri panic.
 */
function checkTauriDeps() {
  const missing = [];
  try {
    execSync(`command -v pkg-config`, { stdio: "ignore" });
  } catch {
    missing.push("pkg-config");
  }
  for (const pkg of ["webkit2gtk-4.1", "ayatana-appindicator3-0.1", "librsvg-2.0"]) {
    try {
      execSync(`pkg-config --exists ${pkg}`, { stdio: "ignore" });
    } catch {
      missing.push(pkg);
    }
  }
  if (missing.length === 0) return;

  console.warn(`[build-linux] WARNING: missing Tauri 2 runtime deps:`);
  for (const m of missing) console.warn(`  - ${m}`);
  console.warn(``);
  console.warn(`  On Debian/Ubuntu, run:`);
  console.warn(`    sudo apt install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev pkg-config build-essential libssl-dev`);
  console.warn(``);
  console.warn(`  On Fedora/RHEL, run:`);
  console.warn(`    sudo dnf install -y webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel pkg-config gcc openssl-devel`);
  console.warn(``);
  console.warn(`  Or use the bootstrap script: bash scripts/lib/vm-bootstrap.sh`);
  // Don't fail here — the Cargo build will fail with a more specific
  // error if the libs are actually missing. This probe is to nudge
  // users to install the deps up-front so they don't lose 10 minutes
  // to a Rust compile before seeing the real error.
}

function runTauriBuild(arch) {
  const cfg = ARCHS[arch];
  // 生产裁剪：`bin/launcher.js` 已内联整个模块图，`deps/node_modules` 的
  // ~1.16 万个文件是纯死重（同 build-win.mjs / build-mac.mjs / build-desktop.mjs）。
  // 真正执行 setup-embedded-services.cjs 的是 Tauri 的 beforeBuildCommand，
  // 它继承本进程 env，所以必须设在 process.env 而不是 spawn 的 env。
  process.env.CLAWDAO_BUNDLE_PRUNE_DEPS = "1";
  // tauri.conf.json hardcodes targets: ["nsis"] (Windows-only). For Linux
  // we explicitly add deb + appimage so the bundler actually produces
  // .deb / .AppImage artifacts. Without this, the Linux build emits only
  // the raw `clawdao` binary under target/<triple>/release/ with no
  // installable artifact, and consolidate-bundles has nothing to copy.
  const tauriArgs = [
    "tauri",
    "build",
    "--target",
    cfg.triple,
    // Only produce .deb — AppImage requires downloading AppRun-aarch64
    // from GitHub which is unreliable from WSL2 (TLS resets mid-download).
    // .deb is the primary Linux installable format anyway. If AppImage
    // is later needed, set BUILDLINUX_APPIMAGE=1 in the env and we'll
    // re-add `,appimage` to the bundles list.
    ...(process.env.BUILDLINUX_APPIMAGE === "1"
      ? ["--bundles", "deb,appimage"]
      : ["--bundles", "deb"]),
  ];
  console.log(`[build-linux] Running: yarn ${tauriArgs.join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawn("yarn", tauriArgs, {
      cwd: workspaceRoot,
      stdio: "inherit",
      env: { ...process.env },
    });
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tauri build exited with code ${code}`));
    });
    child.once("error", reject);
  });
}

async function main() {
  if (process.platform !== "linux") {
    console.error(
      `[build-linux] This script must run on Linux. Current host: ${process.platform}.`
    );
    console.error(`  Tauri cannot cross-compile; use a native Linux runner.`);
    process.exit(2);
  }

  // Preflight: refuse to build on unsupported filesystems (e.g. NTFS
  // mounts, 9p shares). Mirrors the Windows preflight — yarn workspace
  // symlinks can fail with EISDIR on projected FS. Mac/Linux hosts
  // typically pass through (no-op). See scripts/check-build-env.mjs.
  runPreflightCheck();

  const args = parseArgs();
  // Default to host arch — 宿主架构问 rustc，不问 Node（见 detectHostArch）。
  const arch = args.arch || detectHostArch();
  const cfg = ARCHS[arch];
  if (!cfg) {
    console.error(`[build-linux] Unsupported arch: ${arch}. Use one of: ${Object.keys(ARCHS).join(", ")}`);
    process.exit(1);
  }

  // Tauri 2 cannot cross-compile Linux in general. The webkit2gtk /
  // ayatana C-deps require a target sysroot that vanilla cargo
  // doesn't provide. Users who really need a cross-arch build can
  // opt in with CLAWDAO_ALLOW_LINUX_CROSS=1 (and they'll need to
  // set up cargo-zigbuild or a manual cross-toolchain).
  if (arch !== detectHostArch() && !process.env.CLAWDAO_ALLOW_LINUX_CROSS) {
    console.error(
      `[build-linux] Requested --arch ${arch} but host is ${detectHostArch()}.`
    );
    console.error(`  Tauri cannot cross-compile Linux without a cross-toolchain.`);
    console.error(`  Set CLAWDAO_ALLOW_LINUX_CROSS=1 to opt in (advanced users only).`);
    process.exit(2);
  }

  console.log(`[build-linux] Target: ${arch} (${cfg.triple})`);

  // WSL2 + /mnt/c (NTFS) breaks yarn's bin-shim symlink creation
  // (NTFS can't store POSIX symlinks), so vite/next/etc. .bin entries
  // are 0-byte or missing. The fixup script is idempotent — it creates
  // `#!/bin/sh` wrappers that exec the real CLI via `node`. No-op on
  // a real Linux host. See scripts/ci/fix-wsl2-ntfs-symlinks.sh.
  const shimScript = path.join(__dirname, "fix-wsl2-ntfs-symlinks.sh");
  if (existsSync(shimScript)) {
    spawnSync("bash", [shimScript], { stdio: "inherit" });
  }

  // 打包前清理（与 build-mac / build-win 同一步，实现在 lib/build-clean.mjs）：
  // 本 triple 的 tauri bundle + release/<version>/ 里本 arch 的旧安装包。linux
  // 没有解包目录，subdir 不传；arch token 见 archLabelsForTriple（deb/AppImage
  // 是 amd64/arm64，rpm 是 x86_64/aarch64 —— 三个都算本 arch）。
  cleanBeforeBuild({
    workspaceRoot,
    tag: "build-linux",
    triple: cfg.triple,
    labels: archLabelsForTriple(cfg.triple),
  });

  ensureRustupTarget(cfg.rustupTarget);
  checkTauriDeps();

  try {
    await runTauriBuild(arch);
  } catch (error) {
    console.error(`[build-linux] tauri build failed: ${error.message}`);
    process.exit(4);
  }

  console.log(`[build-linux] ✓ ${arch} build complete.`);
  console.log(`[build-linux] Bundle output: target/${cfg.triple}/release/bundle/ (relative to repo root)`);

  // Auto-consolidate per-arch bundle output into release/<version>/.
  // Mirrors build-mac.mjs / build-win.mjs. Without it, the README
  // documented flow (`yarn build:linux` → `yarn generate-manifest` →
  // `yarn upload-release`) breaks because release/<version>/ stays
  // empty until the user manually runs consolidate. Users should
  // never need to know that script exists.
  try {
    await runConsolidate();
  } catch (error) {
    console.error(`[build-linux] consolidate-bundles failed: ${error.message}`);
    process.exit(5);
  }
  console.log(`[build-linux] ✓ consolidated to release/<version>/`);
}

function runConsolidate() {
  const consolidateScript = path.join(__dirname, "consolidate-bundles.mjs");
  console.log(`[build-linux] Auto-consolidating bundle into release/<version>/...`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [consolidateScript], {
      cwd: workspaceRoot,
      stdio: "inherit",
      env: { ...process.env },
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`consolidate-bundles.mjs exited with code ${code ?? "unknown"}`));
    });
  });
}

main().catch((error) => {
  console.error(`[build-linux] Error: ${error.message}`);
  process.exit(2);
});

// ── helpers ────────────────────────────────────────────────────────

function runPreflightCheck() {
  // Resolve the monorepo root. build-linux.mjs lives at
  // apps/desktop/scripts/ci/, so root is 4 levels up.
  const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const checkScript = path.join(repoRoot, "scripts", "check-build-env.mjs");
  if (!existsSync(checkScript)) {
    console.warn(
      `[build-linux] ⚠ preflight script not found at ${checkScript}; skipping`,
    );
    return;
  }
  console.log(`[build-linux] Running preflight: node ${path.relative(repoRoot, checkScript)}`);
  const r = spawnSync(process.execPath, [checkScript], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (r.status !== 0) {
    console.error(
      `[build-linux] Preflight failed (exit ${r.status}). Refusing to build on unsupported filesystem.`,
    );
    console.error(
      `  See docs/guides/multi-platform-vm-dev.md for VM-based alternatives.`,
    );
    process.exit(r.status || 1);
  }
}
