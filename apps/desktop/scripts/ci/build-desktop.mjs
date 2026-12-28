#!/usr/bin/env node
/**
 * Cross-platform Tauri build runner.
 *
 * Detects the host platform and runs `tauri build` with the correct target.
 * This mirrors AIScreen's build-desktop.mjs but uses `tauri build` instead of
 * `electron-builder`.
 *
 * On macOS, `yarn build` (which calls this script) builds all three Mac archs
 * sequentially — arm64, x64, and universal — to match the AIScreen UX where
 * the catch-all `yarn build` produces one installer per arch. Each arch build
 * is delegated to `build-mac.mjs` so per-arch build/notarize logic stays in
 * one place.
 *
 * On Windows the same contract now holds (2026-10-15): `yarn build` produces
 * every Windows package the host can build — universal, arm64, and x64 —
 * via `build-win-all.mjs`, skipping (with an actionable warning) whatever
 * this machine lacks the toolchain for. Both platforms therefore share one
 * rule: **the two catch-all commands emit every artifact the platform can
 * produce**, and anything narrower is an explicit opt-in (`build:mac:arm64`,
 * `CLAWDAO_BUILD_WIN_TARGET=x64`, …).
 *
 * Usage:
 *   node scripts/ci/build-desktop.mjs                       # auto-detect host platform
 *   node scripts/ci/build-desktop.mjs --notarization        # macOS: sign + notarize each arch
 *   node scripts/ci/build-desktop.mjs --platform win32      # verify config only
 *
 * `--notarization` (macOS only) mirrors the AIScreen `yarn build --notarization`
 * ergonomics: after each unsigned build finishes, invoke notarize-macos.sh
 * which decodes MACOS_CERT_P12, re-runs `tauri build` with CSC env set,
 * submits to notarytool, staples, and validates via spctl + codesign. On Mac
 * the flag notarizes every arch (arm64 + x64 + universal).
 *
 * Requirements:
 *   - Rust toolchain (rustup, cargo)
 *   - Platform-specific Tauri deps (webkit2gtk on Linux, etc.)
 *   - Node.js 22+
 *   - For macOS all-archs: cargo-zigbuild (universal requires it; per-arch
 *     cross-compile also benefits)
 *   - For --notarization: see apps/desktop/scripts/ci/notarize-macos.sh
 */

import { execSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseNotarizationFlag } from "./parse-notarization-flag.mjs";
// Side-effect import: loads .env / .env.local / .env.production /
// .env.production.local into process.env BEFORE we spawn per-arch
// `build-mac.mjs` invocations. Children inherit via `env: { ...process.env }`,
// so the notarize child (when --notarization is passed) sees the same
// APPLE_ID / MACOS_CERT_P12 / KEYCHAIN_PASSWORD values. See
// load-build-env.mjs for the exact loading order.
import "./load-build-env.mjs";
// Side-effect import: converts UPDATER_KEY_B64 →
// TAURI_SIGNING_PRIVATE_KEY (and UPDATER_KEY_PASSWORD →
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD) in process.env so the spawned
// `tauri build` can sign the latest-*.json updater manifest. Required
// on the Windows / Linux single-arch path too — without this, tauri
// sees the embedded `tauri.conf.json -> updater.pubkey` but no
// private key in the env and aborts with:
//   "A public key has been found, but no private key. Make sure to
//    set `TAURI_SIGNING_PRIVATE_KEY` environment variable."
// (the Mac path also imports this in build-mac.mjs; importing here
// keeps the Windows / Linux branches in lockstep and avoids the
// 30-second cargo compile before the Tauri signing step blows up).
import "./load-updater-key.mjs";
import { archLabelsForTriple } from "../lib/release-artifacts.mjs";
import { cleanBeforeBuild } from "../lib/build-clean.mjs";
import { detectHostArch } from "../lib/host-arch.mjs";
import { describeHomepage, homepageConfigFile } from "../lib/homepage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");
// Repo root is one level above apps/desktop. Some steps (e.g. `yarn
// build:shared`) live in the root package.json and are not visible to
// yarn 1 from inside a workspace package, so those steps need to be
// spawned with cwd = repoRoot.
const repoRoot = path.resolve(__dirname, "../../..");

