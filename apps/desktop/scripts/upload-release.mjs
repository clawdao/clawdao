#!/usr/bin/env node
/**
 * Upload Tauri release artifacts to S3-compatible storage.
 *
 * Bundle output lives at the monorepo root after the .cargo/config.toml
 * redirect (see apps/desktop/src-tauri/.cargo/config.toml). Specifically:
 *
 *   <repo>/target/release/bundle/                    # default-arch build
 *   <repo>/target/<triple>/release/bundle/            # explicit --target
 *
 * The exact path is centralized in lib/tauri-paths.mjs; override at the
 * CLI with --tauri-bundle-dir if you build to a different location.
 *
 * Usage:
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4 --dry-run
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4 --skip-existing
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4 --from-s3
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4 --channel beta
 *   node scripts/upload-release.mjs --platform mac --version 1.2.4 --tauri-bundle-dir <abs-or-repo-relative>
 *
 * --from-s3: skip the local bundle scan and operate on objects already in
 *            S3. Use this in a clean CI stage that needs to regenerate
 *            manifests from uploaded bundles (see generate-manifest.mjs --from-s3).
 *
 * Output S3 layout (matches AIScreen — no channel segment):
 *   s3://<bucket>/<prefix>/<version>/<file>                # installers
 *   s3://<bucket>/<prefix>/latest-<target>.json            # updater manifest (root)
 *   s3://<bucket>/<prefix>/SHA256SUMS-<platform>.txt       # integrity file
 *
 * Dependencies (install before using):
 *   yarn add -D @aws-sdk/client-s3
 */

// loadEnvVar is intentionally not imported here; this script delegates
// env loading to "./ci/load-build-env.mjs" (see below), which handles
// the four-way key guard's password env resolution.
import { buildKey, createS3Clients, judgeMirrorUploadOutcome, manifestRootKey, mirrorNotConfiguredNote } from "./lib/s3-client.mjs";
import { TAURI_BUNDLE_DIR_TRIPLE, REPO_ROOT } from "./lib/tauri-paths.mjs";
import { createReadStream } from "node:fs";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load .env.local / .env.production.local so the four-way key guard
// can read UPDATER_KEY_PASSWORD when the local apps/desktop/src-tauri/updater_key
// is scrypt-encrypted (the default for any key generated with
// `minisign -G` without `-W`). Without this import, the upload-time
// guard would fail with "encrypted but no password was provided"
// even though the build-time guard (which runs the same script under
// build-desktop.mjs / build-mac.mjs — both import load-build-env.mjs)
// succeeded. The mismatch is silent at build time and turns into a
// hard block at upload time, which is exactly what we want — but only
// if the upload path sees the same env the build path did.
import "./ci/load-build-env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "..");

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    platform: null,
    version: null,
    channel: "latest",
    dryRun: false,
    skipExisting: false,
    fromS3: false,
    skipKeyGuard: false,
    tauriBundleDir: null,
    // ponytail: default 3 = auto-prune oldest on primary mirror. Set 0 to disable.
    keepVersions: 3,
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--platform" && args[i + 1]) {
      result.platform = args[i + 1];
      i++;
    } else if (args[i] === "--version" && args[i + 1]) {
      result.version = args[i + 1];
      i++;
    } else if (args[i] === "--channel" && args[i + 1]) {
      result.channel = args[i + 1];
      i++;
    } else if (args[i] === "--dry-run") {
      result.dryRun = true;
    } else if (args[i] === "--skip-existing") {
      result.skipExisting = true;
    } else if (args[i] === "--from-s3") {
      result.fromS3 = true;
    } else if (args[i] === "--skip-key-guard") {
      result.skipKeyGuard = true;
    } else if (args[i] === "--tauri-bundle-dir" && args[i + 1]) {
      result.tauriBundleDir = args[i + 1];
      i++;
    } else if (args[i] === "--keep-versions" && args[i + 1]) {
      const n = parseInt(args[i + 1], 10);
      if (!Number.isInteger(n) || n < 0) {
        console.error(
          `[upload-release] Invalid --keep-versions value: ${args[i + 1]} (expected non-negative integer)`
        );
        process.exit(1);
      }
      result.keepVersions = n;
      i++;
    }
  }
  return result;
}

async function getS3Clients() {
  return await createS3Clients();
}

/**
 * Mirror-aware file uploader. Pushes one local file to every configured
 * mirror via Promise.allSettled.
 *
 * Failure policy (2026-11-13 重写 · 主力 + 备份拓扑):
 *   - **所有**镜像都没成功 ⇒ hard error, exit 1（没有任何镜像拿到产物）。
 *   - 至少一个镜像成功、其余失败 ⇒ warn and continue。主力是免费自建站
 *     （每月有 1~2 天不可访问），备份是付费但可靠的实时托底；这种拓扑下
 *     「主力失败就整体中止」是错的 —— 偏偏在主力挂掉的日子发版会整个
 *     发布中止，备份镜像根本不会被尝试 ⇒ 备份白设。
 *   - All mirrors in dry-run → no-op, logs the planned upload.
 *
 * ⭐ 判定逻辑抽到 `lib/s3-client.mjs` 的 `judgeMirrorUploadOutcome` 纯函数，
 *   与 `generate-manifest.mjs` **共用同一份** ⇒ 两边不会漂移。
 *
 * The caller passes a per-mirror `key` builder so each mirror can route
 * the same logical file to its own bucket/prefix (typically all mirrors
 * share prefix+version, but the function is generic).
 */
