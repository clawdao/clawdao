#!/usr/bin/env node
/**
 * build-linux-vm.mjs — Linux build wrapper for WSL2 / shared-FS dev.
 *
 * The Tauri 2 + ClawDao Linux build pipeline requires:
 *   - Native POSIX file system (ext4 etc.) for yarn workspace symlinks,
 *     atomic file replace, and the cargo / tauri / minisign chain.
 *   - Rust 1.85+ (or rustup nightly) for edition2024 deps pulled in by
 *     `moxcms 0.8.1` and `image 0.25+`.
 *   - `minisign` for the updater manifest signing step.
 *
 * On WSL2 with the project on `/mnt/c` (Windows NTFS via 9P), all three
 * break in known ways (AGENTS.md §v1.0.24+ gotchas #1, #4, #6). The
 * previous behaviour was a silent fall-through into the broken path —
 * the user had to manually `cp -r /mnt/c/.../clawdao ~/projects/...`,
 * `cd` over, `yarn install`, `yarn build:linux`, copy artifacts back.
 * This script folds that whole chain into one entry point so `yarn
 * build:linux` (or any other entry that hits `build-desktop.mjs`) Just
 * Works™ on WSL2 without manual environment judgement.
 *
 * Flow (all steps no-op if not needed — fully idempotent):
 *   1. Detect WSL2 (`/proc/version` mentions Microsoft) + shared FS
 *      (`/mnt/...` or `/media/...`). If neither, behave as a thin
 *      wrapper that just runs `yarn tauri build` in-place.
 *   2. If on shared FS: `rsync -a --delete` the project to
 *      `~/projects/clawdao-linux-build` (native ext4). Excludes
 *      node_modules / target / release to keep incremental re-runs fast.
 *   3. If minisign is missing OR Cargo.lock is v4 + apt rustc < 1.85,
 *      invoke `scripts/lib/vm-bootstrap.sh` (apt + rustup nightly + nvm +
 *      corepack + minisign + rsync). Idempotent: skipped if everything
 *      is already on PATH and at the right version.
 *   4. Run `yarn install` in the build dir (workspace symlinks now
 *      resolve cleanly because the dir is on ext4).
 *   5. Run `yarn tauri build` in the build dir. Inherits
 *      `TAURI_SIGNING_PRIVATE_KEY` etc. from the caller (load-updater-key
 *      side-effect import in build-desktop.mjs populates them).
 *   6. Run `consolidate-bundles.mjs` so `release/<version>/` is
 *      populated the same way a native build would do it.
 *   7. If we staged, `rsync` artifacts (`target/release/bundle/`,
 *      `release/`) back to the original repo so `upload-release.mjs` and
 *      `generate-manifest.mjs` find them in the canonical location.
 *
 * Invocation (each of these re-execs into this wrapper via
 * `build-desktop.mjs`'s WSL2 guard, so the user never has to pick):
 *   - `yarn build:linux`
 *   - `yarn build`            (→ `build:ci` → `build-desktop.mjs`)
 *   - `yarn build:ci`
 *   - `yarn release --platform linux`
 *   - `node scripts/ci/build-linux-vm.mjs`     (direct, for debugging)
 *
 * The wrapper is idempotent: re-running it after no source changes
 * is a fast no-op (rsync deletes nothing, cargo cache is warm, tauri
 * skips re-bundling).
 */

import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Side-effect import: loads .env / .env.local / .env.production /
// .env.production.local into process.env so the WSL2-staged `yarn
// tauri build` (step 5 below) sees UPDATER_KEY_B64 /
// UPDATER_KEY_PASSWORD the same way the native build does.
import "./load-build-env.mjs";
// Side-effect import: translates UPDATER_KEY_B64 (just loaded) into
// TAURI_SIGNING_PRIVATE_KEY (+ UPDATER_KEY_PASSWORD →
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD). Without this, Tauri 2 sees the
// embedded `tauri.conf.json -> updater.pubkey` but no private key in
// the env and aborts after a successful Rust compile with:
//   "A public key has been found, but no private key. Make sure to
//    set `TAURI_SIGNING_PRIVATE_KEY` environment variable."
// (Mac / Windows / native-Linux wrappers all import this; this brings
// the WSL2-staging wrapper in lockstep — see v1.0.27 audit
// docs/guides/2-build-and-release.md §12.4.) The WSL2 wrapper
// re-execs itself with `env: process.env` so the translated
// TAURI_SIGNING_PRIVATE_KEY flows through to the staged build.
import "./load-updater-key.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(__dirname, "../../..");