// ── WSL2 + shared-FS auto-delegation ──────────────────────────────
//
// On WSL2 with the project on /mnt/c (Windows NTFS via 9P), the Linux
// Tauri build pipeline breaks at three layers (AGENTS.md §v1.0.24+
// gotchas #1, #4, #6):
//   1. yarn workspace symlinks (NTFS reparse points don't behave
//      like POSIX symlinks — yarn install produces 0-byte .bin
//      shims and then `vite: not found` mid-build).
//   2. `bun install` for vendors (NTFS unlink failures, npmjs.com
//      TLS resets on the WSL2 NIC).
//   3. Cargo.lock v4 (Windows host's rustc 1.97 writes v4; WSL2's
//      apt rustc 1.75 can't read it without `-Znext-lockfile-bump`).
//
// Rather than make the user manually copy the project to
// `~/projects/clawdao-linux-build`, install rustup nightly, install
// minisign, and copy artifacts back, we re-exec into
// `build-linux-vm.mjs` which handles the whole chain. The wrapper
// is idempotent and no-op on native Linux, so this guard is safe to
// leave in for all platforms.
//
// Set `CLAWDAO_BUILD_LINUX_NO_VM=1` to bypass (e.g. when debugging
// the legacy path on WSL2 /mnt/c on purpose).
function isWSL2_() {
  if (process.platform !== "linux") return false;
  try {
    const ver = fs.readFileSync("/proc/version", "utf8");
    return /microsoft|wsl/i.test(ver);
  } catch {
    return false;
  }
}
function isOnSharedFS_(absPath) {
  return (
    absPath.startsWith("/mnt/") ||
    absPath.startsWith("/media/") ||
    absPath.startsWith("/host/")
  );
}
if (
  process.env.CLAWDAO_BUILD_LINUX_NO_VM !== "1" &&
  process.platform === "linux" &&
  isWSL2_() &&
  isOnSharedFS_(repoRoot)
) {
  const wrapper = path.join(__dirname, "build-linux-vm.mjs");
  if (existsSync(wrapper)) {
    console.log(
      "[build] WSL2 + shared FS (/mnt/c) detected — delegating to build-linux-vm.mjs",
    );
    console.log(
      "[build] (set CLAWDAO_BUILD_LINUX_NO_VM=1 to bypass and run on /mnt/c directly)",
    );
    // Re-exec with the same argv + env (load-updater-key.mjs side-
    // effect import above already populated TAURI_SIGNING_PRIVATE_KEY
    // in process.env, so the wrapper inherits it for the signing step).
    const r = spawnSync(process.execPath, [wrapper, ...process.argv.slice(2)], {
      stdio: "inherit",
      env: process.env,
    });
    process.exit(r.status ?? 1);
  }
}

const { notarize } = parseNotarizationFlag();
const filteredArgv = parseNotarizationFlag().remainingArgs;
// --force / --force-build: rebuild every mac arch even if
// release/<version>/ClawDao_<version>_<arch>.dmg already exists.
// Prefer flag over CLAWDAO_FORCE_BUILD=1 env so users can write
// `yarn release --force` without remembering a magic env var.
const forceRebuild =
  filteredArgv.includes("--force") || filteredArgv.includes("--force-build");
if (forceRebuild) {
  process.env.CLAWDAO_FORCE_BUILD = "1";
  // Strip the flag so it doesn't reach child processes.
  for (const flag of ["--force", "--force-build"]) {
    const i = filteredArgv.indexOf(flag);
    if (i >= 0) filteredArgv.splice(i, 1);
  }
}

const platformArgIndex = filteredArgv.indexOf("--platform");
const requestedPlatform =
  platformArgIndex >= 0 && filteredArgv[platformArgIndex + 1]
    ? filteredArgv[platformArgIndex + 1]
    : process.platform;

if (notarize && requestedPlatform !== "darwin") {
  throw new Error(
    `--notarization is only valid on macOS. Current host: ${process.platform}.`
  );
}

const packageManagerCommand = process.platform === "win32" ? "yarn.cmd" : "yarn";