async function uploadToMirrors({
  mirrors,
  filePath,
  keyForMirror, // (config) => string
  dryRun,
  skipExisting,
}) {
  const file = path.basename(filePath);
  const results = await Promise.allSettled(
    mirrors.map(async (m) => {
      const label = m.config.label || m.config.bucket;
      const key = keyForMirror(m.config);
      // ⭐ 2026-11-13 —— 「**这个镜像没配凭据**」与「**全局 --dry-run**」
      //   是两件事，**不能共用同一个 dryRun 分支**：
      //   · `m.dryRun` 在 `createS3Clients()` 里**只**表示「该镜像没解析到
      //     凭据」（它与全局 `--dry-run` 无关）⇒ 之前两者都走 `[dry-run:...]`
      //     且返回 `ok: true` ⇒ 未配置的镜像被**当成上传成功**计数
      //     ⇒ 「主力失败 + 七牛云没配 AK/SK」会被判成「有一个成功了」
      //     ⇒ **什么都没发布却报告成功**（静默失败）。
      //   · 现在：未配置镜像一律**明确跳过 + 不算成功**；
      //     全局 --dry-run 只影响「措辞」，不影响「算不算成功」。
      if (m.dryRun) {
        const note = `该镜像未配置凭据（${mirrorNotConfiguredNote(m.config)}）`;
        if (dryRun) {
          console.log(
            `  [dry-run:${label}] ${file} → s3://${m.config.bucket}/${key}` +
              ` —— ${note}（真实发布会跳过它）`
          );
        } else {
          console.warn(
            `  [skip:not-configured:${label}] ${file} → s3://${m.config.bucket}/${key}` +
              ` —— ${note}，本次不发布到它。`
          );
        }
        return {
          label,
          ok: false,
          notConfigured: true,
          reason: m.config.reason || "未配置凭据",
        };
      }
      if (skipExisting) {
        const exists = await fileExists(m.client, m.config.bucket, key);
        if (exists) {
          console.log(`  [skip:${label}] ${file} already exists`);
          return { label, ok: true, skipped: true };
        }
      }
      const dest = `s3://${m.config.bucket}/${key}`;
      console.log(`  [upload:${label}] ${file} → ${dest}`);
      await uploadFile(m.client, m.config.bucket, key, filePath, dryRun);
      return { label, ok: true };
    })
  );
  // 失败策略（2026-11-13 改，判定逻辑抽到 lib/s3-client.mjs 的
  // judgeMirrorUploadOutcome 纯函数，与 generate-manifest.mjs 共用一份）：
  //   旧策略 =「主镜像(index 0)失败 ⇒ 直接中止」⇒ 在**备份语义**下是错的：
  //     日常主力是免费自建站（每月有 1~2 天挂）⇒ 偏偏在那几天发版就会
  //     **整个发布中止**，备份镜像**根本不会被尝试** ⇒ 备份白设。
  //   新策略 =「所有镜像都没成功才中止」；主力失败但备份成功 ⇒
  //     大声告警并继续（发布算成功，客户端照样能升级）。
  const verdict = judgeMirrorUploadOutcome(results, mirrors);
  if (verdict.notConfigured.length > 0 && !dryRun) {
    console.warn(
      `  [warn] ${verdict.notConfigured.length} 个镜像**未配置凭据** ⇒ 本次没有发布到它们：` +
        verdict.notConfigured.map((n) => n.label).join(", ")
    );
  }
  if (verdict.failures.length > 0) {
    for (const f of verdict.failures) {
      console.error(
        `[upload-release] mirror (${f.label}) upload failed: ${f.message}`
      );
    }
    if (!verdict.shouldAbort) {
      // 至少有一个镜像成功了 ⇒ 发布成立，但必须喊出来（别默默少了一个站）。
      console.warn(
        `  [warn] ${verdict.succeeded} mirror(s) 仍可用 ⇒ 继续发布。` +
        ` 但注意：${verdict.missing.join(", ")} 上**没有**本次产物，` +
        `客户端会落到还有产物的那个镜像。`
      );
    } else {
      console.error(
        "  Aborting — no mirror received the artifacts; the release cannot proceed."
      );
      process.exit(1);
    }
  } else if (verdict.shouldAbort && !dryRun) {
    // 没有任何失败，但也没有任何成功（典型：所有镜像都没配凭据，
    // 而发布者忘了加 --dry-run）⇒ 「什么都没发布」绝不能报告成成功。
    console.error(
      "  Aborting — no mirror is configured with credentials;" +
        " nothing was uploaded. Use --dry-run to rehearse."
    );
    process.exit(1);
  }
  return verdict.written;
}

/**
 * Pre-publish guard: re-run the four-way updater-key check right before
 * uploading to S3. The 2026-08-16 (Key B) and 2026-08-23 (Key C)
 * incidents shipped because the build-time check is bypassable: a dev
 * can run `tauri build` + `node scripts/upload-release.mjs` manually
 * with a local `updater_key` that has drifted from the committed file,
 * and nothing in this script's previous flow caught it. Re-running the
 * guard here, with CLAWDAO_REQUIRE_UPDATER_KEY=1 so the env-var side is
 * also enforced, turns "silently ship a broken release" into a loud
 * failure with a clear fix path.
 *
 * Skipped with `--skip-key-guard` for emergency cases (e.g. manual
 * recovery upload after a CI incident). NEVER use this in normal flow.
 */
