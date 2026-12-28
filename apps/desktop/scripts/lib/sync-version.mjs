#!/usr/bin/env node
/**
 * Sync version from root `package.json` into every place the project version
 * is hardcoded.
 *
 * The root `package.json` is the single source of truth — bumping its
 * `version` field and running `yarn build` propagates the new version to:
 *
 *   - apps/desktop/package.json                  (workspace member)
 *   - apps/desktop/src-tauri/tauri.conf.json     (Tauri product version)
 *   - apps/desktop/src-tauri/Cargo.toml           (crate version)
 *   - packages/web/package.json                  (前端主体，private)
 *   - packages/clawdao/package.json              (可发布 npm 包 + sidecar + CLI)
 *
 * ⭐ 2026-12-05 补上后两个（此前只同步前三个）：
 *   它们的版本号一直靠**人工对齐**（`524defbd`「版本号对齐 1.0.37」、
 *   `2274e25f`「版本归属切到 v1.0.36」）⇒ 1.0.38 那次 bump 漏了它们，
 *   而 `packages/clawdao/src/package-info.ts::getPackageVersion()` 读的正是
 *   本包 `package.json` ⇒ `clawdao version` / sidecar `get_app_version`
 *   会对外报**上一个版本**。现在由本脚本统一散播，`--check` 能当场抓到漂移。
 *
 * ⚠️ **rc 后缀约定**（依据 `packages/clawdao/src/package-info.ts` 头注）：
 *   灰度期间**只有** root / desktop / tauri.conf / Cargo 带 `-rcN`；
 *   两个 `packages/*` 保持**纯 x.y.z** ⇒ 这里对它们剥掉 rc 后缀。
 *
 * The script is idempotent: re-running it with no version change is a no-op
 * (only re-writes files when the value actually differs). The
 * `{{CLAWDAO_UPDATE_*}}` placeholders in `tauri.conf.json` are themselves
 * the source of truth for `inject-update-endpoint.mjs`, which substitutes
 * them with env-derived values at build time (preserving all other fields
 * in the config).
 * handle endpoint injection. sync-version runs LAST so its version wins
 * over whatever `inject-update-endpoint` restored from `.original`.
 *
 * Usage:
 *   # Build-time (from beforeBuildCommand in tauri.conf.json)
 *   node apps/desktop/scripts/lib/sync-version.mjs
 *
 *   # Manual (e.g. after editing root package.json but before committing)
 *   node apps/desktop/scripts/lib/sync-version.mjs --check   # exit 1 if drift
 *   yarn workspace @clawdao/desktop run sync-version
 *
 * Exit codes:
 *   0 — success (or --check found no drift)
 *   1 — drift detected (with --check) or version resolution failed
 *   2 — file write failed
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// apps/desktop/scripts/lib/sync-version.mjs →
//   apps/desktop/scripts/lib
//   apps/desktop/scripts
//   apps/desktop           (1)
//   apps                   (2)
//   <repo root>            (3)
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

const ROOT_PKG = path.join(REPO_ROOT, "package.json");
const DESKTOP_PKG = path.join(REPO_ROOT, "apps", "desktop", "package.json");
const TAURI_CONF = path.join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "tauri.conf.json",
);
const TAURI_CONF_BACKUP = TAURI_CONF + ".original";
const CARGO_TOML = path.join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "Cargo.toml",
);
const WEB_PKG = path.join(REPO_ROOT, "packages", "web", "package.json");
const CLAWDAO_PKG = path.join(REPO_ROOT, "packages", "clawdao", "package.json");

function parseArgs() {
  const args = process.argv.slice(2);
  const result = { check: false, quiet: false };
  for (const a of args) {
    if (a === "--check") result.check = true;
    else if (a === "--quiet" || a === "-q") result.quiet = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node sync-version.mjs [--check] [--quiet]\n" +
          "  --check   Exit 1 if drift detected (for CI / pre-commit)\n" +
          "  --quiet   Suppress per-file 'updated' lines",
      );
      process.exit(0);
    }
  }
  return result;
}

function readVersion() {
  const root = JSON.parse(fs.readFileSync(ROOT_PKG, "utf8"));
  if (!root.version) {
    console.error("[sync-version] No `version` field in root package.json.");
    process.exit(1);
  }
  return root.version;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  // Preserve trailing newline + 2-space indent (matches the rest of the
  // repo's package.json / tauri.conf.json formatting).
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n");
}

/**
 * 同步任意一个 `package.json` 的 `version` 字段。
 * 幂等：值相同就**完全不写**（不产生 diff）。
 */
function syncPackageJson(filePath, version, { check, quiet }) {
  const pkg = readJson(filePath);
  const oldVersion = pkg.version;
  if (oldVersion === version) return false;
  if (!check) {
    pkg.version = version;
    writeJson(filePath, pkg);
  }
  printSyncLine(path.relative(REPO_ROOT, filePath), oldVersion, version, quiet);
  return true;
}

/**
 * 剥掉 `-rcN` 后缀 —— 两个 `packages/*` 保持**纯 x.y.z**
 * （约定见文件头注 + `packages/clawdao/src/package-info.ts`）。
 */
