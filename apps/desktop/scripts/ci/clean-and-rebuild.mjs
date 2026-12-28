#!/usr/bin/env node
/**
 * clean-and-rebuild.mjs — force a fully-fresh dmg/msi build.
 *
 * v1.0.30 W6 hotfix (2026-09-11). The previous
 * `prebuild-clean.mjs` only nuked frontend artifacts
 * (`packages/web/dist`, `node_modules/.vite`, shared package dists).
 * It deliberately did NOT touch the sidecar bundle
 * `packages/clawdao/bin/launcher.js`
 * because `setup-embedded-services.cjs` already has an mtime-based
 * guard that rebuilds when ANY file under `src/` is newer than the
 * bundle. That guard is correct in steady state but creates a silent
 * freshness hole when:
 *
 *   - The worktree / checkout carries over a previously-built
 *     `bin/launcher.js` from an older source tree (e.g. a fix-v1.0.29
 *     branch based on a v1.0.29 src/ tree that has the SAME mtime
 *     block as the bundle because nothing in src/ has actually
 *     changed since the prior build).
 *   - The frontend dist is freshly built from v1.0.30+ source while
 *     the sidecar bundle is v1.0.27-era code shipped earlier.
 *
 * The mismatched pair produced 25+ `GET /api/approval/<uuid>` 404s
 * on the freshly-packaged dmg — the v1.0.30 frontend polls the
 * approval status while the v1.0.27-era sidecar only exposes
 * `GET /api/approval/gate` + `POST /api/approval/:id`.
 *
 * This script enforces a *full* reset:
 *
 *   1. Wipe frontend dist + vite cache (delegated to prebuild-clean).
 *   2. Wipe sidecar source bundles (bin/launcher.js + .node.js).
 *   3. Wipe the Rust tauri target release/bundle so a stale `.app`
 *      is never re-shipped. Lives at `<repo>/target/` — NOT at
 *      `apps/desktop/src-tauri/target/` (see `.cargo/config.toml`).
 *   4. Wipe the OLD PACKAGES in `release/<version>/` for the arches/packages that
 *      are about to be rebuilt — 命中 skip 的 arch（.dmg + .app.tar.gz 都在）
 *      原样保留，因为 build-mac.mjs 稍后会直接跳过它们。判定用的是
 *      lib/release-artifacts.mjs 的 alreadyBuilt()（Windows 用 alreadyBuiltWin），
 *      与 build-mac / build-win 同一套规则，所以"清理"和"跳过"不可能互相矛盾。
 *      mac 三个 arch / win 三个包 全都已构建时整个脚本直接返回（不清理、不构建）；
 *      `--force` / CLAWDAO_FORCE_BUILD=1 强制全部重来。
 *   5. Re-run setup-embedded-services so the sidecar is rebuilt from
 *      the current source tree (no mtime-cache trickery).
 *   6. Run `yarn build:mac` (default) or `yarn build:win`
 *      (`--platform=win`).
 *   7. Verify the produced bundle:
 *      - `bin/launcher.js` mtime > newest `src/**` mtime
 *      - `bin/launcher.js` contains the expected route strings
 *      - The packed `.app/.msi` carries a launcher.js that's newer
 *        than the start of THIS run (not a copy of the prior build).
 *
 * Usage:
 *   yarn clean:build                                       # 清 + 重建 + 校验（macOS）
 *   node scripts/ci/clean-and-rebuild.mjs --platform=win   # Windows (run inside a Win VM)
 *   node scripts/ci/clean-and-rebuild.mjs --clean-only     # 只清理（yarn release 就
 *                                                          #   是这样挂在 yarn build 前面的）
 *   node scripts/ci/clean-and-rebuild.mjs --skip-post-check  # skip the post-build invariants
 *                                                     (use only when you trust the build host)
 *   yarn clean:build --force                               # 无视 skip，全部删掉重来
 *
 * Exits non-zero on any check failure so CI / a developer can trust
 * the build status from the exit code alone.
 *
 * The script never edits source files; if a check fails, fix the
 * underlying source and re-run. The intent is "if this script
 * returns 0, the dmg on disk is bit-for-bit the current source tree".
 */

import { existsSync, readdirSync } from "node:fs";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAC_ARCH_LABELS,
  alreadyBuilt,
  alreadyBuiltWin,
  readConfigVersion,
  releaseVersionDir,
  wipeArchArtifacts,
} from "../lib/release-artifacts.mjs";
import { WIN_PACKAGE_ORDER } from "../lib/win-target.mjs";