function runKeyGuard({ skip = false } = {}) {
  if (skip) {
    console.warn(
      "[upload-release] --skip-key-guard: proceeding without four-way key check (NOT recommended).",
    );
    return;
  }
  const guardScript = path.join(
    workspaceRoot,
    "scripts",
    "lib",
    "verify-updater-key.mjs",
  );
  if (!fs.existsSync(guardScript)) {
    console.error(
      `[upload-release] FAIL: key guard script not found at ${guardScript}.`,
    );
    console.error(
      "  Refusing to upload. Reinstall apps/desktop, or pass --skip-key-guard for emergency recovery only.",
    );
    process.exit(1);
  }
  console.log("[upload-release] Pre-publish guard: re-running four-way key check...");
  const result = spawnSync(process.execPath, [guardScript], {
    stdio: "inherit",
    env: { ...process.env, CLAWDAO_REQUIRE_UPDATER_KEY: "1" },
  });
  if (result.error) {
    console.error(
      `[upload-release] FAIL: key guard could not be executed: ${result.error.message}`,
    );
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error("");
    console.error(
      "[upload-release] ╔══════════════════════════════════════════════════════════╗",
    );
    console.error(
      "[upload-release] ║  FOUR-WAY UPDATER-KEY CHECK FAILED — upload blocked.    ║",
    );
    console.error(
      "[upload-release] ╚══════════════════════════════════════════════════════════╝",
    );
    console.error(
      "  S3 manifests must be signed with a keypair that matches",
    );
    console.error(
      "  tauri.conf.json / updater_key.pub / local updater_key. Uploading",
    );
    console.error(
      "  with a drift would silently brick auto-update for every user on",
    );
    console.error(
      "  the new version. Fix the divergence (see guard output above)",
    );
    console.error(
      "  before re-running.",
    );
    console.error(
      "  → For emergency recovery uploads ONLY: --skip-key-guard",
    );
    process.exit(result.status ?? 1);
  }
  console.log("[upload-release] ✅ Four-way key check passed.");
}

/**
 * Resolve the Tauri bundle output directories for a given platform.
 *
 * `yarn build` runs scripts/ci/consolidate-bundles.mjs at the end, which
 * gathers per-arch bundle output into a single `release/<version>/`
 * directory (mirrors the AIScreen electron-builder layout). That is the
 * preferred location to upload from.
 *
 * Tauri 2 + .cargo/config.toml puts the bundle output at the monorepo
 * root in one of these layouts (depending on how the build was invoked):
 *
 *   <repo>/release/<version>/                     ← preferred (consolidated)
 *   <repo>/target/<triple>/release/bundle/        ← per-arch legacy fallback
 *
 * Note: <repo>/target/release/bundle/ (default-arch, no --target) used
 * to be a fallback in this list. It was removed because the only time
 * that path has contents on a clean checkout is when consolidate-bundles
 * failed (e.g. Windows `yarn build` before v1.0.27's fix to detect the
 * default arch) or when stale installers from a prior build were never
 * cleaned. Falling back to it silently led to the 1.0.26 → 1.0.27
 * cross-contamination: a leftover 1.0.27 MSI was uploaded to
 * s3://ddn-hub/clawdao/1.0.26/ because consolidate had failed, release/
 * 1.0.26/ was empty, and the upload script quietly grabbed everything
 * in target/release/bundle/ under the wrong version prefix. The new
 * behavior is: if release/<version>/ is empty after build, that's a
 * build error — fail loud so the user reruns consolidate, instead of
 * sweeping up stale files from the wrong version.
 *
 * For `yarn build` (which builds three Mac archs via build-mac.mjs),
 * artifacts land in three per-arch dirs (aarch64, x86_64, universal).
 * The upload script scans every existing per-arch dir for the platform
 * so callers don't have to know which triple the build used.
 *
 * Priority:
 *   1. `--tauri-bundle-dir` (absolute or repo-relative) — single dir,
 *      returns as-is. Used for `--from-target` style ad-hoc uploads.
 *   2. <repo>/release/<version>/                     — consolidated layout
 *      (output of scripts/ci/consolidate-bundles.mjs). This is the
 *      canonical post-`yarn build` location.
 *   3. <repo>/release/                               — root manifests
 *      (`latest-<target>.json` written by generate-manifest.mjs at the
 *      release/ root, mirroring the S3 layout 1:1).
 *   4. <repo>/target/<triple>/release/bundle/        — per-arch fallback
 *      for callers that skipped the consolidate step (e.g. single-arch
 *      `yarn build:win:x64` without a following `yarn build`).
 *
 * Tauri 2.0 platform subdirectories under `bundle/`:
 *   darwin  → bundle/dmg/ (.dmg) + bundle/macos/ (.app, .app.tar.gz)
 *   linux   → bundle/deb/, bundle/rpm/, bundle/appimage/ etc.
 *   win32   → bundle/msi/ (.msi), bundle/nsis/ (.exe)
 *
 * In the consolidated `release/<version>/` layout, installers and updater
 * manifests sit flat at the top level (no subdir scan needed); per-arch
 * subdirs like `mac-arm64/ClawDao.app/` are not uploaded (they're for
 * debugging — install via the .dmg instead).
 */