function stripRcSuffix(version) {
  return version.replace(/-rc\d+$/i, "");
}

/**
 * Print a per-file sync line in `oldVersion → newVersion` format.
 * Unchanged files (oldVersion === newVersion) are skipped entirely —
 * the output only highlights files that actually needed bumping, which
 * is what the user reads to verify the right files were updated.
 */
function printSyncLine(relativePath, oldVersion, newVersion, quiet) {
  if (quiet) return;
  if (oldVersion === newVersion) return;
  console.log(`[sync-version]   ${relativePath}: ${oldVersion} → ${newVersion}`);
}

function syncTauriConf(version, { check, quiet }) {
  // Compare the CURRENT tauri.conf.json's version against the target —
  // not the .original backup. The backup keeps the placeholder form for
  // `{{CLAWDAO_UPDATE_*}}` (consumed by inject-update-endpoint.mjs), but
  // its version field MUST stay in sync with the current file —
  // otherwise the next `inject-update-endpoint.mjs` run (from
  // beforeBuildCommand) restores tauri.conf.json from this backup
  // and silently reverts the synced version back to the stale value.
  //
  // Drift detection compares the CURRENT tauri.conf.json, not the
  // backup (which would always lag behind).
  //
  // The backup is created on first run (if missing) so subsequent
  // inject-update-endpoint.mjs calls have a placeholder source to
  // restore from.
  if (!fs.existsSync(TAURI_CONF_BACKUP)) {
    const snapshot = fs.readFileSync(TAURI_CONF, "utf8");
    if (!check) fs.writeFileSync(TAURI_CONF_BACKUP, snapshot);
  }
  const conf = readJson(TAURI_CONF);
  const oldVersion = conf.version;
  if (oldVersion === version) return false;
  if (!check) {
    conf.version = version;
    writeJson(TAURI_CONF, conf);
    // Keep the backup in lockstep so inject-update-endpoint.mjs
    // (which restores tauri.conf.json from the backup on every build)
    // doesn't revert the version we just wrote.
    const backup = readJson(TAURI_CONF_BACKUP);
    if (backup.version !== version) {
      const backupOldVersion = backup.version;
      backup.version = version;
      writeJson(TAURI_CONF_BACKUP, backup);
      printSyncLine(
        path.relative(REPO_ROOT, TAURI_CONF_BACKUP),
        backupOldVersion,
        version,
        quiet,
      );
    }
  }
  printSyncLine(
    path.relative(REPO_ROOT, TAURI_CONF),
    oldVersion,
    version,
    quiet,
  );
  return true;
}

function syncCargoToml(version, { check, quiet }) {
  // Match the `version = "..."` line inside [package], NOT dependency
  // version specs (`uuid = { version = "1.23.1" }`).
  const cargoRaw = fs.readFileSync(CARGO_TOML, "utf8");
  const re = /(\[package\][\s\S]*?)version\s*=\s*"([^"]*)"/;
  const match = cargoRaw.match(re);
  if (!match) {
    console.error(
      `[sync-version] Could not find [package] version in ${path.relative(REPO_ROOT, CARGO_TOML)}`,
    );
    process.exit(1);
  }
  // capture group 2 is the version value itself (not "clawdao" from the
  // earlier `name = "clawdao"` line that precedes it in the section).
  const currentVersion = match[2];
  if (currentVersion === version) return false;
  if (!check) {
    const updated = cargoRaw.replace(
      re,
      (_m, prefix, _cur) => `${prefix}version = "${version}"`,
    );
    fs.writeFileSync(CARGO_TOML, updated);
  }
  printSyncLine(
    `${path.relative(REPO_ROOT, CARGO_TOML)} (in [package])`,
    currentVersion,
    version,
    quiet,
  );
  return true;
}

async function main() {
  const args = parseArgs();
  const version = readVersion();
  if (!args.quiet) {
    console.log(`[sync-version] Source: ${path.relative(REPO_ROOT, ROOT_PKG)} = "${version}"`);
  }

  const drifted = [
    syncPackageJson(DESKTOP_PKG, version, args),
    syncTauriConf(version, args),
    syncCargoToml(version, args),
    syncPackageJson(WEB_PKG, stripRcSuffix(version), args),
    syncPackageJson(CLAWDAO_PKG, stripRcSuffix(version), args),
  ].some(Boolean);

  if (args.check) {
    if (drifted) {
      console.error(
        `[sync-version] Drift detected. Re-run without --check to apply.`,
      );
      process.exit(1);
    }
    if (!args.quiet) console.log(`[sync-version] ✓ No drift.`);
  } else if (drifted && !args.quiet) {
    console.log(`[sync-version] ✓ Synced to ${version}.`);
  } else if (!args.quiet) {
    console.log(`[sync-version] ✓ Already in sync (${version}).`);
  }
}

main().catch((err) => {
  console.error(`[sync-version] Error: ${err.message}`);
  if (err.stack) console.error(err.stack);
  process.exit(2);
});