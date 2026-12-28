#!/usr/bin/env node
/**
 * Cross-platform Tauri macOS build wrapper with explicit arch.
 *
 * Mirrors the AIScreen `build:mac:arm64` / `:x64` / `:universal`
 * ergonomics on top of Tauri's `--target` flag.
 *
 * Usage:
 *   node scripts/ci/build-mac.mjs                              # auto-detect host arch
 *   node scripts/ci/build-mac.mjs --arch arm64                 # explicit ARM64
 *   node scripts/ci/build-mac.mjs --arch x64                   # explicit Intel
 *   node scripts/ci/build-mac.mjs --arch universal             # explicit universal
 *   node scripts/ci/build-mac.mjs --arch arm64 --notarization  # sign + notarize
 *   node scripts/ci/build-mac.mjs --arch universal --notarization
 *   node scripts/ci/build-mac.mjs --arch x64 --allow-cross-arch  # x64 on Apple Silicon
 *
 * `--notarization` mirrors the AIScreen `yarn build:mac:universal --notarization`
 * ergonomics: after the unsigned build finishes, invoke notarize-macos.sh
 * which decodes MACOS_CERT_P12, re-runs `tauri build` with CSC env set,
 * submits to notarytool, staples, and validates via spctl + codesign.
 *
 * `--allow-cross-arch` bypasses the host/arch mismatch check so the chained
 * `yarn build` (which builds arm64 + x64 + universal) can run a non-native
 * arch on a single Mac host. Cross-arch and universal builds are
 * auto-routed through cargo-zigbuild (via `tauri build --runner
 * cargo-zigbuild`, Tauri 2.11+ official flag) to handle C-deps
 * cross-compile such as openssl-sys, which needs a target sysroot +
 * pkg-config wrapper that vanilla `cargo` on macOS cannot provide.
 * Requires:
 *   cargo install --locked cargo-zigbuild zigbuild
 *
 * Auto-detection:
 *   - Apple Silicon host → arm64
 *   - Intel host         → x64
 *
 * Exit codes:
 *   0 — success
 *   1 — unsupported arch
 *   2 — host/arch mismatch (Tauri can't cross-compile)
 *   3 — required tool missing (rustup target, zigbuild for universal)
 *   4 — tauri build failed
 *   5 — notarize-macos.sh failed
 *
 * Pipeline order (each step 1-N runs in main()):
 *   1. clean        — prebuild-clean.mjs + wipe this triple's stale bundle/
 *   2. env check    — rustup target / zigbuild presence
 *   3. compile      — tauri's beforeBuildCommand: `yarn build` (tsc + vite)
 *   4. sync         — setup-embedded-services (sidecar bundle → resources)
 *   5. package      — cargo build + tauri bundle (dmg / .app.tar.gz),
 *                     then consolidate into release/<version>/
 */

import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseNotarizationFlag } from "./parse-notarization-flag.mjs";
import { TAURI_BUNDLE_DIR_TRIPLE } from "../lib/tauri-paths.mjs";
import { resolveSigningIdentity, assertAppSigned } from "../lib/signing-identity.mjs";
import { alreadyBuilt, readConfigVersion } from "../lib/release-artifacts.mjs";
import {
  machSlices,
  collectLinkedDylibNames,
  isSelfContainedDylibPath,
  shouldUseVendoredOpenssl,
} from "../lib/macos-dylib-self-containment.mjs";
import { cleanBeforeBuild } from "../lib/build-clean.mjs";
import { detectHostArch as detectHostArchShared } from "../lib/host-arch.mjs";
// Side-effect import: loads .env / .env.local / .env.production /
// .env.production.local into process.env BEFORE parseNotarizationFlag
// runs and BEFORE we spawn `yarn tauri build` or `bash notarize-macos.sh`.
// Both children inherit `env: { ...process.env }`, so the notarize script
// sees APPLE_ID / MACOS_CERT_P12 / KEYCHAIN_PASSWORD the same way the
// parent does. See load-build-env.mjs for the exact loading order.
import "./load-build-env.mjs";
// Side-effect import: translates UPDATER_KEY_B64 (loaded by
// load-build-env.mjs above) into TAURI_SIGNING_PRIVATE_KEY, which Tauri
// reads at build time to sign the dmg and emit the latest-*.json
// manifest. This makes `yarn build:mac:*` equivalent to the CI flow
// (which calls load-updater-key.mjs in `before_script`). Skips with a
// warning if UPDATER_KEY_B64 is unset, so a keyless local build still
// works (Tauri will simply not sign).
import "./load-updater-key.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");

const ARCHS = {
  arm64: {
    triple: "aarch64-apple-darwin",
    rustupTarget: "aarch64-apple-darwin",
    requiresZigbuild: false,
    // `label` is the token that appears in release/<version>/ filenames —
    // tauri's own arch token (`ClawDao_<ver>_aarch64.dmg`) and
    // consolidate-bundles.mjs's PLATFORM_LAYOUT.archLabels for the flattened
    // updater tarball / `mac-<label>/` subdir. NOTE it is NOT the same as the
    // `arm64` key above: the dmg on disk is `_aarch64.dmg`, which is why the
    // skip-if-exists check in build-desktop.mjs never fired for arm64.
    label: "aarch64",
  },
  x64: {
    triple: "x86_64-apple-darwin",
    rustupTarget: "x86_64-apple-darwin",
    requiresZigbuild: false,
    label: "x64",
  },
  universal: {
    triple: "universal-apple-darwin",
    rustupTarget: null, // universal is built on top of arm64 + x64
    requiresZigbuild: true,
    label: "universal",
  },
};