const PER_ARCH_TRIPLES = {
  mac: [
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "universal-apple-darwin",
  ],
  win: ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"],
  linux: ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"],
};

function getConsolidatedReleaseDir(version) {
  if (!version) return null;
  return path.join(REPO_ROOT, "release", version);
}

function getTauriBundlesDirs(overrideDir, platform, version) {
  if (overrideDir) {
    return [path.isAbsolute(overrideDir) ? overrideDir : path.join(REPO_ROOT, overrideDir)];
  }
  const dirs = [];
  // The `release/` root contains flat root manifests
  // (`latest-<target>.json`) that generate-manifest.mjs writes there.
  // It's the FIRST candidate so a `tree release/` mirrors the S3 layout
  // 1:1 (root manifests at top, per-version under <version>/).
  const releaseRoot = path.join(REPO_ROOT, "release");
  if (fs.existsSync(releaseRoot)) {
    dirs.push(releaseRoot);
  }
  // Prefer the consolidated release/<version>/ layout for installers
  // (and per-version manifests, kept for rollback via deprecate-release).
  const consolidated = getConsolidatedReleaseDir(version);
  if (consolidated && fs.existsSync(consolidated)) {
    dirs.push(consolidated);
  }
  // Per-arch fallback: <repo>/target/<triple>/release/bundle/. Used
  // when a single-arch build (e.g. `yarn build:win:x64` without
  // consolidate) is uploaded directly. The default-arch
  // <repo>/target/release/bundle/ is intentionally NOT in this list —
  // see the docstring above for why.
  for (const triple of PER_ARCH_TRIPLES[platform] || []) {
    dirs.push(TAURI_BUNDLE_DIR_TRIPLE(triple));
  }
  return dirs;
}

function getPlatformSubdirs(platform) {
  switch (platform) {
    case "mac":
      return ["dmg", "macos"];
    case "win":
      return ["msi", "nsis"];
    case "linux":
      return ["deb", "rpm", "appimage", "AppImage"];
    default:
      console.error(`[upload-release] Unknown platform: ${platform}. Use mac, win, or linux.`);
      process.exit(1);
  }
}

/**
 * Detect the consolidated `release/<x>/` and `release/` (root) layouts.
 * Both have installers + manifests at the top level, no `installer/<ext>/`
 * subdir to recurse into.
 *
 * Distinguishes from the per-arch `target/<triple>/release/bundle/` dir
 * (parent is "release" but last segment is "bundle") by requiring the
 * last segment to look like a version when the parent is "release".
 */
function isConsolidatedDir(dir) {
  const parts = dir.split(path.sep).filter(Boolean);
  const last = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  if (last === "release") return true;
  if (parent === "release" && last !== "bundle" && /^[\d.]/.test(last)) {
    return true;
  }
  return false;
}

/**
 * Per-platform installer file extensions, used for flat scanning the
 * consolidated `release/<version>/` layout where installers sit at the
 * top level (no installer/<ext>/ subdirs).
 */
const FLAT_INSTALLER_EXTS = {
  mac: [".dmg", ".app.tar.gz"],
  win: [".msi", ".exe"],
  linux: [".deb", ".rpm", ".AppImage", ".appimage"],
};

/**
 * Extract the version embedded in a Tauri installer filename.
 *
 * Tauri's `bundle.fileName` template (default `"{productName}_{version}_{arch}")
 * produces names like:
 *   - `ClawDao_1.0.26_x64_en-US.msi`   (Windows MSI)
 *   - `ClawDao_1.0.26_x64-setup.exe`   (Windows NSIS)
 *   - `clawdao_1.0.26_x64.dmg`         (macOS)
 *   - `clawdao_1.0.26_amd64.deb`       (Linux)
 *   - `clawdao_1.0.26_amd64.AppImage`  (Linux)
 *   - `clawdao_1.0.26_aarch64.app.tar.gz` (macOS updater tarball, with
 *     arch suffix added by consolidate-bundles.mjs)
 *   - `ClawDao_1.0.26_x64_en-US.msi.sig` (minisign sig)
 *
 * The version segment is the 2nd underscore-delimited field. Returns
 * the version string (e.g. "1.0.26") or `null` if no version segment
 * is found (e.g. `SHA256SUMS-*.txt`, `latest-*.json` manifests).
 */
function parseInstallerVersion(filename) {
  const m = filename.match(/^[^_]+_(\d+\.\d+\.\d+(?:-[\w.]+)?)_/);
  return m ? m[1] : null;
}

/**
 * Strict version guard: every installer file MUST have a version
 * segment that exactly matches --version. We refuse to upload anything
 * else, because the alternative is silent cross-contamination of S3
 * prefixes (the 1.0.26 → 1.0.27 incident: a leftover 1.0.27 MSI got
 * uploaded to s3://.../1.0.26/ because the upload script didn't check).
 *
 * Throws on mismatch; caller must handle and abort the upload. .sig
 * files inherit the version from their .msi/.exe/.dmg sibling — we
 * check the stem version here, so e.g. `ClawDao_1.0.26_x64_en-US.msi.sig`
 * matches if 1.0.26 was expected.
 */