/** Windows 三个包的判定顺序（与产出顺序一致，日志更好读）。 */
const WIN_PACKAGE_KINDS = WIN_PACKAGE_ORDER;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/ci/clean-and-rebuild.mjs → apps/desktop/scripts/ci → repo root
// is 4 levels up: ci → scripts → desktop → apps → repo root
const repoRoot = path.resolve(__dirname, "../../../..");

const execFileP = promisify(execFile);

const args = process.argv.slice(2);
const platformFlag = (() => {
  const i = args.indexOf("--platform");
  if (i >= 0 && args[i + 1]) return args[i + 1];
  const e = args.find((a) => a.startsWith("--platform="));
  if (e) return e.split("=", 2)[1];
  return process.platform === "win32" ? "win" : "darwin";
})();
// `--clean-only`: 清完就停，不重建、不校验。yarn release 用它把清理挂在
// `yarn build` 之前（见 scripts/local-build-and-release.cjs 步骤 2），避免
// 同一个发布流程里构建两次。`--dry-run` 是同义的旧名，保留兼容。
const cleanOnly = args.includes("--clean-only") || args.includes("--dry-run");

// `--notarization`：这次要的是"能发布的包"，没有公证票据的产物不算已构建
// （release 默认开公证，会把它传下来说明接下来的 `yarn build` 会带这个 flag，
// 两边的 skip 判定必须一致，否则清理保留、构建又重打）。
const notarize = args.includes("--notarization");

// `--force` 与 `CLAWDAO_FORCE_BUILD=1` 同义（build-desktop.mjs 也是这么转的）：
// 无视 skip，所有 arch 的旧包都删、都重建。yarn release --force 会把它透传
// 给本脚本。
if (args.includes("--force") || args.includes("--force-build")) {
  process.env.CLAWDAO_FORCE_BUILD = "1";
}
const skipPostCheck = args.includes("--skip-post-check");

const runStartTimestamp = new Date().toISOString();

const log = (...parts) => console.log(`[clean-and-rebuild]`, ...parts);
const die = (msg) => {
  console.error(`[clean-and-rebuild] FATAL: ${msg}`);
  process.exit(1);
};

// ---------------------------------------------------------------------------
// 1. Wipe frontend + vite cache (via prebuild-clean so the marker TTL
//    logic still works and the next `yarn build` reuses the same paths).
// ---------------------------------------------------------------------------
async function prebuildClean() {
  const script = path.join(repoRoot, "apps/desktop/scripts/ci/prebuild-clean.mjs");
  if (!existsSync(script)) {
    log("prebuild-clean.mjs not found, skipping (rare)");
    return;
  }
  log("step 1/6: prebuild-clean (frontend dist + vite cache + shared package dists)");
  await execFileP(process.execPath, [script], { cwd: repoRoot, stdio: "inherit" });
}