// Built-in rustup mirrors tried in order after the user's RUSTUP_DIST_SERVER
// (if set) and before the default rustup CDN. Add more here as needed.
// USTC + TUNA are the standard China-network fallbacks; the default
// rustup CDN (static.rust-lang.org) is slow / times out from many regions.
const RUSTUP_MIRRORS = [
  "https://mirrors.ustc.edu.cn/rust-static",
  "https://mirrors.tuna.tsinghua.edu.cn/rustup",
];

function parseArgs() {
  const args = parseNotarizationFlag().remainingArgs;
  let arch = null;
  let allowCrossArch = false;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--arch" && args[i + 1]) {
      arch = args[++i];
    } else if (args[i] === "--allow-cross-arch") {
      allowCrossArch = true;
    } else if (args[i] === "--force") {
      force = true;
    }
  }
  return { arch, allowCrossArch, force };
}

function detectHostArch() {
  // 宿主架构以 rustc 的 host triple 为准（lib/host-arch.mjs），不是 Node 的自述。
  // Apple Silicon 上装 x64 Node 是 nvm 的默认行为，此时 `process.arch === "x64"`
  // 而机器其实是 arm64 —— 于是 needsZigbuild() 会把**原生** arm64 构建误判成
  // 交叉构建（白白多绕一层 zigbuild），`--arch arm64` 又会被当成跨架构拒掉。
  // 与 build-desktop.mjs 的 resolveMacArchs() 必须是同一个答案，否则两个文件
  // 对"本机是哪个架构"各说各话。
  return detectHostArchShared().arch;
}