function assertInstallerVersion(filePath, expectedVersion) {
  const file = path.basename(filePath);
  // .sig files: strip the .sig suffix, parse the version from the stem.
  const stem = file.endsWith(".sig") ? file.slice(0, -".sig".length) : file;
  const v = parseInstallerVersion(stem);
  if (v === null) {
    // No version segment — likely a non-installer file that slipped
    // into the scan. Let it through; manifests and sums files also
    // lack a version segment, and they have their own upload logic.
    return;
  }
  if (v !== expectedVersion) {
    throw new Error(
      `Refusing to upload ${file}: filename version "${v}" does not match --version ${expectedVersion}. ` +
      `Stale build artifact? Clean with:\n` +
      `    rm -rf target/release/bundle target/<triple>/release/bundle\n` +
      `  then rerun \`yarn build\` to regenerate a clean tree.`
    );
  }
}

function collectFiles(baseDir, subdirs, platform) {
  if (isConsolidatedDir(baseDir)) {
    // Flat layout: installers live directly under release/<version>/.
    // No installer/<ext>/ subdir to recurse into.
    const exts = FLAT_INSTALLER_EXTS[platform] || [];
    const results = [];
    for (const entry of fs.readdirSync(baseDir)) {
      const fullPath = path.join(baseDir, entry);
      if (!fs.statSync(fullPath).isFile()) continue;
      if (exts.some((ext) => entry.endsWith(ext))) {
        results.push(fullPath);
      }
    }
    return results.sort();
  }

  // Per-arch layout: installers live under bundle/<ext>/ subdirs.
  const results = [];
  for (const subdir of subdirs) {
    const dir = path.join(baseDir, subdir);
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      const fullPath = path.join(dir, entry);
      if (fs.statSync(fullPath).isFile()) {
        results.push(fullPath);
      }
    }
  }
  return results.sort();
}

/**
 * Also collect update manifest files generated by tauri-plugin-updater
 * (e.g. latest-darwin-aarch64.json, latest-windows-x86_64.json).
 *
 * Tauri 2 places the updater manifest JSON next to the bundle artifacts,
 * i.e. in the same `target/release/bundle/` (or `target/<triple>/release/bundle/`)
 * directory. The legacy `src-tauri/latest-<target>.json` location is also
 * checked for backward compatibility with older build outputs.
 */
function collectUpdateManifests(platform, bundleDir) {
  const platformMap = {
    // ponytail: drop 'darwin-universal'. Tauri 2's runtime URL template
    // only resolves {{arch}} to aarch64/x86_64 — there is no
    // 'darwin-universal' route. The universal tarball is routed to both
    // aarch64 + x86_64 manifests by generate-manifest.mjs's
    // expandUniversalMac(). Keeping a 'darwin-universal' manifest here
    // would only upload a dead artifact that's never queried.
    mac: ["darwin-aarch64", "darwin-x86_64"],
    win: ["windows-x86_64", "windows-aarch64"],
    linux: ["linux-x86_64", "linux-aarch64"],
  };
  const targets = platformMap[platform];
  if (!targets) return [];

  const results = [];
  const seen = new Set();

  // Primary: scan the resolved bundle dir (Tauri 2 default location)
  if (bundleDir && fs.existsSync(bundleDir)) {
    for (const entry of fs.readdirSync(bundleDir)) {
      if (!entry.endsWith(".json")) continue;
      if (!entry.startsWith("latest-")) continue;
      for (const target of targets) {
        if (entry === `latest-${target}.json` && !seen.has(entry)) {
          results.push(path.join(bundleDir, entry));
          seen.add(entry);
          break;
        }
      }
    }
  }

  // Fallback: legacy src-tauri/latest-<target>.json
  const legacyDir = path.join(workspaceRoot, "src-tauri");
  for (const target of targets) {
    const manifestName = `latest-${target}.json`;
    if (seen.has(manifestName)) continue;
    const manifestPath = path.join(legacyDir, manifestName);
    if (fs.existsSync(manifestPath)) {
      results.push(manifestPath);
      seen.add(manifestName);
    }
  }

  return results;
}

/**
 * Collect SHA256SUMS-<platform>.txt files produced by the CI bundle
 * stage (.gitlab-ci.yml runs `find ... | xargs sha256sum`). These are
 * uploaded to the S3 root next to the latest-*.json manifests so
 * third-party audit tools can verify the bundle contents.
 *
 * Search paths (in order):
 *   1. apps/desktop/release/SHA256SUMS-<platform>.txt
 *   2. apps/desktop/SHA256SUMS-<platform>.txt
 *   3. release/SHA256SUMS-<platform>.txt (project-root relative)
 */
function collectSumsFiles(platform) {
  const fileName = `SHA256SUMS-${platform}.txt`;
  const candidates = [
    // Tauri puts bundles in <repo>/target/<triple>/release/bundle after the
    // .cargo/config.toml redirect. CI's `find ... | xargs sha256sum` writes
    // SHA256SUMS-<platform>.txt next to the bundle output, which is also
    // reachable as <repo>/release/ from the repo root.
    path.join(REPO_ROOT, "release", fileName),
    path.join(REPO_ROOT, fileName),
    path.join(workspaceRoot, "release", fileName),
    path.join(workspaceRoot, fileName),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return [p];
  }
  return [];
}

async function fileExists(s3, bucket, key) {
  const { HeadObjectCommand } = await import("@aws-sdk/client-s3");
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    if (error.name === "NotFound" || error.$metadata?.httpStatusCode === 404) {
      return false;
    }
    throw error;
  }
}