/**
 * Resolve the list of Mac archs to build on the current host.
 *
 * Default: build all three — `["arm64", "x64", "universal"]` — matching
 * the AIScreen / pre-1.0.29 UX where a single `yarn build` on macOS
 * produces one installer per arch. Each per-arch invocation is delegated
 * to `build-mac.mjs --allow-cross-arch`, which routes through
 * `tauri build --runner cargo-zigbuild` so cross-arch C-deps
 * (openssl-sys, etc.) can find their sysroot + pkg-config shim.
 *
 * Escape hatch: set `CLAWDAO_BUILD_MAC_HOST_ONLY=1` to build only the
 * host arch. Use this when cargo-zigbuild / lld-macho misbehaves on
 * a specific host (e.g. if the known
 * rust-cross/cargo-zigbuild#283 lld-macho `-dead_strip` bug ever
 * regresses on a future Rust / cargo-zigbuild release). Universal is
 * always skipped in host-only mode (lipo needs both input archs, which
 * we don't build).
 *
 * History:
 * - v1.0.27 and earlier: always built all three locally on the dev
 *   machine.
 * - 5acfb3c7 (2026-09-09, v1.0.29-rc1): downgraded to host-only
 *   because the v1.0.29-rc1 dry-run hit #283 on the x86_64 cross-build.
 *   At the time the local cargo-zigbuild was an older release where the
 *   bug was active.
 * - Re-reverted in this commit: local cargo-zigbuild 0.22.3 + zig
 *   0.16.0 cross-build verified clean on Apple Silicon (2026-09-11
 *   sanity check: x86_64 + universal2 builds both finished without the
 *   `-dead_strip` linker error). The #283 reproducer is no longer
 *   reproducible with current upstream. Restore the 3-arch default
 *   and keep host-only as the env opt-in escape hatch.
 *
 * @returns {string[]}  `["arm64", "x64", "universal"]` by default;
 *   a single-element array (`["arm64"]` on Apple Silicon, `["x64"]` on
 *   Intel) when `CLAWDAO_BUILD_MAC_HOST_ONLY=1`.
 */
/**
 * Skip-if-already-built for the per-arch Mac builds used to live here. It
 * moved into build-mac.mjs (reuseExistingBuilt) because the decision needs the
 * arch's exact output names — this copy looked for `ClawDao_<ver>_arm64.dmg`
 * while tauri writes `_aarch64.dmg`, so it never fired on Apple Silicon — and
 * because it has to be made before that script's clean step, which is what
 * deletes the files being reused.
 */

function resolveMacArchs() {
  if (process.env.CLAWDAO_BUILD_MAC_HOST_ONLY === "1") {
    const arch = detectHostArch().arch;
    if (arch === "arm64" || arch === "x64") {
      console.log(
        `[build] CLAWDAO_BUILD_MAC_HOST_ONLY=1 set — building host arch only (${arch}).`,
      );
      console.log(
        `[build] (set CLAWDAO_BUILD_MAC_HOST_ONLY=0 or unset to build arm64 + x64 + universal)`,
      );
      return [arch];
    }
    throw new Error(
      `Unsupported host arch for macOS build: ${arch}. ` +
        `Expected "arm64" (Apple Silicon) or "x64" (Intel).`,
    );
  }
  return ["arm64", "x64", "universal"];
}