function commandExists(name) {
  try {
    execSync(`command -v ${name}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function tryInstallRustupTarget(target, distServer) {
  const env = { ...process.env };
  if (distServer) {
    env.RUSTUP_DIST_SERVER = distServer;
    env.RUSTUP_UPDATE_ROOT = distServer;
  } else {
    // Explicitly unset so the default rustup CDN is used.
    delete env.RUSTUP_DIST_SERVER;
    delete env.RUSTUP_UPDATE_ROOT;
  }
  try {
    execSync(`rustup target add ${target}`, { stdio: "inherit", env });
    return true;
  } catch {
    return false;
  }
}

function ensureRustupTarget(target) {
  if (!target) return;
  try {
    execSync(`rustup target list --installed`, { stdio: "pipe" });
  } catch {
    console.error(`[build-mac] rustup not found. Install via https://rustup.rs`);
    process.exit(3);
  }
  const installed = execSync(`rustup target list --installed`, { stdio: "pipe" })
    .toString()
    .trim();
  if (installed.split(/\s+/).includes(target)) {
    return; // already installed
  }

  console.log(`[build-mac] Installing rustup target ${target}...`);

  // Try the user's RUSTUP_DIST_SERVER first (manual override wins), then
  // the built-in mirror list, then the rustup default (static.rust-lang.org).
  const mirrors = [];
  if (process.env.RUSTUP_DIST_SERVER) {
    mirrors.push({ url: process.env.RUSTUP_DIST_SERVER, label: `user (RUSTUP_DIST_SERVER=${process.env.RUSTUP_DIST_SERVER})` });
  }
  for (const url of RUSTUP_MIRRORS) {
    mirrors.push({ url, label: url });
  }
  mirrors.push({ url: null, label: "default (static.rust-lang.org)" });

  for (const mirror of mirrors) {
    console.log(`[build-mac]   trying ${mirror.label}...`);
    if (tryInstallRustupTarget(target, mirror.url)) {
      console.log(`[build-mac] ✓ Installed ${target} via ${mirror.label}`);
      return;
    }
  }

  // All mirrors failed.
  console.error(`[build-mac] Failed to install rustup target ${target} after trying:`);
  for (const mirror of mirrors) console.error(`  - ${mirror.label}`);
  console.error(``);
  console.error(`  To unblock:`);
  console.error(`    1. Set RUSTUP_DIST_SERVER to a working mirror, e.g.:`);
  console.error(`         export RUSTUP_DIST_SERVER=https://mirrors.ustc.edu.cn/rust-static`);
  console.error(`         export RUSTUP_UPDATE_ROOT=https://mirrors.ustc.edu.cn/rust-static/rustup`);
  console.error(`    2. Or pre-install manually: rustup target add ${target}`);
  console.error(`    3. Then re-run: yarn build`);
  process.exit(3);
}

function checkZigbuild() {
  const hasCargoZigbuild = commandExists("cargo-zigbuild");
  const hasZig = commandExists("zig");

  if (hasCargoZigbuild && hasZig) return;

  console.error(
    `[build-mac] cross-arch / universal builds require cargo-zigbuild + zig. Missing:`
  );
  if (!hasCargoZigbuild) console.error(`  - cargo-zigbuild`);
  if (!hasZig) console.error(`  - zig`);

  if (!hasCargoZigbuild) {
    console.error(``);
    console.error(`  Install cargo-zigbuild with:`);
    console.error(`    cargo install --locked cargo-zigbuild`);
  }
  if (!hasZig) {
    console.error(``);
    console.error(`  Install zig (the compiler cargo-zigbuild wraps). Easiest on macOS:`);
    console.error(`    brew install zig`);
    console.error(``);
    console.error(`  Or download a release tarball from https://ziglang.org/download/,`);
    console.error(`  extract it, and either:`);
    console.error(`    - add the extracted dir to PATH, OR`);
    console.error(`    - set ZIG_PATH to the absolute path of the 'zig' binary, e.g.:`);
    console.error(`        export ZIG_PATH=/opt/zig-linux-x86_64-0.14.0/zig`);
  }

  console.error(``);
  console.error(`  Note: cargo installs binaries to ~/.cargo/bin/. If that dir`);
  console.error(`  is not on your PATH, add it to ~/.zshrc (or shell rc):`);
  console.error(`    export PATH="$HOME/.cargo/bin:$PATH"`);
  console.error(`  Verify with: which cargo-zigbuild zig`);
  process.exit(3);
}

// Cross-arch (host != target) and universal builds need cargo-zigbuild
// to handle C-deps cross-compile (openssl-sys requires a target sysroot
// + pkg-config wrapper that vanilla `cargo` on macOS cannot provide).
// Native builds (host arch == target arch) use plain `cargo` directly.
function needsZigbuild(arch) {
  return arch === "universal" || arch !== detectHostArch();
}

// ---------------------------------------------------------------------------
// Step 1 — clean. Runs BEFORE anything is compiled.
//
// Before this existed `yarn build:mac:*` had NO cleanup phase at all:
// prebuild-clean.mjs was only wired into build-desktop.mjs (the
// Windows/Linux `build:ci` path) and clean-and-rebuild.mjs had no caller
// in any package.json or workflow. So stale TS/Vite output, a stale
// sidecar bundle and the previous run's `.app`/dmg all survived into the
// next build — which is the recorded 1.0.2x "fresh frontend + old
// launcher.js" 404 incident, and why `release/` never looked refreshed.
//
// 实现在 lib/build-clean.mjs，三个平台共用（win/linux 以前完全没有这一步）。
// 这里只负责"什么时候清"：**skip 判定之后**——判定说要复用，就一个都不删。
//
// prebuild-clean.mjs is idempotent inside a 5-minute TTL, so the chained
// all-arch flow (build-desktop.mjs spawns this script once per arch)
// cleans once per build cycle rather than three times. Set
// PREBUILD_CLEAN_FORCE=1 to force it.
//
// ARCH-SCOPED, and deliberately so: `yarn build:mac:arm64` must not touch
// x64/universal artifacts — the all-arch flow (`yarn build`) builds each arch
// with a separate run of this script, and a whole-version wipe here would
// delete the arch built a minute ago.
// ---------------------------------------------------------------------------
function cleanThisArch(cfg) {
  cleanBeforeBuild({
    workspaceRoot,
    tag: "build-mac",
    triple: cfg.triple,
    // 故意用 cfg.label 而不是 archLabelsForTriple()：那张表含 arm64 / amd64 这类
    // Linux 的写法，mac 的清理不该有权删掉 release/ 里 linux 的产物。
    labels: cfg.label,
    subdir: `mac-${cfg.label}`,
  });
}

// Skip-if-already-built, owned HERE rather than by the caller: the decision
// needs this arch's exact output names (see ARCHS[].label), and it must run
// BEFORE the clean step — cleaning deletes the very files we would reuse.
// Rebuild regardless with --force / CLAWDAO_FORCE_BUILD=1. The same rule
// (alreadyBuilt) is what the release pre-clean consults, so the two can never
// disagree about whether this arch is going to be rebuilt.
function reuseExistingBuilt(version, cfg, force, notarize) {
  if (force || process.env.CLAWDAO_FORCE_BUILD === "1") return false;
  if (!version) return false;
  // requireNotarized: 这次带 --notarization 时，"新鲜"还不够 —— 没有公证票据的
  // 包不能复用（2026-09-12：手动 build 出的未公证 dmg 被 release 当成已构建上传）。
  const { built, stale, unnotarized, items, newest, oldestMtimeMs } =
    alreadyBuilt(version, cfg.label, { requireNotarized: notarize });
  if (!built) {
    if (unnotarized) {
      console.log(
        `[build-mac] ↻ ${cfg.label} 产物没有公证票据（这次要 --notarization）→ 删旧包重打`
      );
    } else if (stale) {
      console.log(`[build-mac] ↻ ${cfg.label} 产物过期 → 删旧包重打`);
      console.log(
        `             ${newest.rel} 改于 ${newest.mtime.toISOString()}，产物停在 ${new Date(oldestMtimeMs).toISOString()}`
      );
    }
    return false;
  }
  console.log(`[build-mac] ↺ ${cfg.label} 产物已存在 → release/${version}/`);
  for (const it of items) {
    console.log(`             ${it.name}  ${it.mtime.toISOString()}  ${it.sizeMB} MB`);
  }
  console.log(`           跳过本次 build（既不清理也不编译；照着上面 mtime 确认是否够新）`);
  console.log(`           要强制重建：--force 或 CLAWDAO_FORCE_BUILD=1`);
  return true;
}

function runTauriBuild(arch) {
  const cfg = ARCHS[arch];
  const tauriArgs = ["tauri", "build"];
  tauriArgs.push("--target", cfg.triple);

  // Cross-arch (host != target) and universal builds need cargo-zigbuild
  // to handle C-deps cross-compile (openssl-sys requires a target sysroot
  // + pkg-config wrapper that vanilla `cargo` on macOS cannot provide).
  // Tauri 2.11+ exposes an official `--runner <BIN>` flag (the binary used
  // to build the app, defaults to `cargo`); passing cargo-zigbuild makes
  // tauri invoke `cargo-zigbuild build --target <triple>` internally,
  // which zigbuild routes through its cross-compile sysroot +
  // pkg-config shim.
  const useZigbuild = needsZigbuild(arch);
  if (useZigbuild) {
    tauriArgs.push("--runner", "cargo-zigbuild");
  }
  // Vendored openssl — for EVERY arch, not just zigbuild ones.
  // Cross-arch + universal: homebrew openssl on Apple Silicon is arm64-only
  // (no x86_64 libs) and zigbuild's PKG_CONFIG_SYSROOT_DIR auto-set breaks
  // pkg-config path resolution for homebrew's openssl (which lives outside
  // the SDK) ⇒ always vendored.
  // Native archs: whenever openssl-sys is in Cargo.lock, dynamic linking
  // would bake the BUILD machine's Homebrew path into the release binary
  // (/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib) ⇒ dyld "Library missing"
  // SIGABRT at launch on user machines without Homebrew — the v1.0.40
  // aarch64 crash. The `vendored-openssl` feature in src-tauri/Cargo.toml
  // enables `vendored` on openssl-sys (feature unification), making
  // openssl-src compile openssl from source per target. When the lock has
  // no openssl-sys the feature stays off (no pointless openssl-src compile).
  const cargoLockText = fs.readFileSync(
    path.join(workspaceRoot, "src-tauri", "Cargo.lock"),
    "utf8",
  );
  if (shouldUseVendoredOpenssl({ useZigbuild, lockText: cargoLockText })) {
    tauriArgs.push("--features", "vendored-openssl");
  }

  console.log(
    `[build-mac] Running: yarn ${tauriArgs.join(" ")}`
  );
  return new Promise((resolve, reject) => {
    // Clean .bun-tmp/ before tauri build (Bun install cache, not runtime-needed).
    // Prevents codesign seal from referencing deleted files, avoiding Apple Invalid.
    try {
      execSync('find packages/clawdao/deps \( -type d -name .bun-tmp \) -prune -exec rm -rf {} + 2>/dev/null || true', { cwd: workspaceRoot, stdio: 'pipe' });
    } catch { /* safe to ignore - cleanup is optional here */ }


    // ponytail: 默认让 tauri build 自己签 .app（用 .env 里 MACOS_CERT_P12 派生的 identity），
    // 避免 notarize-macos.sh 里再手动 codesign --force 那个有"签名链 staleness"风险的兜底。
    // notarize-macos.sh 还是会在 verify 步骤跑一次 codesign --verify，
    // 但只是 sanity check，不会再 --force 重签外层。
    //
    // CLAWDAO_BUN_TARGET_TRIPLE → setup-embedded-services.cjs picks a bun
    // binary matching the BUILD target, not the host. Without this,
    // `yarn build:mac:x64 --allow-cross-arch` on Apple Silicon downloads
    // arm64 bun (because os.arch()=arm64) and bundles it into the x86_64
    // .app; Intel users then see `Bad CPU type in executable` at launch.
    // Universal builds also get this var (setup-embedded-services maps
    // universal-apple-darwin → x86_64 — Rosetta-runnable on arm64 Mac,
    // native on Intel).
    // ⭐ plan 088（2026-11-03 真机事故）：**本地构建也必须用 Developer ID 签名**。
    // Tauri 在 `APPLE_SIGNING_IDENTITY` 未设时只给 .app 打 linker-signed ad-hoc
    // 签名 ⇒ macOS 的屏幕录制授权（绑定在代码需求上）与之**永远匹配不上**，
    // 而 macOS 15+ 的 kTCCServiceScreenCapture 不允许应用主动弹窗 ⇒ 用户
    // 点多少次「申请授权」都不会生效。有证书就用证书签，没有则明确警告。
    const signingIdentity = resolveSigningIdentity();
    if (signingIdentity) {
      console.log(`[build-mac] codesign identity: ${signingIdentity}`);
    } else {
      console.warn(
        "[build-mac] ⚠️ 未找到 'Developer ID Application' 证书 ⇒ 本次构建是 ad-hoc 签名。\n" +
          "  内置录屏类技能（OpenScreen）的屏幕录制授权会因代码需求不匹配而被 macOS 直接拒绝，\n" +
          "  且 macOS 15+ 不再允许应用主动弹窗 ⇒ 用户无法通过点按钮修复。\n" +
          "  想修好：安装 Developer ID 证书，或设置 APPLE_SIGNING_IDENTITY。",
      );
    }
    const childEnv = {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: "true",
      CLAWDAO_BUN_TARGET_TRIPLE: cfg.triple,
      ...(signingIdentity ? { APPLE_SIGNING_IDENTITY: signingIdentity } : {}),
    };
    const child = spawn("yarn", tauriArgs, {
      cwd: workspaceRoot,
      stdio: "inherit",
      env: childEnv,
    });
    child.once("exit", (code) => {
      if (code === 0) {
        verifyBundledBunArch(arch, cfg.triple).then(resolve, reject);
      } else {
        reject(new Error(`tauri build exited with code ${code}`));
      }
    });
    child.once("error", reject);
  });
}

// Ponytail: read the Mach-O header of the bun binary that just got
// bundled and assert it matches the build target. Cheap (~1ms — 24 bytes
// read), catches the "stale arm64 bun in x64 .app" bug class immediately
// instead of waiting for an end-user to launch and see `os error 86`.
//
// Universal builds intentionally bundle x86_64 bun (Rosetta-runnable on
// arm64 Mac, native on Intel — see the getPlatform comment in
// setup-embedded-services.cjs), so we expect 'x86_64' from the universal
// arch's bun too.
function verifyBundledBunArch(arch, triple) {
  // workspaceRoot here is apps/desktop/, NOT the monorepo root, so
  // constructing paths from it would double-up "apps/desktop". Use the
  // shared bundle-dir helper (which resolves to the monorepo root) and
  // then readdir the macos/ dir to find the .app name — the bundle
  // name could in theory change (CI strips spaces, etc.) so don't
  // reconstruct it from tauri.conf.json.
  const bundleDir = path.join(TAURI_BUNDLE_DIR_TRIPLE(triple), "macos");
  let appName;
  try {
    const entries = fs.readdirSync(bundleDir);
    const found = entries.find((e) => e.endsWith(".app"));
    if (!found) throw new Error(`no .app found under ${bundleDir}`);
    appName = found.replace(/\.app$/, "");
  } catch (e) {
    return Promise.reject(new Error(
      `verifyBundledBunArch: cannot locate bundled .app under ${bundleDir}: ${e.message}`,
    ));
  }
  const bundledBun = path.join(
    bundleDir,
    `${appName}.app`,
    "Contents",
    "Resources",
    "embedded",
    "agent-server",
    "bin",
    "bun",
  );
  const expected =
    arch === "arm64" ? "arm64" : "x86_64"; // x64 + universal both expect x86_64 bun
  return new Promise((resolve, reject) => {
    fs.open(bundledBun, "r", (err, fd) => {
      if (err) return reject(new Error(`verifyBundledBunArch: cannot open ${bundledBun}: ${err.message}`));
      try {
        const buf = Buffer.alloc(24);
        fs.read(fd, buf, 0, 24, 0, (rerr, n) => {
          fs.closeSync(fd);
          if (rerr || n < 4) return reject(new Error(`verifyBundledBunArch: short read on ${bundledBun}`));
          // Inline copy of readBinaryArch() — duplicated to keep this
          // verifier self-contained (no require gymnastics for one read).
          const MACHO_MAGIC_LE = 0xfeedfacf;
          const MACHO_MAGIC_BE = 0xcffaedfe;
          const CPU = { 0x0100000c: "arm64", 0x01000007: "x86_64" };
          const magicBE = buf.readUInt32BE(0);
          let actual;
          if (magicBE === MACHO_MAGIC_BE) actual = CPU[buf.readUInt32LE(4)];
          else if (magicBE === MACHO_MAGIC_LE) actual = CPU[buf.readUInt32BE(4)];
          if (actual === undefined) actual = "non-Mach-O";
          if (actual !== expected) {
            return reject(new Error(
              `[build-mac] FATAL: bundled bun is ${actual}, but --arch=${arch} (triple=${triple}) expects ${expected}.\n` +
              `  Path: ${bundledBun}\n` +
              `  This is the "stale arm64 bun in x86_64 .app" bug. Likely cause: setup-embedded-services.cjs's wrong-arch guard\n` +
              `  was bypassed or didn't trigger. Inspect the previous "Re-downloading" log line; if it's missing, file an issue.\n` +
              `  Quick unblock: rm ${bundledBun} && yarn setup:embedded (with CLAWDAO_BUN_TARGET_TRIPLE=${triple}).`
            ));
          }
          console.log(`[build-mac] ✓ bundled bun arch = ${actual} (matches --arch=${arch})`);
          resolve();
        });
      } catch (e) {
        try { fs.closeSync(fd); } catch {}
        reject(e);
      }
    });
  });
}

function runNotarize(arch) {
  const notarizeScript = path.join(__dirname, "notarize-macos.sh");
  console.log(`\n[build-mac] --notarization set: invoking notarize-macos.sh ...\n`);
  // Tauri 2 + .cargo/config.toml puts the per-arch bundle at the
  // monorepo root: <repo>/target/<triple>/release/bundle/macos
  const bundleDir = TAURI_BUNDLE_DIR_TRIPLE(ARCHS[arch].triple);
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [notarizeScript], {
      cwd: workspaceRoot,
      stdio: "inherit",
      // No target triple is needed any more: notarize-macos.sh rebuilds the
      // .dmg from the .app that is already on disk, so it carries this
      // arch's binary by construction. (It used to re-run `tauri bundle
      // --target <triple>` for the .dmg — which re-created the .app and
      // threw the Developer ID signature away, so Apple rejected the
      // submission: f5f4bef7-2dc4-4d7c-b466-2c0bf825eeee.)
      env: { ...process.env, BUNDLE_DIR: bundleDir },
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`notarize-macos.sh exited with code ${code ?? "unknown"}`));
    });
  });
}