const RETRYABLE_ERROR_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "Throttling",
  "RequestTimeout",
  "ServiceUnavailable",
]);

async function withRetry(fn, label, { attempts = 4, baseDelayMs = 500 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastErr = error;
      const code = error.code || error.name;
      const isRetryable = RETRYABLE_ERROR_CODES.has(code);
      if (!isRetryable || i === attempts - 1) break;
      const delay = baseDelayMs * Math.pow(2, i);
      console.warn(
        `  [retry] ${label} failed (${code}); attempt ${i + 1}/${attempts}, retrying in ${delay}ms`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

async function uploadFile(s3, bucket, key, filePath, dryRun) {
  if (dryRun) {
    console.log(`  [dry-run] Would upload ${path.basename(filePath)} → s3://${bucket}/${key}`);
    return;
  }
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  await withRetry(async () => {
    const stream = createReadStream(filePath);
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: stream,
      ContentType: getContentType(filePath),
    }));
  }, `PUT ${key}`);
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".json":
      return "application/json";
    case ".dmg":
      return "application/x-apple-diskimage";
    case ".zip":
      return "application/zip";
    case ".tar":
    case ".gz":
      return "application/gzip";
    case ".exe":
      return "application/x-msdownload";
    case ".msi":
      return "application/x-msi";
    case ".deb":
      return "application/vnd.debian.binary-package";
    case ".rpm":
      return "application/x-rpm";
    case ".appimage":
      return "application/x-executable";
    default:
      return "application/octet-stream";
  }
}

/**
 * Semver-aware descending comparator. 1.0.10 > 1.0.9, 1.0.0 > 1.0.0-beta.
 * Pre-release tags within the same version sort alphabetically (ba < rc).
 */
function semverCompareDesc(a, b) {
  const parse = (v) => {
    const dash = v.indexOf("-");
    const main = dash === -1 ? v : v.slice(0, dash);
    const pre = dash === -1 ? null : v.slice(dash + 1);
    return { parts: main.split(".").map((n) => parseInt(n, 10) || 0), pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const na = pa.parts[i] || 0;
    const nb = pb.parts[i] || 0;
    if (na !== nb) return nb - na;
  }
  // Releases sort AFTER pre-releases at the same x.y.z (1.0.0 > 1.0.0-beta).
  if (pa.pre === null && pb.pre !== null) return -1;
  if (pa.pre !== null && pb.pre === null) return 1;
  if (pa.pre && pb.pre) return pb.pre.localeCompare(pa.pre);
  return 0;
}

/**
 * Pre-upload retention: keep the N newest semver version directories on
 * the primary mirror, delete older ones (with every object inside).
 *
 * Triggered by `--keep-versions N` (default 3; set 0 to disable).
 *
 * Scope:
 *   - Primary mirror only. Fallback mirrors are left untouched — they
 *     may carry independent retention policies and silently wiping
 *     them would surprise the user.
 *   - Only `<prefix>/<dir>/` subdirectories matching /^\d+\.\d+\.\d+/
 *     are considered. Non-version dirs (`archive/`, `latest/`, etc.)
 *     are ignored.
 *   - The version being uploaded in this run is ALWAYS preserved,
 *     even if it would otherwise fall outside the keep window.
 *   - Root manifests (`latest-*.json`) and SHA256SUMS files at
 *     `<prefix>/` are NOT touched (they live above version dirs).
 *
 * Trade-off: deleting a version dir makes deprecate-release.mjs
 * rollback impossible for that version — the per-version manifest
 * (`<prefix>/<version>/latest-<target>.json`) goes with it. Users who
 * care about rollback should bump `--keep-versions` or use
 * deprecate-release instead of relying on prune.
 *
 * Failure mode: best-effort. Errors log a warning and let the upload
 * proceed; if the upload then hits "minimum free drive threshold",
 * the user sees both signals and can investigate. The ponytail
 * alternative — auto-cleanup on storage-full error — would need
 * storage-backend-specific error code matching + retry orchestration
 * + race protection; the preventive cleanup above is simpler and
 * covers the same need without those.
 */
async function pruneOldVersions({ s3, config, keep, currentVersion, dryRun }) {
  if (keep <= 0) return { pruned: 0, kept: [] };
  if (!s3 || config.dryRun) return { pruned: 0, kept: [] };
  if (!config.prefix) {
    console.warn(
      "[prune] Mirror prefix is empty — refusing to prune root bucket. Set --keep-versions 0 to skip."
    );
    return { pruned: 0, kept: [] };
  }

  const { ListObjectsV2Command, DeleteObjectsCommand } = await import("@aws-sdk/client-s3");
  const basePrefix = config.prefix.endsWith("/") ? config.prefix : `${config.prefix}/`;
  const label = config.label || config.bucket;

  // Top-level "directories" under <prefix>/ via Delimiter='/'.
  const versionDirs = new Set();
  let listToken;
  do {
    const resp = await s3.send(new ListObjectsV2Command({
      Bucket: config.bucket,
      Prefix: basePrefix,
      Delimiter: "/",
    }));
    for (const cp of resp.CommonPrefixes || []) {
      const dirName = cp.Prefix.slice(basePrefix.length).replace(/\/$/, "");
      if (/^\d+\.\d+\.\d+/.test(dirName)) {
        versionDirs.add(dirName);
      }
    }
    listToken = resp.NextContinuationToken;
  } while (listToken);

  // Safety: never delete the version being uploaded this run.
  if (currentVersion) versionDirs.delete(currentVersion);

  if (versionDirs.size <= keep) {
    console.log(
      `[prune] ${label}: ${versionDirs.size} version(s) present, keep=${keep} → nothing to delete`
    );
    return { pruned: 0, kept: [...versionDirs].sort(semverCompareDesc) };
  }

  const sorted = [...versionDirs].sort(semverCompareDesc);
  const toKeep = sorted.slice(0, keep);
  const toDelete = sorted.slice(keep);

  console.log(
    `[prune] ${label}: ${versionDirs.size} version(s) present, keep=${keep}, will delete ${toDelete.length}:`
  );
  for (const v of toDelete) {
    console.log(`  - ${v}`);
  }

  if (dryRun) {
    console.log("[prune] (dry-run, no deletion performed)");
    return { pruned: 0, kept: toKeep };
  }

  let totalObjects = 0;
  for (const v of toDelete) {
    const versionPrefix = `${basePrefix}${v}/`;
    const objects = [];
    let vToken;
    do {
      const list = await s3.send(new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: versionPrefix,
      }));
      for (const obj of list.Contents || []) {
        objects.push({ Key: obj.Key });
      }
      vToken = list.NextContinuationToken;
    } while (vToken);

    if (objects.length === 0) continue;

    // S3 DeleteObjects caps at 1000 keys per request.
    for (let i = 0; i < objects.length; i += 1000) {
      const batch = objects.slice(i, i + 1000);
      await s3.send(new DeleteObjectsCommand({
        Bucket: config.bucket,
        Delete: { Objects: batch, Quiet: true },
      }));
    }
    totalObjects += objects.length;
    console.log(`  ✓ deleted ${v}/ (${objects.length} object(s))`);
  }

  console.log(
    `[prune] Done. Deleted ${totalObjects} object(s) across ${toDelete.length} version(s).`
  );
  return { pruned: totalObjects, kept: toKeep };
}