const platformConfigs = {
  darwin: {
    label: "macOS",
    // On macOS, `yarn build` builds all three archs (arm64 + x64 + universal)
    // sequentially. Each per-arch build is delegated to build-mac.mjs so the
    // per-arch flags / notarize flow stays in one place. Set
    // CLAWDAO_BUILD_MAC_HOST_ONLY=1 to opt out of cross-arch + universal
    // (see resolveMacArchs docstring for the cargo-zigbuild #283 escape
    // hatch context).
    tauriArgs: null,
    macArchs: resolveMacArchs(),
    requiredCommands: [
      { name: "cargo", help: "Install Rust via https://rustup.rs" },
    ],
  },
  linux: {
    label: "Linux",
    tauriArgs: ["tauri", "build"],
    requiredCommands: [
      { name: "cargo", help: "Install Rust via https://rustup.rs" },
      { name: "pkg-config", help: "sudo apt install pkg-config" },
    ],
  },
  win32: {
    label: "Windows",
    // Windows 出 NSIS。v1.0.28 的理由是 WiX 3.14（32 位链接器）处理不了
    // resources/embedded/agent-server 的万级文件（main.wixobj 膨胀到 ~45 MB，
    // light.exe 立刻 OOM，表现为 Tauri 2 的误导性报错「failed to run light.exe」）。
    // ⚠ 2026-10-14 实测：发布裁剪把进包文件数降到 136 后，同一个 light.exe
    // 一次通过并打出合法 MSI —— 该阻塞已消失，见
    // docs/guides/windows-installer-strategy.md §3.2。默认仍保持 nsis，
    // 因为 MSI 的装机行为尚未验证（§4 阶段 1.2 / 1.3）。
    // Mac/Linux 仍用全局 `bundle.targets: "all"` 默认值（Tauri 2 的 schema
    // 不允许 per-platform 的 `bundle.windows.targets` 覆盖 —— 只有 CLI flag
    // 这一条路；别把 `targets` 写进 tauri.conf.json 的 `bundle.windows`）。
    tauriArgs: ["tauri", "build", "--bundles", "nsis"],
    // ── 这段历史的教训仍然成立，但结论已经变了（2026-10-15）─────────────
    // 曾经的问题：这条路径不带 `--target`，**宿主 CPU 静默决定产物架构**。
    // 在 ARM64 Windows VM（Apple Silicon Mac + UTM/Parallels，本项目的常见
    // 构建宿主）上就产出了 aarch64 安装包：NSIS 的 setup.exe 是 32 位 x86
    // stub，本机装得好好的，失败只在别人的 Intel 机器上以
    // 「此应用无法在你的电脑上运行」爆出来 —— 零可操作信息的系统弹窗。
    //
    // 当时的修法是"显式 --target + 默认永远 x86_64"。**这条纪律本身没错**：
    // x64 是唯一能在 Intel 上原生跑的架构，它必须永远在产物列表里。
    //
    // 但它顺带把范围收窄成了"只产出一个包"——这台 ARM64 宿主原生编 ARM64 的
    // 能力被白白扔掉，且与 macOS（默认三个 arch）行为不一致。于是现在：
    //
    //   - 包集合由 lib/win-target.mjs 的 resolveWindowsBuildSet() 决定
    //     （默认 universal + arm64 + x64 三个都打）
    //   - x64 依然**永远在场**，它是 Intel 可用的那个
    //   - 实际执行全部委托 build-win-all.mjs / build-win.mjs
    //
    // `defaultTargetTriple` 现在只剩"预检需要一个默认值"这一层含义，
    // 真正编译时的 triple 由 build-win.mjs 逐包决定。
    defaultTargetTriple: "x86_64-pc-windows-msvc",
    requiredCommands: [
      { name: "cargo", help: "Install Rust via https://rustup.rs" },
    ],
  },
};

/**
 * Windows 的 target 判定**不再**在这里发生。
 *
 * 它曾经是 v1.0.32 fix-03 的一部分（resolveWindowsTargetTriple）：本脚本自己
 * 解析 triple、自己跑 "tauri build --target"、自己做 MSVC 注入。那条路只产出
 * **一个**包，与 macOS 的三个 arch 不一致，也让这个脚本同时背上了「编排」和
 * 「单架构打包」两件事。
 *
 * 2026-10-15 起 Windows 分支整体委托 build-win-all.mjs（见 main() 的 win32
 * 分支）：包集合的判定在 lib/win-target.mjs 的 resolveWindowsBuildSet()，
 * 预检侧的判定仍在 resolveWindowsTargetPlan() —— 两者的分工见那个文件的头部
 * 说明。宿主架构、MSVC 探测、bun target 这些细节由 build-win.mjs 负责，
 * 本脚本不再 import。
 */

const config = platformConfigs[requestedPlatform];
if (!config) {
  throw new Error(
    `Unsupported platform "${requestedPlatform}". Expected one of: ${Object.keys(platformConfigs).join(", ")}`,
  );
}

// Tauri cannot cross-compile; verify we're on the correct host
if (requestedPlatform !== process.platform) {
  throw new Error(
    `Tauri build for ${config.label} must run on ${config.label}. Current host is ${process.platform}.`,
  );
}