// Auto-consolidate target/<triple>/release/bundle/ into release/<version>/.
// Mirrors build-desktop.mjs (which `yarn build` uses for the all-archs
// flow) so per-arch `yarn build:mac:*` doesn't leave release/<version>/
// empty. Version is auto-detected by consolidate-bundles.mjs from the
// embedded tauri.conf.json when --version is omitted — which matches the
// version we just compiled against, no risk of drift.
function runConsolidate() {
  const consolidateScript = path.join(__dirname, "consolidate-bundles.mjs");
  console.log(`[build-mac] Auto-consolidating bundle into release/<version>/...`);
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

// Guard against the 1.0.24 x86_64 crash class: when the linker leaves no
// padding between the last load command and the start of __text, `codesign`
// appending LC_CODE_SIGNATURE (16 bytes) overwrites the first bytes of
// __text — i.e. the entry point. The binary then SIGSEGVs at `_main + 0`
// with a 2-frame stack (clawdao / dyld start). codesign --verify passes,
// notarization passes, and the app is simply dead on launch.
//
// Fix lives in src-tauri/.cargo/config.toml (-headerpad_max_install_names);
// this is the tripwire that fails the build if that ever regresses.
// machSlices 已搬到 lib/macos-dylib-self-containment.mjs（与 dylib 审计共用，
// 单一实现）；这里 import 回来给 headerpad 检查用。

function textOffsetAndCmdsEnd(buf, sliceOff) {
  const ncmds = buf.readUInt32LE(sliceOff + 16);
  const sizeofcmds = buf.readUInt32LE(sliceOff + 20);
  let p = sliceOff + 32;
  let textOff = null;
  for (let i = 0; i < ncmds; i++) {
    const cmd = buf.readUInt32LE(p);
    const size = buf.readUInt32LE(p + 4);
    if (cmd === 0x19) {
      // LC_SEGMENT_64
      const name = buf.toString("utf8", p + 8, p + 24).replace(/\0+$/, "");
      if (name === "__TEXT") {
        const nsects = buf.readUInt32LE(p + 64);
        for (let s = 0; s < nsects; s++) {
          const sp = p + 72 + s * 80;
          const sect = buf.toString("utf8", sp, sp + 16).replace(/\0+$/, "");
          if (sect === "__text") textOff = buf.readUInt32LE(sp + 48);
        }
      }
    }
    p += size;
  }
  return { cmdsEnd: 32 + sizeofcmds, textOff };
}

function assertEntryPointIntact(arch, stage) {
  // The .app bundle lives under bundle/macos/, not directly under
  // bundle/ — looking at the bundle root silently skipped this check
  // on every build ("no .app in .../release/bundle").
  const bundleDir = path.join(TAURI_BUNDLE_DIR_TRIPLE(ARCHS[arch].triple), "macos");
  const app = fs
    .readdirSync(bundleDir, { withFileTypes: true })
    .find((e) => e.name.endsWith(".app"));
  if (!app) {
    console.warn(`[build-mac] headerpad check skipped: no .app in ${bundleDir}`);
    return;
  }
  const macosDir = path.join(bundleDir, app.name, "Contents", "MacOS");
  const bin = fs
    .readdirSync(macosDir)
    .map((f) => path.join(macosDir, f))
    .find((f) => fs.statSync(f).isFile());
  const buf = fs.readFileSync(bin);
  const bad = [];
  for (const { off, cpu } of machSlices(buf)) {
    const { cmdsEnd, textOff } = textOffsetAndCmdsEnd(buf, off);
    if (textOff !== null && cmdsEnd > textOff) {
      bad.push(`cpu=${cpu} load commands end at ${cmdsEnd} but __text starts at ${textOff} (overlap ${cmdsEnd - textOff}B)`);
    }
  }
  if (bad.length) {
    console.error(`\n[build-mac] FATAL: Mach-O header overran __text (${stage}, ${arch})`);
    for (const b of bad) console.error(`  ${b}`);
    console.error(`  The entry point has been overwritten — this binary will SIGSEGV on launch.`);
    console.error(`  Check that src-tauri/.cargo/config.toml still passes -headerpad_max_install_names.`);
    console.error(`  Binary: ${bin}`);
    process.exit(7);
  }
  console.log(`[build-mac] ✓ headerpad intact (${stage}, ${arch})`);
}

// Guard against the 1.0.25 launch crash class: duplicate LC_LOAD_DYLIB
// commands for the SAME dylib inside one arch slice. Multiple Rust
// crates each emit `-lobjc` (rustc forwards one per emitting crate,
// with no cross-crate dedup) and Objective-C objects independently
// autolink libobjc via embedded LC_LINKER_OPTION; Xcode 26's linker
// does not reliably collapse these, so the binary ships with 2+
// LC_LOAD_DYLIB entries for /usr/lib/libobjc.A.dylib. Older dyld
// tolerated it; macOS 26's dyld aborts in dyld4::prepare BEFORE main():
//
//   Termination Reason: Namespace DYLD, Code 0,
//   duplicate linked dylib '/usr/lib/libobjc.A.dylib'
//
// Fix lives in src-tauri/Cargo.toml ([patch.crates-io] objc2 / sysinfo
// vendor patches removing Rust-side `-lobjc` emissions, so only the
// canonical ObjC autolink remains); this is the tripwire that fails
// the build if any dependency re-introduces a duplicate.
//
// 同一个扫描还拦第二类启动即崩（v1.0.40 aarch64，2026-12-27 crash report）：
// LC_LOAD_DYLIB 指向**构建机**才有的绝对路径（/opt/homebrew/opt/openssl@3/
// lib/libssl.3.dylib）⇒ 用户机器 dyld "Library missing"，main() 之前 SIGABRT。
// 事前防线是 shouldUseVendoredOpenssl（lock 里有 openssl-sys 就全架构静态链）；
// 这里是事后防线：任何非系统 / 非 bundle 相对的 install name 都 fail build。
/**
 * 构建后的**签名检查**（plan 088）。
 *
 * 只警告不 fail：没有证书的贡献者也必须能构建。但必须把后果写清楚 ——
 * macOS 的屏幕录制授权绑定在代码需求上，ad-hoc 构建与系统里已授权的
 * Developer ID 记录永远匹配不上，且 macOS 15+ 不允许应用主动弹窗。
 */
function verifyAppSignature(arch) {
  const bundleDir = path.join(TAURI_BUNDLE_DIR_TRIPLE(ARCHS[arch].triple), "macos");
  let app;
  try {
    app = fs.readdirSync(bundleDir, { withFileTypes: true }).find((e) => e.name.endsWith(".app"));
  } catch {
    /* bundle 不存在时交给上一步的失败处理 */
  }
  if (!app) return;
  const info = assertAppSigned(path.join(bundleDir, app.name));
  if (info.teamId) {
    console.log(
      `[build-mac] ✓ signed: ${info.identifier ?? "?"} (Team ${info.teamId})` +
        `${info.adhoc ? " [adhoc]" : ""}`,
    );
  }
}

function assertLinkedDylibsSound(arch, stage) {  // Same layout as assertEntryPointIntact: .app is under bundle/macos/.
  const bundleDir = path.join(TAURI_BUNDLE_DIR_TRIPLE(ARCHS[arch].triple), "macos");
  const app = fs
    .readdirSync(bundleDir, { withFileTypes: true })
    .find((e) => e.name.endsWith(".app"));
  if (!app) {
    console.warn(`[build-mac] dylib check skipped: no .app in ${bundleDir}`);
    return;
  }
  const macosDir = path.join(bundleDir, app.name, "Contents", "MacOS");
  const bin = fs
    .readdirSync(macosDir)
    .map((f) => path.join(macosDir, f))
    .find((f) => fs.statSync(f).isFile());
  const buf = fs.readFileSync(bin);
  const counts = new Map();
  const foreign = [];
  for (const { cpu, name } of collectLinkedDylibNames(buf)) {
    const key = `cpu=${cpu} ${name}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!isSelfContainedDylibPath(name)) foreign.push(key);
  }
  const bad = [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([key, n]) => `${key} x${n}`);
  if (bad.length) {
    console.error(`\n[build-mac] FATAL: duplicate linked dylibs (${stage}, ${arch})`);
    for (const b of bad) console.error(`  ${b}`);
    console.error(`  macOS 26 dyld aborts at launch on duplicate LC_LOAD_DYLIB.`);
    console.error(`  A dependency re-introduced a Rust-side \`#[link(name = ...)]\` emission —`);
    console.error(`  see the [patch.crates-io] comment in src-tauri/Cargo.toml.`);
    console.error(`  Binary: ${bin}`);
    process.exit(8);
  }
  if (foreign.length) {
    console.error(`\n[build-mac] FATAL: non-self-contained linked dylibs (${stage}, ${arch})`);
    for (const f of foreign) console.error(`  ${f}`);
    console.error(`  These install names only exist on the BUILD machine (Homebrew etc.).`);
    console.error(`  dyld aborts at launch on user machines without them — the v1.0.40`);
    console.error(`  aarch64 crash (/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib).`);
    console.error(`  Fix: link the dependency statically (e.g. --features vendored-openssl),`);
    console.error(`  or bundle the dylib and rewrite its install name to @executable_path/…`);
    console.error(`  Binary: ${bin}`);
    process.exit(9);
  }
  console.log(`[build-mac] ✓ dylibs sound: no duplicates, no build-machine paths (${stage}, ${arch})`);
}

