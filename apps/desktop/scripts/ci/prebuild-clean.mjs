#!/usr/bin/env node
/**
 * Smart prebuild cleaner.
 *
 * Invoked at the top of `build-desktop.mjs` so `yarn build` always packages
 * the latest source. The flow is:
 *
 *   1. Scan for a marker file (`.prebuild-cleanup` in the repo root) carrying
 *      the timestamp of the last successful cleanup.
 *   2. If the marker is still within `PREBUILD_CLEAN_TTL` (default 5 minutes),
 *      skip the deletion and return — the previous cleanup in this build
 *      cycle is still valid.
 *   3. Otherwise, delete the previous TS/Vite build outputs and write a fresh
 *      marker. Rust/Tauri `target/` is intentionally NOT touched because
 *      `cargo` does its own incremental rebuild and full clean would burn
 *      minutes for negligible freshness benefit.
 *
 * Skipping the deletion on back-to-back `yarn build` invocations keeps
 * `build:ci` snappy when the user (or CI) re-runs after a small fix without
 * changing the build graph. The TTL is intentionally short so an explicit
 * rebuild after a coffee break still gets a real clean.
 *
 * Paths cleaned:
 *   - packages/shared-types/dist
 *   - packages/shared-utils/dist
 *   - apps/desktop/dist
 *   - apps/desktop/node_modules/.vite
 *   - packages/clawdao/bin/launcher.js
 *
 * The sidecar bundle (`bin/launcher.js`) is the Bun
 * build output of `src/server/launcher.ts`. They were previously left
 * alone on the assumption that `setup-embedded-services.cjs`'s
 * mtime guard (rebuild if any src/ file is newer than the bundle)
 * was enough. That assumption broke when the worktree checkout
 * carried over an old `bin/launcher.js` whose mtime was equal to
 * (or newer than) every src/ file because no src/ file had
 * actually changed since the prior build — typical for a
 * backport branch that doesn't touch the sidecar. The stale
 * bundle then shipped into the new dmg alongside fresh frontend
 * code, causing 25+ endpoint 404s on first launch. Wiping the
 * bundle on every `yarn build` lets `setup-embedded-services`
 * always start from "bundle missing", which forces an unconditional
 * rebuild and closes the freshness hole.
 *
 * Env:
 *   PREBUILD_CLEAN_TTL=<seconds>   Override the 5-minute skip window.
 *   PREBUILD_CLEAN_FORCE=1         Bypass the skip check (always clean).
 *
 * Exit code: always 0 — a clean failure must not abort the build, since
 * the actual compilers below will surface any real problem.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEmbeddedStaging } from "../lib/clean-embedded-staging.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/ci/prebuild-clean.mjs → apps/desktop/scripts/ci → repo root is
// 4 levels up: ci → scripts → desktop → apps → repo root
const repoRoot = path.resolve(__dirname, "../../../..");
const markerPath = path.join(repoRoot, ".prebuild-cleanup");

const DEFAULT_TTL_SECONDS = 5 * 60;
const ttlSeconds = (() => {
  const raw = process.env.PREBUILD_CLEAN_TTL;
  if (!raw) return DEFAULT_TTL_SECONDS;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_TTL_SECONDS;
})();
const force = process.env.PREBUILD_CLEAN_FORCE === "1";

const cleanTargets = [
  path.join(repoRoot, "packages", "shared-types", "dist"),
  path.join(repoRoot, "packages", "shared-utils", "dist"),
  path.join(repoRoot, "apps", "desktop", "dist"),
  path.join(repoRoot, "apps", "desktop", "node_modules", ".vite"),
  // Sidecar source bundles — see the long comment above for why these
  // moved from "mtime-guarded inside setup-embedded-services" to
  // "always wiped here". The bundles are cheap to rebuild (~5-10s on
  // a warm cache) and the freshness guarantee is worth the time.
  path.join(
    repoRoot,
    "apps",
    "desktop",
    "src-tauri",
    "resources",
    "embedded",
    "agent-server",
    "bin",
    "launcher.js"
  ),
];

function isMarkerFresh(rawTimestamp) {
  if (!rawTimestamp) return false;
  const cleanedAt = Date.parse(rawTimestamp);
  if (!Number.isFinite(cleanedAt)) return false;
  const ageSeconds = (Date.now() - cleanedAt) / 1000;
  return ageSeconds >= 0 && ageSeconds < ttlSeconds;
}

async function readMarkerTimestamp() {
  if (!existsSync(markerPath)) return null;
  try {
    const raw = (await readFile(markerPath, "utf8")).trim();
    if (!raw) return null;
    // Marker format: "<isoTimestamp>\n<targetRelPath1>\n<targetRelPath2>..."
    // We only need the first line for the freshness check.
    return raw.split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}

async function writeMarker() {
  const now = new Date().toISOString();
  const rels = cleanTargets
    .map((p) => path.relative(repoRoot, p))
    .join("\n");
  await mkdir(path.dirname(markerPath), { recursive: true });
  await writeFile(markerPath, `${now}\n${rels}\n`, "utf8");
}

function rel(p) {
  return path.relative(repoRoot, p) || p;
}

async function main() {
  // Windows-only: clear any leftover bun.exe staging from a previous
  // build. Run unconditionally (not gated by the TTL below) — the
  // staging is small (~30 MB) and re-created by build.rs, so always
  // cleaning costs negligible time and guarantees the next release
  // build stages a fresh copy rather than reusing a stale one.
  // No-op on macOS / Linux.
  const staging = await cleanEmbeddedStaging();
  if (staging.removed.length) {
    console.log(
      `[prebuild-clean] cleared embedded staging: ${staging.removed.join(", ")}`
    );
  }
  if (staging.skipped.length) {
    console.log(
      `[prebuild-clean] embedded staging skipped: ${staging.skipped.join(", ")}`
    );
  }

  if (!force) {
    const ts = await readMarkerTimestamp();
    if (isMarkerFresh(ts)) {
      console.log(
        `[prebuild-clean] marker at ${rel(markerPath)} is fresh (≤${ttlSeconds}s); skipping cleanup.`
      );
      return;
    }
  }

  const cleaned = [];
  const skipped = [];
  for (const target of cleanTargets) {
    if (!existsSync(target)) {
      skipped.push(`${rel(target)} (absent)`);
      continue;
    }
    try {
      // `force: true` so a read-only leftover (e.g. stale .vite cache) does
      // not block the rebuild. We are explicitly clobbering build outputs.
      await rm(target, { recursive: true, force: true });
      cleaned.push(rel(target));
    } catch (error) {
      // Surface but never throw — the real build below will fail loudly if
      // a missing dist actually matters.
      console.warn(
        `[prebuild-clean] failed to remove ${rel(target)}: ${error.message}`
      );
      skipped.push(`${rel(target)} (error)`);
    }
  }

  try {
    await writeMarker();
  } catch (error) {
    console.warn(`[prebuild-clean] failed to write marker: ${error.message}`);
  }

  if (cleaned.length) {
    console.log(
      `[prebuild-clean] removed: ${cleaned.join(", ")}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}`
    );
  } else {
    console.log(
      `[prebuild-clean] nothing to remove (${skipped.join(", ")})`
    );
  }
}

main().catch((error) => {
  console.warn(`[prebuild-clean] unexpected error: ${error.message}`);
  process.exit(0);
});