// Verify required system commands
for (const requirement of config.requiredCommands) {
  const exists = commandExists(requirement.name);
  if (!exists) {
    throw new Error(
      `Missing required command "${requirement.name}" for ${config.label} packaging. ${requirement.help}`,
    );
  }
}

async function main() {
  console.log(`\n[build] Starting ${config.label} Tauri build...\n`);

  // Step -1: Preflight — refuse to build on a projected / virtual
  // filesystem (psf, OneDrive, etc.) where yarn workspace symlinks fail
  // with EISDIR. Mac/Linux pass through (no-op). Win NTFS proceeds.
  // See scripts/check-build-env.mjs and docs/adr/021-*.
  runPreflightCheck();

  // Step 0: Smart-clean prior TS/Vite outputs so the package always reflects
  // the latest source. The cleaner is idempotent within a short TTL window
  // (override with PREBUILD_CLEAN_TTL, force with PREBUILD_CLEAN_FORCE=1),
  // so consecutive `yarn build` invocations in the same build cycle skip the
  // deletion. See scripts/ci/prebuild-clean.mjs for the exact policy.
  await runSpawn(
    process.execPath,
    [path.join(workspaceRoot, "scripts", "ci", "prebuild-clean.mjs")],
    "prebuild-clean"
  );

  // Step 1: Install dependencies
  await runSpawn(packageManagerCommand, ["install"], "yarn install");

  // Step 2: Build shared packages. `build:shared` is defined in the
  // root package.json, not in apps/desktop/package.json, so spawn yarn
  // with cwd = repoRoot for this step.
  await runSpawn(packageManagerCommand, ["run", "build:shared"], "yarn build:shared", { cwd: repoRoot });

  // Step 3: Setup embedded services (Bun + agent-server deps + vendors).
  // The unified script (`scripts/ci/setup-embedded-services.cjs`) walks
  // `resources/embedded/*/manifest.json`, downloads the platform-matched
  // Bun, runs `bun install` for the service's own deps in `deps/`, and
  // materializes each `manifest.vendors[]` entry under
  // `vendors/<name>/`. The legacy `setup-pi-gateway-runtime.cjs` and
  // `setup-openclaw-runtime.cjs` shims were removed in v1.1 of the
  // naming dictionary; calling the unified script is now the only path.
  // Idempotent (caches by Bun version + vendor versions) so re-running
  // per arch is a fast no-op when the cache is warm.
  const setupScript = path.join(
    workspaceRoot,
    "scripts",
    "ci",
    "setup-embedded-services.cjs",
  );
  // 打开生产裁剪：`bin/launcher.js` 已内联整个模块图，`deps/node_modules`
  // 的 ~1.16 万个文件是纯死重。设在这里而不是 spawn 的 env 里，是因为后面
  // 的 `tauri build` 会再次触发 beforeBuildCommand → 同一脚本，继承
  // process.env 才能保证这一次发布产物是真裁过的。`yarn dev:desktop` 不经过
  // 本脚本（直连 tauri dev），dev 的 node bundle 仍需要那棵树。
  process.env.CLAWDAO_BUNDLE_PRUNE_DEPS = "1";
  await runSpawn(process.execPath, [setupScript], "setup-embedded-services");

  if (requestedPlatform === "darwin") {
    // Step 4 (macOS): build each arch in `config.macArchs`
    // (default `["arm64", "x64", "universal"]`; one element when
    // CLAWDAO_BUILD_MAC_HOST_ONLY=1 — see resolveMacArchs docstring).
    // Each per-arch invocation handles its own tauri build + (when
    // --notarization) notarize-macos.sh step with the correct
    // per-arch BUNDLE_DIR.
    //
    // `--allow-cross-arch` is passed for the 3-arch default path so
    // build-mac.mjs routes non-host archs (and universal) through
    // `tauri build --runner cargo-zigbuild`, which gives the cross-arch
    // C-deps (openssl-sys, etc.) the sysroot + pkg-config shim they
    // need. With CLAWDAO_BUILD_MAC_HOST_ONLY=1, host==target so
    // build-mac.mjs's needsZigbuild() returns false and the
    // cargo-zigbuild path is skipped automatically (no-op flag in
    // that case).
    // 这里曾经导出一个 CLAWDAO_CHAINED_ARCH=1，让 build-mac.mjs 别整体清
    // release/<version>/。现在 build-mac 的清理是**按 arch** 的
    // （release-artifacts.mjs 的 wipeArchArtifacts），天然不会删掉上一个 arch
    // 刚打好的包，这个开关没人读了 —— 去掉。
    for (const arch of config.macArchs) {
      console.log(`\n[build] ── Mac arch: ${arch}${notarize ? " (+ notarization)" : ""} ──\n`);

      // Skip-if-already-built lives in build-mac.mjs (reuseExistingBuilt) —
      // it has to be decided there, before that script's clean step deletes
      // the artifacts being reused, and it needs this arch's exact output
      // names. `--force` / CLAWDAO_FORCE_BUILD=1 (exported above) overrides.
      const buildMacArgs = [
        path.join(workspaceRoot, "scripts", "ci", "build-mac.mjs"),
        "--arch", arch,
        "--allow-cross-arch",
      ];
      if (notarize) buildMacArgs.push("--notarization");
      await runSpawn(process.execPath, buildMacArgs, `build:mac:${arch}`);
    }

    console.log(`\n[build] ✓ All Mac archs built (${config.macArchs.join(", ")})${notarize ? " + notarized" : ""}.\n`);
  } else if (requestedPlatform === "win32") {
    // Step 4 (Windows): 委托 build-win-all.mjs —— 与 mac 委托 build-mac.mjs
    // 同一形状（编排器只管"打哪几个 / 什么顺序"，per-arch 逻辑留在各自脚本里）。
    //
    // 为什么不能继续在这里直接 `tauri build --target <triple>`：那只产出
    // **一个**包，而 `yarn build` / `yarn release` 的目标是"一次命令产出该平台
    // 能产出的全部产物"（macOS 上一直是三个 arch）。Windows 侧要凑齐三个包，
    // 需要的不是三行 `tauri build`，而是能力探测（缺工具就跳过而不是中止）、
    // 固定的安全顺序（universal 的暂存资源不能被后一步清掉）、以及收尾自检。
    // 那些都在 build-win-all.mjs 里，见它的头部说明。
    //
    // 本分支之前自己做的两件事，现在由下游脚本各自负责，不要在这里重复：
    //   - MSVC 环境注入 → build-win.mjs 的 msvcEnvForChild（它还多了
    //     CLAWDAO_BUN_TARGET_TRIPLE / CLAWDAO_BUILD_WIN_TARGET 两个下游必需项）
    //   - CLAWDAO_BUNDLE_PRUNE_DEPS → build-win.mjs 设置 process.env
    console.log(`\n[build] ── Windows packages (delegating to build-win-all.mjs) ──\n`);
    const buildWinAllArgs = [path.join(workspaceRoot, "scripts", "ci", "build-win-all.mjs")];
    if (forceRebuild) buildWinAllArgs.push("--force");
    await runSpawn(process.execPath, buildWinAllArgs, "build:win:all");
  } else {
    // Step 4 (linux): single-arch tauri build.
    // 打包前清理，与 build-mac / build-win 用同一套（lib/build-clean.mjs）。
    //
    // linux 保持不带 --target：它走 build-linux-vm.mjs / AppImage repack 那条
    // 路径，bundle 目录与版本号在下方 step 4b 里是硬编码的
    // （`ClawDao_1.0.25_aarch64.AppImage`），改 bundle 路径会连带改到那条
    // 本机无法验证的链路。这里只把"正在按宿主架构构建"这件事**显式打出来**。
    const hostArch = detectHostArch().arch === "arm64" ? "aarch64" : "x86_64";
    const targetTriple = `${hostArch}-unknown-linux-gnu`;

    cleanBeforeBuild({
      workspaceRoot,
      tag: "build",
      triple: null,
      labels: archLabelsForTriple(targetTriple),
    });

    console.log(
      `[build] Linux target: host triple (${targetTriple}) — no --target, ` +
        `bundle lands in target/release/bundle`,
    );

    // 官网地址（安装器欢迎页侧栏里显示的那一行）：默认取 tauri.conf.json 的
    // bundle.homepage，构建时可用 CLAWDAO_HOMEPAGE 覆盖。`--config` 支持多次
    // 且按顺序合并 ⇒ 这个片段只覆盖 bundle.homepage，不影响别的键。
    //
    // ⚠⚠ 片段**必须走文件**（相对路径），不能内联 JSON —— Windows 上
    //   runSpawn(…, { shell: true }) 会经过 cmd.exe，cmd 会把内联 JSON 里的
    //   双引号全吃掉 ⇒ tauri 收到 `{bundle:{homepage:https://limschain.com}}`
    //   ⇒ "failed to parse config … as JSON: key must be a string"（2026-10-24 实测）。
    //   详见 scripts/lib/homepage.mjs 的文件头注释。
    const homepageConfigPath = homepageConfigFile({ cwd: workspaceRoot });
    if (homepageConfigPath) config.tauriArgs.push("--config", homepageConfigPath);
    console.log(`[build] ${describeHomepage()}`);

    await runSpawn(packageManagerCommand, config.tauriArgs, "tauri build");
    console.log(`\n[build] ✓ ${config.label} build completed successfully (${targetTriple}).\n`);

    // Step 4b (linux only): drop real bun back into the AppImage. Tauri's
    // linuxdeploy bundle can only sees a `bin/bun` shell stub inside the
    // AppImage (its ldd --unused scan aborts on bun's unused direct
    // libpthread/libdl deps). The stub execs `bin/.bun.real`, which is
    // installed by the repack-appimage helper from the clawdao-builder image.
    if (requestedPlatform === "linux") {
      const repackArgs = [
        "/usr/local/bin/repack-appimage",
        path.join(workspaceRoot, "apps/desktop/src-tauri/target/release/bundle/appimage/ClawDao_1.0.25_aarch64.AppImage"),
        path.join(workspaceRoot, "packages/clawdao/bin/bun"),
      ];
      await runSpawn("/usr/local/bin/repack-appimage", [repackArgs[1], repackArgs[2]], "repack-appimage");
    }
  }

  // Step 5: Consolidate per-arch bundle output into a single
  // release/<version>/ directory (mirrors the AIScreen electron-builder
  // layout). This makes `upload-release.mjs` and CI artifact collection
  // trivial, and optionally cleans the per-arch target dirs to reclaim
  // disk space.
  const consolidateArgs = [
    path.join(workspaceRoot, "scripts", "ci", "consolidate-bundles.mjs"),
  ];
  await runSpawn(process.execPath, consolidateArgs, "consolidate-bundles");
}