// ── 1. Environment detection ──────────────────────────────────────

function isWSL2() {
  if (process.platform !== "linux") return false;
  try {
    const ver = fs.readFileSync("/proc/version", "utf8");
    return /microsoft|wsl/i.test(ver);
  } catch {
    return false;
  }
}

function isOnSharedFS(absPath) {
  // /mnt/c, /mnt/0, /media/.../..., /host/... — any FUSE / 9P / SMB
  // mount that lacks POSIX symlink + atomic-replace guarantees.
  return (
    absPath.startsWith("/mnt/") ||
    absPath.startsWith("/media/") ||
    absPath.startsWith("/host/")
  );
}

const onWSL2 = isWSL2();
const onSharedFS = onWSL2 && isOnSharedFS(repoRoot);

console.log(
  `[build-linux-vm] platform=${process.platform} wsl2=${onWSL2} sharedFS=${onSharedFS} cwd=${repoRoot}`,
);

// ── 2. Stage to native ext4 if on shared FS ───────────────────────

const stagingDir = path.join(os.homedir(), "projects", "clawdao-linux-build");
let buildDir = repoRoot;

if (onSharedFS) {
  console.log(`[build-linux-vm] WSL2 + shared FS detected.`);
  console.log(`[build-linux-vm] Staging project to ${stagingDir} (native ext4).`);
  console.log(
    `[build-linux-vm] Reason: /mnt/c (Windows NTFS via 9P) breaks yarn workspace`,
  );
  console.log(
    `[build-linux-vm] symlinks, cargo atomic-replace, and Tauri 2 signing. See AGENTS.md`,
  );
  console.log(
    `[build-linux-vm] §v1.0.24+ VM scheme (gotchas #1, #4, #6).`,
  );
  fs.mkdirSync(path.dirname(stagingDir), { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  // rsync the project. Exclude build artifacts + heavy dirs to keep
  // this fast on incremental re-runs. `--delete` keeps the staging
  // dir in lockstep with the source (removes files you deleted
  // upstream). Uses trailing slash on src to copy CONTENTS not the
  // dir itself.
  const excludeArgs = [
    "--exclude=node_modules",
    "--exclude=target",
    "--exclude=release",
    "--exclude=.git",
    "--exclude=*.log",
    "--exclude=.DS_Store",
  ];
  const rsyncArgs = [
    "-a",
    "--delete",
    ...excludeArgs,
    `${repoRoot}/`,
    `${stagingDir}/`,
  ];
  const r = spawnSync("rsync", rsyncArgs, { stdio: "inherit" });
  if (r.status !== 0) {
    console.warn(
      `[build-linux-vm] rsync failed (exit ${r.status}); falling back to cp -a`,
    );
    spawnSync("cp", ["-aT", repoRoot, stagingDir], { stdio: "inherit" });
  }
  buildDir = stagingDir;
}

// ── 3. Tool check + bootstrap ─────────────────────────────────────

const bootstrapScript = path.join(repoRoot, "scripts/lib/vm-bootstrap.sh");

function which(bin) {
  const r = spawnSync("bash", ["-c", `command -v ${bin}`], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0;
}

function needsNightly() {
  try {
    const lock = fs.readFileSync(path.join(buildDir, "Cargo.lock"), "utf8");
    // v3 lockfiles are fine for the apt rustc; only v4 needs nightly
    // (or rustc ≥ 1.81 to read + 1.85 to compile edition2024 deps).
    if (!/^version = 4/m.test(lock)) return false;
    const r = spawnSync("rustc", ["--version"], { encoding: "utf8" });
    const m = r.stdout?.match(/rustc (\d+)\.(\d+)/);
    if (!m) return true; // can't determine — assume nightly
    const major = parseInt(m[1], 10);
    const minor = parseInt(m[2], 10);
    return major < 1 || (major === 1 && minor < 81);
  } catch {
    return false;
  }
}

const missingMinisign = !which("minisign");
const missingNightly = needsNightly();
// On WSL2 we also need a *Linux* `node` and `yarn` on PATH.
// A fresh WSL2 install often only has the Windows-side nvm4w
// binaries (e.g. /mnt/c/nvm4w/nodejs/yarn) callable via 9P, which
// look fine to `command -v` but crash on every stdout write with
// `Error: open EISDIR` (the 9P stdio layer can't proxy a Windows
// .exe's stdout back to a Linux pty cleanly). vm-bootstrap.sh
// installs Linux node via nvm + Linux yarn via corepack, so the
// wrapper always invokes it on WSL2 unless a real Linux node is
// already on PATH (heuristic: a non-/mnt path that resolves to
// a real ELF binary).
function isLinuxNodeOnPath() {
  const r = spawnSync("bash", ["-c", "command -v node"], { encoding: "utf8" });
  const p = r.stdout?.trim();
  if (!p) return false;
  if (p.startsWith("/mnt/") || p.startsWith("/media/")) return false; // 9P / SMB — broken stdio
  // Check it's actually an ELF (Linux) binary, not a Windows .exe
  // accidentally on PATH.
  const f = spawnSync("file", [p], { encoding: "utf8" });
  return /ELF/i.test(f.stdout || "");
}
const missingLinuxNode = onWSL2 && !isLinuxNodeOnPath();

const needsBootstrap =
  missingMinisign || missingNightly || missingLinuxNode;

if (needsBootstrap) {
  console.log(`[build-linux-vm] Tool / env check:`);
  if (missingMinisign) {
    console.log(`  ✗ minisign (for updater manifest signing — production 必签)`);
  }
  if (missingNightly) {
    console.log(
      `  ✗ rustup nightly / rustc ≥ 1.85 (Cargo.lock v4 + edition2024 deps)`,
    );
  }
  if (missingLinuxNode) {
    console.log(
      `  ✗ Linux-side node on PATH (current PATH's node is Windows .exe via 9P, breaks stdout)`,
    );
  }
  if (fs.existsSync(bootstrapScript)) {
    console.log(
      `[build-linux-vm] Invoking scripts/lib/vm-bootstrap.sh (apt + rustup + nvm + minisign + rsync — all idempotent)...`,
    );
    const r = spawnSync("bash", [bootstrapScript], { stdio: "inherit" });
    if (r.status !== 0) {
      console.error(
        `[build-linux-vm] vm-bootstrap.sh failed (exit ${r.status})`,
      );
      process.exit(r.status ?? 1);
    }
    // vm-bootstrap installs rustup with --no-modify-path, so the env
    // it set up is not visible to this process. Source it for any
    // subsequent spawns in this script (cargo will be at
    // ~/.cargo/bin/cargo, which is in the sourced PATH).
    const cargoEnv = path.join(os.homedir(), ".cargo/env");
    if (fs.existsSync(cargoEnv)) {
      const envSource = fs.readFileSync(cargoEnv, "utf8");
      const newPath = envSource.match(/PATH="([^"]+)"/)?.[1];
      if (newPath) process.env.PATH = `${newPath}:${process.env.PATH || ""}`;
    }
    // Also pick up nvm's node + corepack's yarn. vm-bootstrap appends
    // the source lines to ~/.bashrc; for this process, look up nvm's
    // current default directly.
    const nvmNode = path.join(os.homedir(), ".nvm/versions/node");
    if (fs.existsSync(nvmNode)) {
      try {
        const versions = fs.readdirSync(nvmNode);
        // Pick the highest version dir; nvm puts them like v22.11.0
        const latest = versions.sort().reverse()[0];
        if (latest) {
          const bin = path.join(nvmNode, latest, "bin");
          if (fs.existsSync(bin)) {
            process.env.PATH = `${bin}:${process.env.PATH || ""}`;
          }
        }
      } catch {
        // ignore — fallback to the bashrc-sourced env
      }
    }
    // Re-check
    console.log(
      `[build-linux-vm] After bootstrap: node=$(command -v node 2>/dev/null || echo none) yarn=$(command -v yarn 2>/dev/null || echo none)`,
    );
  } else {
    console.error(
      `[build-linux-vm] ✗ vm-bootstrap.sh not found at ${bootstrapScript}`,
    );
    process.exit(1);
  }
}

// ── 4. yarn install in the build dir ──────────────────────────────

console.log(`[build-linux-vm] Running yarn install in ${buildDir}...`);
const installR = spawnSync("yarn", ["install"], {
  cwd: buildDir,
  stdio: "inherit",
});
if (installR.status !== 0) {
  console.error(
    `[build-linux-vm] yarn install failed (exit ${installR.status})`,
  );
  process.exit(installR.status ?? 1);
}

// ── 5. Run the Linux Tauri build in the build dir ─────────────────
//
// We invoke `yarn tauri build` directly (not `yarn build:ci` →
// build-desktop.mjs) to avoid the WSL2 self-delegation loop in
// build-desktop.mjs. The Tauri build itself does the cargo compile,
// bundle creation (.deb / .AppImage), and manifest signing — same as
// what build-desktop.mjs's Linux branch would do, minus the macOS
// notarize pipeline and the multi-platform `platformArgs` config.
console.log(`[build-linux-vm] Running yarn tauri build in ${buildDir}...`);
const buildR = spawnSync("yarn", ["tauri", "build"], {
  cwd: buildDir,
  stdio: "inherit",
  env: process.env, // ensure TAURI_SIGNING_PRIVATE_KEY reaches tauri
});
if (buildR.status !== 0) {
  console.error(
    `[build-linux-vm] tauri build failed (exit ${buildR.status})`,
  );
  process.exit(buildR.status ?? 1);
}

// ── 6. consolidate-bundles so release/<version>/ is populated ─────
//
// Tauri 2 leaves bundles scattered under `target/<triple>/release/
// bundle/{deb,appimage}/`. consolidate-bundles.mjs gathers them into
// `release/<version>/` so upload-release.mjs finds them via the
// "preferred" path (before falling back to target/release/bundle/).
const consolidateScript = path.join(
  workspaceRoot,
  "scripts/ci/consolidate-bundles.mjs",
);
if (fs.existsSync(consolidateScript)) {
  console.log(
    `[build-linux-vm] Running consolidate-bundles.mjs in ${buildDir}...`,
  );
  spawnSync(process.execPath, [consolidateScript], {
    cwd: buildDir,
    stdio: "inherit",
  });
}

// ── 7. Copy artifacts back to the original repo (if staged) ───────
//
// We need the original repo's `target/release/bundle/` and
// `release/<version>/` to be populated so that:
//   - `yarn upload-release` (run from the original repo) finds them
//   - `yarn generate-manifest` finds them
//   - The CI artifact collector (which scans the source repo) picks
//     them up.
if (buildDir !== repoRoot) {
  const stagedBundle = path.join(buildDir, "target/release/bundle");
  const origBundle = path.join(repoRoot, "target/release/bundle");
  if (fs.existsSync(stagedBundle)) {
    console.log(`[build-linux-vm] Copying artifacts back to ${origBundle}`);
    fs.mkdirSync(origBundle, { recursive: true });
    spawnSync("rsync", ["-a", `${stagedBundle}/`, `${origBundle}/`], {
      stdio: "inherit",
    });
  }
  const stagedRelease = path.join(buildDir, "release");
  const origRelease = path.join(repoRoot, "release");
  if (fs.existsSync(stagedRelease)) {
    console.log(`[build-linux-vm] Copying release/ back to ${origRelease}`);
    fs.mkdirSync(origRelease, { recursive: true });
    spawnSync("rsync", ["-a", `${stagedRelease}/`, `${origRelease}/`], {
      stdio: "inherit",
    });
  }
}

console.log(`[build-linux-vm] ✓ Linux build complete.`);
console.log(
  `[build-linux-vm] Artifacts at: ${repoRoot}/target/release/bundle/`,
);
console.log(`[build-linux-vm] Next steps (run from the ORIGINAL repo, /mnt/c/...):`);
console.log(
  `  yarn upload-release --platform linux --version <v>`,
);
console.log(`  yarn generate-manifest --version <v> --sign --upload`);