async function main() {
  const args = parseArgs();
  if (!args.platform || !args.version) {
    console.error(
      "Usage: node scripts/upload-release.mjs --platform <mac|win|linux> --version <x.y.z> [--channel latest] [--dry-run] [--skip-existing] [--from-s3] [--skip-key-guard] [--keep-versions N]"
    );
    process.exit(1);
  }

  // Pre-publish four-way key guard. Refuses to upload if any of
  // {tauri.conf.json pubkey, committed updater_key.pub, local
  // updater_key, UPDATER_KEY_B64 env} disagree. See runKeyGuard docs
  // for the 2026-08-16 / 2026-08-23 incident rationale.
  runKeyGuard({ skip: args.skipKeyGuard });

  const tauriBundlesDirs = getTauriBundlesDirs(args.tauriBundleDir, args.platform, args.version);
  if (!args.fromS3) {
    const existing = tauriBundlesDirs.filter((d) => fs.existsSync(d));
    if (existing.length === 0) {
      console.error(
        `[upload-release] No Tauri bundle directories found. Looked at:`
      );
      for (const d of tauriBundlesDirs) {
        console.error(`  - ${d}`);
      }
      console.error("  Have you run 'yarn build' yet? Or pass --from-s3 to skip the local scan.");
      process.exit(1);
    }
  }

  const subdirs = args.fromS3 ? [] : getPlatformSubdirs(args.platform);
  // Scan all existing bundle dirs and dedupe by absolute path. The list
  // mixes the consolidated `release/<version>/` (flat installers) with
  // the per-arch `target/<triple>/release/bundle/` (subdir-scanned)
  // fallbacks; each dir knows its own layout via isConsolidatedDir().
  const seenFiles = new Set();
  const files = [];
  const seenManifests = new Set();
  const manifests = [];
  for (const dir of tauriBundlesDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of collectFiles(dir, subdirs, args.platform)) {
      if (!seenFiles.has(f)) {
        seenFiles.add(f);
        files.push(f);
      }
    }
    for (const m of collectUpdateManifests(args.platform, dir)) {
      if (!seenManifests.has(m)) {
        seenManifests.add(m);
        manifests.push(m);
      }
    }
  }
  const sumsFiles = collectSumsFiles(args.platform);

  if (files.length === 0 && sumsFiles.length === 0) {
    if (args.fromS3) {
      console.warn(
        "[upload-release] --from-s3: no local SHA256SUMS found; nothing to re-upload."
      );
    } else {
      const looked = tauriBundlesDirs.filter((d) => fs.existsSync(d));
      console.warn(
        `[upload-release] No ${args.platform} files found in any bundle dir (looked in: ${subdirs.join(", ")})`
      );
      for (const d of looked) {
        console.warn(`  - ${d}`);
      }
    }
    process.exit(0);
  }

  console.log(`[upload-release] Found ${files.length} ${args.platform} artifact(s) for v${args.version}`);
  if (tauriBundlesDirs.some((d) => fs.existsSync(d))) {
    const active = tauriBundlesDirs.filter((d) => fs.existsSync(d));
    console.log(`[upload-release] Scanned ${active.length} bundle dir(s):`);
    for (const d of active) console.log(`  - ${d}`);
  }
  if (args.fromS3) {
    console.log("[upload-release] --from-s3 mode: skipping local bundle re-upload");
  }

  if (manifests.length > 0) {
    console.log(`[upload-release] Found ${manifests.length} update manifest(s)`);
  }
  if (sumsFiles.length > 0) {
    console.log(`[upload-release] Found ${sumsFiles.length} SHA256SUMS file(s)`);
  } else {
    console.log(
      `[upload-release] (no SHA256SUMS-${args.platform}.txt found; integrity file not uploaded)`
    );
  }
  if (args.dryRun) {
    console.log("[upload-release] Dry run mode — no files will be uploaded.");
  }

  const s3Clients = await getS3Clients();
  const primaryMirror = s3Clients[0];
  const channel = args.channel;

  console.log(`[upload-release] Channel: ${channel}`);
  console.log(
    `[upload-release] Mirrors: ${s3Clients
      .map((m) => m.config.label || m.config.bucket)
      .join(", ")}`
  );
  if (args.keepVersions > 0) {
    console.log(
      `[upload-release] Retention: keeping ${args.keepVersions} newest version(s) on primary mirror (--keep-versions 0 to disable)`
    );
  }

  // Pre-upload retention on primary mirror. Independent of --from-s3 /
  // --skip-existing — it's a maintenance step, not a file upload.
  // Best-effort: pruneOldVersions logs and continues on failure.
  if (args.keepVersions > 0 && primaryMirror) {
    await pruneOldVersions({
      s3: primaryMirror.client,
      config: primaryMirror.config,
      keep: args.keepVersions,
      currentVersion: args.version,
      dryRun: args.dryRun,
    });
  }

  let uploaded = 0;
  let skipped = 0;

  // Upload bundle artifacts → s3://<bucket>/<prefix>/<version>/<file>
  // (matches AIScreen layout — no channel segment in the path).
  // Each file is pushed to every configured mirror; the abort/warn
  // decision is made by judgeMirrorUploadOutcome (see uploadToMirrors).
  for (const filePath of files) {
    // Strict version guard: every installer must match --version.
    // Throws on mismatch; the outer catch in main() turns it into a
    // non-zero exit so the script never partially uploads a wrong
    // version. See the 1.0.26 → 1.0.27 cross-contamination incident.
    assertInstallerVersion(filePath, args.version);
    uploaded += await uploadToMirrors({
      mirrors: s3Clients,
      filePath,
      keyForMirror: (config) => buildKey(config.prefix, args.version, path.basename(filePath)),
      dryRun: args.dryRun,
      skipExisting: args.skipExisting,
    });
  }

  // Upload update manifests → s3://<bucket>/<prefix>/latest-<target>.json
  // (root manifest sits at the top of the prefix, mirroring the
  // `latest-*.yml` layout AIScreen uses for electron-updater.)
  for (const filePath of manifests) {
    const file = path.basename(filePath);
    // Per-version manifests (under release/<version>/) live at
    // `<prefix>/<version>/latest-<target>.json` on S3 — needed for
    // deprecate-release.mjs rollback. Root manifests (under release/)
    // live at `<prefix>/latest-<target>.json`. The script derives the
    // correct key from where the file lives on disk so the two land in
    // their respective S3 locations.
    const inVersionSubdir =
      path.dirname(filePath) === path.join(REPO_ROOT, "release", args.version);
    const result = await uploadToMirrors({
      mirrors: s3Clients,
      filePath,
      keyForMirror: (config) =>
        inVersionSubdir
          ? `${config.prefix}/${args.version}/${file}`
          : `${manifestRootKey(config.prefix, channel)}/${file}`,
      dryRun: args.dryRun,
      skipExisting: args.skipExisting,
    });
    if (result > 0) {
      uploaded += result;
    } else {
      skipped++;
    }
  }

  // Upload SHA256SUMS-<platform>.txt → s3://<bucket>/<prefix>/SHA256SUMS-<platform>.txt
  // (sits next to the root manifest, for third-party integrity audits)
  for (const filePath of sumsFiles) {
    const file = path.basename(filePath);
    const result = await uploadToMirrors({
      mirrors: s3Clients,
      filePath,
      keyForMirror: (config) => `${manifestRootKey(config.prefix, channel)}/${file}`,
      dryRun: args.dryRun,
      skipExisting: args.skipExisting,
    });
    if (result > 0) {
      uploaded += result;
    } else {
      skipped++;
    }
  }

  const configuredMirrors = s3Clients.filter((m) => !m.dryRun);
  const unconfiguredMirrors = s3Clients.filter((m) => m.dryRun);
  console.log(
    `[upload-release] Done. ${uploaded} uploaded (across ${configuredMirrors.length} configured mirror(s): ` +
      `${configuredMirrors.map((m) => m.config.label || m.config.bucket).join(", ") || "—"}), ` +
      `${skipped} skipped.` +
      (unconfiguredMirrors.length > 0 && !args.dryRun
        ? ` ⚠️ ${unconfiguredMirrors.length} 个镜像未配置凭据 ⇒ **没有发布到它们**：` +
          unconfiguredMirrors
            .map((m) => m.config.label || m.config.bucket)
            .join(", ")
        : "")
  );
}

main().catch((error) => {
  console.error("[upload-release] Error:", error.message);
  process.exit(1);
});