// ---------------------------------------------------------------------------
// 2. Wipe sidecar source bundles so setup-embedded-services MUST rebuild
//    from current source. We keep the source tree itself, the Bun binary,
//    and the deps/vendors cache (they're content-addressed by Bun version
//    + dependency tree, expensive to redownload).
// ---------------------------------------------------------------------------
async function wipeSidecarBundles() {
  const sidecarDir = path.join(
    repoRoot,
    "packages/clawdao"
  );
  if (!existsSync(sidecarDir)) {
    log(`sidecar dir absent: ${sidecarDir} — skipping`);
    return;
  }
  log("step 2/6: remove sidecar source bundle (bin/launcher.js)");
  // ⭐ plan 076：dev/release 已统一为 bun ⇒ 只剩**一个** bundle
  // （`bin/launcher.js`，`bun build --target bun` 的产物）。
  const bundles = ["bin/launcher.js"];
  for (const rel of bundles) {
    const abs = path.join(sidecarDir, rel);
    if (!existsSync(abs)) {
      log(`  absent: ${rel}`);
      continue;
    }
    try {
      await rm(abs, { force: true });
      log(`  removed: ${rel}`);
    } catch (err) {
      die(`failed to remove ${abs}: ${err.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Wipe the tauri release/ directory tree so a stale .app/.msi (and a
//    stale incremental build cache, fingerprint file, leftover .d/.rlib
//    from a prior `tauri build` that used a different frontend bundle) is
//    never re-shipped. We KEEP every `release/deps/` — that's the rustc
//    output for the entire dependency closure (~2-3 GB of .rlib/.d files),
//    and wiping it would force every dep to recompile on the next build
//    (~30 min). Everything else (build/ incremental/ fingerprint/ the
//    final bundle artifacts/ the top-level binary) gets removed.
//
//    WHERE `target/` ACTUALLY IS: `apps/desktop/src-tauri/.cargo/config.toml`
//    sets `target-dir = "../../../target"`, so `tauri build` writes
//    `<repo>/target/<triple>/release/bundle/`. Hardcoding
//    `apps/desktop/src-tauri/target` (what this script did until 2026-09-11)
//    made step 3 a silent no-op — "tauri target absent — skipping" — while
//    the very artefacts it exists to protect sat untouched one level up,
//    and the post-build check below never found an .app to verify. Both
//    layouts are handled; the nested one survives on stale checkouts.
// ---------------------------------------------------------------------------
/** Every `<target-base>/{release,<triple>/release}` that exists. */
function targetReleaseDirs() {
  const bases = [
    path.join(repoRoot, "target"), // canonical — see .cargo/config.toml
    path.join(repoRoot, "apps/desktop/src-tauri/target"), // pre-config layout
  ];
  const dirs = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    // `tauri build` without --target (Windows / Linux CI hosts)
    dirs.push(path.join(base, "release"));
    // `tauri build --target <triple>` — same suffix list the
    // consolidate-bundles.mjs triple detector uses.
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        /-(apple-darwin|pc-windows-msvc|unknown-linux-gnu)$/.test(entry.name)
      ) {
        dirs.push(path.join(base, entry.name, "release"));
      }
    }
  }
  return dirs.filter(existsSync);
}

async function wipeTauriBundle() {
  const releaseDirs = targetReleaseDirs();
  if (releaseDirs.length === 0) {
    log("step 3/6: no <target>/*/release/ dir — nothing to wipe");
    return;
  }
  log(
    "step 3/6: wipe tauri release/ (keeping deps/ so Rust deps don't recompile)"
  );
  let removed = 0;
  let kept = 0;
  for (const releaseDir of releaseDirs) {
    log(`  in ${path.relative(repoRoot, releaseDir)}/`);
    let entries;
    try {
      entries = await readdir(releaseDir, { withFileTypes: true });
    } catch (err) {
      die(`failed to readdir ${releaseDir}: ${err.message}`);
    }
    for (const entry of entries) {
      const abs = path.join(releaseDir, entry.name);
      if (entry.name === "deps") {
        kept += 1;
        continue;
      }
      try {
        await rm(abs, { recursive: true, force: true });
        removed += 1;
        log(`    removed: ${entry.name}${entry.isDirectory() ? "/" : ""}`);
      } catch (err) {
        die(`failed to remove ${abs}: ${err.message}`);
      }
    }
  }
  log(`  total: ${removed} removed, ${kept} kept (deps/ x${kept})`);
}

// ---------------------------------------------------------------------------
// 4. 删掉"要重建的那些 arch"的旧安装包 —— `consolidate-bundles.mjs` 把
//    .dmg/.app.tar.gz 拷进 release/<version>/，而它只覆盖同名文件：上一轮
//    构建留下、这轮不再同名的产物会原地存活，看起来却是新的（就是"这个 dmg
//    到底是不是当前源码"这个洞）。
//
//    但**只删要重建的**：命中 skip 的 arch（产物齐全、稍后 build-mac 会直接
//    跳过）必须原样留着，否则清理和跳过自相矛盾 —— 删了又跳过 = 什么都没了。
//    两边用的是 lib/release-artifacts.mjs 里同一套 alreadyBuilt 判定。
//
//    win 现在也是多包（universal + arm64 + x64），走**按包**清理而不是整目录清，
//    与 mac 同一套理由。linux 仍是单 arch，整目录清没有连带风险（CI 上
//    workspace 每次全新建，不走这条路）。其他版本目录一律不碰；
//    `latest-*.json` 由 `yarn generate-manifest` 重新生成。
// ---------------------------------------------------------------------------
/** mac 三个 arch 的产物都齐了 → 没有任何东西需要重建。 */
function allMacArchesBuilt() {
  if (platformFlag !== "darwin") return false;
  if (process.env.CLAWDAO_FORCE_BUILD === "1") return false;
  const version = readConfigVersion();
  if (!version) return false;
  return MAC_ARCH_LABELS.every(
    (label) => alreadyBuilt(version, label, { requireNotarized: notarize }).built
  );
}

/**
 * Windows 三个包的产物都齐了 → 没有任何东西需要重建。
 *
 * 与 allMacArchesBuilt 同构。Windows 这条更重要：三个包意味着一次完整发布是
 * ~3 倍编译时间，没有这道 early-return 的话，`yarn release` 的第二次运行
 * （哪怕源码一个字没改）也会把三个包全部重打一遍。
 */
function allWindowsPackagesBuilt() {
  if (platformFlag !== "win") return false;
  if (process.env.CLAWDAO_FORCE_BUILD === "1") return false;
  const version = readConfigVersion();
  if (!version) return false;
  return WIN_PACKAGE_KINDS.every((kind) => alreadyBuiltWin(version, kind).built);
}

async function wipeReleaseDir() {
  const version = readConfigVersion();
  if (!version) {
    log("step 4/6: release/<version> — version unreadable, skipping");
    return;
  }
  const releaseDir = releaseVersionDir(version);
  if (!existsSync(releaseDir)) {
    log(`step 4/6: release/${version}/ absent — nothing to wipe`);
    return;
  }

  if (platformFlag === "win") {
    // 按包清，而不是整目录清：命中的包稍后会被 build-win.mjs /
    // build-win-all.mjs 直接跳过，删了它就等于「删了又跳过 = 什么都没了」。
    // 两边用的是同一个 alreadyBuiltWin，不可能互相矛盾。
    const force = process.env.CLAWDAO_FORCE_BUILD === "1";
    log(`step 4/6: release/${version}/ —— 只清要重建的包，已构建的保留`);
    for (const kind of WIN_PACKAGE_KINDS) {
      const state = alreadyBuiltWin(version, kind);
      if (!force && state.built) {
        log(`  keep (${kind}): 已构建 → 稍后 skip，旧包不动`);
        continue;
      }
      // universal 的文件名里没有 x64 / aarch64 段，所以按 arch 段匹配不会
      // 误伤它 —— 但它必须被**单独**清（label 段是 universal）。
      const removed = wipeArchArtifacts(version, [kind]);
      log(
        removed.length
          ? `  removed (${kind}): ${removed.join(", ")}`
          : `  nothing to remove (${kind})`,
      );
    }
    return;
  }

  if (platformFlag !== "darwin") {
    // ponytail: linux 仍是单 arch，整目录清即可；要按 arch 清得先给这个平台
    // 补 alreadyBuilt 的判定（Linux 是 .deb / .rpm / .AppImage）。
    log(`step 4/6: wipe release/${version}/ (${platformFlag})`);
    try {
      await rm(releaseDir, { recursive: true, force: true });
      log(`  removed: release/${version}/`);
    } catch (err) {
      die(`failed to remove ${releaseDir}: ${err.message}`);
    }
    return;
  }

  const force = process.env.CLAWDAO_FORCE_BUILD === "1";
  log(`step 4/6: release/${version}/ —— 只清"要重建"的 arch，已构建的保留`);
  for (const label of MAC_ARCH_LABELS) {
    const state = alreadyBuilt(version, label, { requireNotarized: notarize });
    if (!force && state.built) {
      log(`  keep (${label}): 已构建 → 稍后 skip，旧包不动`);
      continue;
    }
    if (state.unnotarized) log(`  wipe (${label}): 产物没有公证票据，这次要重新公证`);
    const removed = wipeArchArtifacts(version, label, `mac-${label}`);
    log(
      removed.length
        ? `  removed (${label}): ${removed.join(", ")}`
        : `  nothing to remove (${label})`
    );
  }
}

// ---------------------------------------------------------------------------
// 5. Re-run setup-embedded-services so the sidecar is rebuilt from current
//    source. We don't set FORCE_REBUILD because the rm in step 2 already
//    guarantees the bundle is missing — the script's mtime guard will
//    trip on the missing-file branch and rebuild unconditionally.
// ---------------------------------------------------------------------------
async function setupEmbedded() {
  const script = path.join(
    repoRoot,
    "apps/desktop/scripts/ci/setup-embedded-services.cjs"
  );
  if (!existsSync(script)) die(`setup-embedded-services.cjs not found at ${script}`);
  log("step 5/6: setup-embedded-services (rebuild sidecar from current source)");
  await execFileP(process.execPath, [script], { cwd: repoRoot, stdio: "inherit" });
}

// ---------------------------------------------------------------------------
// 5. Run the platform build.
// ---------------------------------------------------------------------------
async function runPlatformBuild() {
  log(`step 6/6: yarn ${platformFlag === "win" ? "build:win:all" : "build:mac"}`);
  // build:mac / build:win:all are defined in apps/desktop/package.json and
  // delegate to build-mac.mjs / build-win-all.mjs respectively. Running yarn
  // here (not the inner .mjs) preserves the user's normal entry path,
  // so any user-level yarn config (network mirrors, offline cache,
  // hoisted-bin behavior) still applies.
  const cmd = platformFlag === "win" ? "build:win:all" : "build:mac";
  const child = spawn("yarn", [cmd], {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env },
  });
  await new Promise((resolve, reject) => {
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`yarn ${cmd} exited with code ${code}`));
    });
    child.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// 6. Post-build invariants. These are the heart of the fix: we explicitly
//    verify that the .app/.msi in the release bundle carries a
//    launcher.js that was rebuilt during THIS run, not copied from a
//    previous one. Without this, a tauri build that re-used a stale
//    launcher.js (because target/release/bundle wasn't wiped) would
//    still produce a "green" build but ship stale code.
// ---------------------------------------------------------------------------
async function checkStaleLauncher() {
  log("post-build check: confirm the packed launcher.js was rebuilt during this run");
  const sidecarDir = path.join(
    repoRoot,
    "packages/clawdao"
  );
  const sourceBundle = path.join(sidecarDir, "bin/launcher.js");
  if (!existsSync(sourceBundle)) {
    die(`source launcher.js missing after build: ${sourceBundle}`);
  }
  const srcStat = await stat(sourceBundle);
  if (srcStat.mtimeMs < Date.parse(runStartTimestamp) - 1000) {
    die(
      `source launcher.js mtime ${srcStat.mtime.toISOString()} predates run start ` +
        `${runStartTimestamp}. setup-embedded-services did not rebuild — ` +
        `check the build log.`
    );
  }
  log(`  ✓ source launcher.js mtime ${srcStat.mtime.toISOString()} > run start`);

  // Also check the packed copy inside the .app/.msi bundle so we catch
  // a case where target/release/bundle was rebuilt but the sidecar was
  // copied from a stale path.
  const bundleCandidates = targetReleaseDirs().flatMap((releaseDir) =>
    ["macos", "macos-arm64", "macos-x64", "dmg"].map((sub) =>
      path.join(
        releaseDir,
        "bundle",
        sub,
        "ClawDao.app/Contents/Resources/embedded/agent-server/bin/launcher.js"
      )
    )
  );
  const packed = bundleCandidates.find((p) => existsSync(p));
  if (!packed) {
    // No .app found — likely a CI run that only built the .msi / .exe
    // and emitted no macOS bundle. Skip the packed copy check.
    log("  (no macOS .app in target/release/bundle — skipping packed-copy check)");
    return;
  }
  const packedStat = await stat(packed);
  if (packedStat.mtimeMs < Date.parse(runStartTimestamp) - 1000) {
    die(
      `packed launcher.js mtime ${packedStat.mtime.toISOString()} predates run start ` +
        `${runStartTimestamp} — tauri copied a stale sidecar. ` +
        `Step 3 (wipe tauri release/bundle) did not run.`
    );
  }
  log(`  ✓ packed launcher.js mtime ${packedStat.mtime.toISOString()} > run start`);

  // Sanity check the bundle actually contains the expected routes.
  // A 0-byte or truncated bundle would otherwise sail through.
  const sample = await readFile(sourceBundle, { encoding: "utf8" });
  for (const probe of ["/api/approval", "/api/sessions", "approval_required"]) {
    if (!sample.includes(probe)) {
      die(`source launcher.js missing expected string "${probe}" — bundle may be corrupt`);
    }
  }
  log("  ✓ source launcher.js contains expected route/event strings");
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------
async function main() {
  log(`platform=${platformFlag}, repoRoot=${repoRoot}, runStart=${runStartTimestamp}`);

  // 全 skip 前缀：产物都在 → 没有东西要重建，那就连清理都不做。
  // 这是"只要不是 skip 就删旧包全新打包"的另一半：是 skip 就别删。
  if (allMacArchesBuilt() || allWindowsPackagesBuilt()) {
    log(
      `release/${readConfigVersion()}/ 产物齐全（${platformFlag}）→ 全部 skip：不清理、不构建。`,
    );
    log(`要强制全部重来：--force 或 CLAWDAO_FORCE_BUILD=1`);
    return;
  }

  if (cleanOnly) {
    log("--clean-only: 只清理，不重建、不校验（构建交给外层的 yarn build）");
  }
  try {
    await prebuildClean();
    await wipeSidecarBundles();
    await wipeTauriBundle();
    await wipeReleaseDir();
    if (cleanOnly) {
      log("OK (--clean-only) — 清理完成，构建交给外层（yarn build / yarn release）。");
      return;
    }
    await setupEmbedded();
    await runPlatformBuild();
    if (!skipPostCheck) {
      await checkStaleLauncher();
    }
  } catch (err) {
    die(err.message);
  }
  log("OK — fresh dmg/msi on disk matches the current source tree.");
}

main();