function runSpawn(bin, args, label, opts = {}) {
  console.log(`[build] ${label}...`);
  const child = spawn(bin, args, {
    cwd: opts.cwd || workspaceRoot,
    stdio: "inherit",
    env: { ...process.env, ...(opts.env || {}) },
    shell: process.platform === "win32",
  });

  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} failed with exit code ${code ?? "unknown"}`));
      }
    });
  });
}

function commandExists(name) {
  const checker = process.platform === "win32" ? "where" : "command";
  const args = process.platform === "win32" ? [name] : ["-v", name];

  try {
    execSync(`${checker} ${args.join(" ")}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

main().catch((error) => {
  console.error(`\n[build] ERROR: ${error.message}\n`);
  process.exit(1);
});

// ── helpers ────────────────────────────────────────────────────────

function runPreflightCheck() {
  // Resolve the monorepo root. build-desktop.mjs lives at
  // apps/desktop/scripts/ci/, so root is 4 levels up.
  const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const checkScript = path.join(repoRoot, "scripts", "check-build-env.mjs");
  if (!existsSync(checkScript)) {
    console.warn(
      `[build] ⚠ preflight script not found at ${checkScript}; skipping`,
    );
    return;
  }
  console.log(`[build] Running preflight: node ${path.relative(repoRoot, checkScript)}`);
  const r = spawnSync(process.execPath, [checkScript], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (r.status !== 0) {
    console.error(
      `[build] Preflight failed (exit ${r.status}). Refusing to build on unsupported filesystem.`,
    );
    console.error(
      `  See docs/guides/multi-platform-vm-dev.md for VM-based alternatives.`,
    );
    process.exit(r.status || 1);
  }
}