async function main() {
  if (process.platform !== "darwin") {
    console.error(
      `[build-mac] This script must run on macOS. Current host: ${process.platform}.`
    );
    console.error(`  Tauri cannot cross-compile; use the native host.`);
    process.exit(2);
  }

  const { notarize } = parseNotarizationFlag();
  const args = parseArgs();
  const arch = args.arch || detectHostArch();
  const allowCrossArch = args.allowCrossArch;
  const cfg = ARCHS[arch];
  if (!cfg) {
    console.error(`[build-mac] Unsupported arch: ${arch}. Use one of: ${Object.keys(ARCHS).join(", ")}`);
    process.exit(1);
  }

  // Refuse explicit arch that doesn't match the host (Tauri limitation)
  // unless --allow-cross-arch was passed (used by the chained `yarn build`
  // all-archs flow on a single Mac host).
  if (!allowCrossArch && arch !== "universal" && arch !== detectHostArch()) {
    console.error(
      `[build-mac] Requested --arch ${arch} but host is ${detectHostArch()}.`
    );
    console.error(`  Tauri cannot cross-compile macOS by default.`);
    console.error(`  Pass --allow-cross-arch to attempt the cross-arch build anyway.`);
    console.error(`  (Requires either Apple clang/ld cross-target support or cargo-zigbuild.)`);
    process.exit(2);
  }

  // Step 0 — nothing to do? (`--force` / CLAWDAO_FORCE_BUILD=1 overrides.)
  // Must precede the clean step below: cleaning deletes these very files.
  const version = readConfigVersion();
  if (reuseExistingBuilt(version, cfg, args.force, notarize)) return;

  console.log(`[build-mac] Target: ${arch} (${cfg.triple})${notarize ? " + --notarization" : ""}`);
  console.log("[build-mac] pipeline: reuse check → clean → env check → compile → sync → package");

  // Step 1 — clean, before anything is compiled. Only THIS arch's artifacts
  // (plus the frontend dist / sidecar bundle / this triple's tauri bundle).
  cleanThisArch(cfg);

  // Step 2 — env check.
  if (needsZigbuild(arch)) {
    checkZigbuild();
  }
  if (cfg.rustupTarget) {
    ensureRustupTarget(cfg.rustupTarget);
  }

  // 生产裁剪：`bin/launcher.js` 已内联整个模块图，`deps/node_modules` 的
  // ~1.16 万个文件是纯死重（同 build-win.mjs / build-linux.mjs / build-desktop.mjs）。
  // 下面那条 beforeBuildCommand 里的 setup-embedded-services 继承本进程 env，
  // 所以必须设在 process.env 而不是 spawn 的 env。
  process.env.CLAWDAO_BUNDLE_PRUNE_DEPS = "1";

  // Steps 3-5 — compile → sync → package. All inside `tauri build`:
  // beforeBuildCommand runs preflight → `yarn build` (tsc + vite) →
  // setup-embedded-services (sidecar sync) → inject-update-endpoint →
  // verify-updater-key, then cargo compiles and tauri writes the bundle.
  try {
    await runTauriBuild(arch);
  } catch (error) {
    console.error(`[build-mac] tauri build failed: ${error.message}`);
    process.exit(4);
  }

  console.log(`[build-mac] ✓ ${arch} build complete.`);
  console.log(`[build-mac] Bundle output: target/${cfg.triple}/release/bundle/ (relative to repo root)`);
  assertEntryPointIntact(arch, "post-build");
  assertLinkedDylibsSound(arch, "post-build");
  verifyAppSignature(arch);

  if (notarize) {
    try {
      await runNotarize(arch);
    } catch (error) {
      console.error(`[build-mac] notarize-macos.sh failed: ${error.message}`);
      process.exit(5);
    }
    console.log(`[build-mac] ✓ ${arch} notarization complete.`);
    assertEntryPointIntact(arch, "post-notarize");
    assertLinkedDylibsSound(arch, "post-notarize");
  }

  // Mirror build-desktop.mjs: auto-consolidate per-arch bundle output
  // into release/<version>/. Otherwise the README-zh_CN documented flow
  // (`yarn build:mac:arm64` → `yarn generate-manifest` → `yarn upload-release`)
  // breaks because `release/<version>/` stays empty until the user
  // manually runs `node consolidate-bundles.mjs --version X.Y.Z`. Users
  // should never need to know that script exists; consolidate is an
  // internal step. consolidate-bundles.mjs auto-detects the version from
  // the embedded tauri.conf.json when --version is omitted.
  //
  // Important: runs AFTER notarize (when --notarization is set) so
  // release/<version>/ picks up the re-signed + re-dmg'd artifacts, not
  // the unsigned originals from the first tauri build.
  try {
    await runConsolidate();
  } catch (error) {
    console.error(`[build-mac] consolidate-bundles failed: ${error.message}`);
    process.exit(6);
  }
  console.log(`[build-mac] ✓ consolidated to release/<version>/`);
}

main().catch((error) => {
  console.error(`[build-mac] Error: ${error.message}`);
  process.exit(2);
});
