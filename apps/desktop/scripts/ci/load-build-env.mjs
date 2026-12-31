#!/usr/bin/env node
/**
 * Build-time .env loader. Replicates the Next.js dotenv loading order so
 * `yarn build`, `yarn build:mac:*`, and the notarize-macos.sh child
 * process can read the same `APPLE_*` / `MACOS_*` / `KEYCHAIN_*` values
 * a Vite/Next.js developer would expect from `.env.local` or
 * `.env.production.local` without having to `source` anything by hand.
 *
 * Loading order (lowest to highest priority, all relative to the repo
 * root — not the app or workspace dir):
 *   1. .env                          — base, gitignored
 *   2. .env.local                    — local overrides, gitignored
 *   3. .env.${NODE_ENV}             — mode-specific, committed
 *   4. .env.${NODE_ENV}.local       — mode-specific local, gitignored (HIGHEST)
 *
 * `process.env` always wins: we snapshot it before any loads and
 * re-assert those keys after the .env files run, so CI-provided
 * secrets and manual shell exports are never clobbered.
 *
 * Files that don't exist are silently skipped. The script is
 * idempotent — re-running it is a no-op for keys that already have
 * the same value, and the snapshot-restore step keeps `process.env`
 * in the same state after multiple invocations.
 *
 * Opt out with `SKIP_BUILD_ENV=1` (useful for CI matrix jobs that
 * want to prove the build works without any local env file).
 *
 * Side effect: mutates `process.env` in the current Node process
 * only. Spawned child processes inherit whatever `process.env`
 * looks like at the moment they start.
 *
 * Usage:
 *   node scripts/ci/load-build-env.mjs
 *   SKIP_BUILD_ENV=1 node scripts/ci/load-build-env.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// dotenv is OPTIONAL: this script also runs in CI preflight jobs that
// checkout the repo without installing node_modules. In CI every value
// arrives via env vars (GitHub secrets), and .env files are a local-dev
// convenience — so a missing dotenv just skips the .env-file pass.
let dotenvConfig = null;
try {
  dotenvConfig = (await import("dotenv")).config;
} catch {
  console.warn(
    "[load-build-env] dotenv not installed — skipping .env file loading (env vars still honored)"
  );
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Repo root is four levels up from apps/desktop/scripts/ci/.
const repoRoot = path.resolve(__dirname, "../../../..");

if (process.env.SKIP_BUILD_ENV === "1") {
  console.log("[load-build-env] SKIP_BUILD_ENV=1 — skipping .env load");
  process.exit(0);
}

const mode = process.env.NODE_ENV || "production";
// Next.js skips `.local` files under `NODE_ENV=test` so test runs
// stay deterministic. We mirror that.
const isTest = mode === "test";

const candidates = [
  ".env",
  isTest ? null : ".env.local",
  `.env.${mode}`,
  isTest ? null : `.env.${mode}.local`,
].filter(Boolean);

// Snapshot process.env keys (and their current values) so we can
// re-assert them after the .env loads. Without this, an .env file
// could clobber a CI-provided secret (e.g. APPLE_ID set by GitLab
// CI variables) even though the file is gitignored — the file
// might exist on the build machine for unrelated reasons.
const originalEnv = { ...process.env };

let loadedCount = 0;
for (const name of candidates) {
  const full = path.join(repoRoot, name);
  if (!fs.existsSync(full)) continue;
  if (!dotenvConfig) continue; // dotenv unavailable — see import note above
  // `override: true` lets higher-priority files replace lower-priority
  // values from earlier .env files. Shell vars are protected by the
  // snapshot restore below, not by `override: false` (which would
  // also block the legitimate .env.production.local > .env.local
  // override case).
  const result = dotenvConfig({ path: full, override: true, debug: false });
  if (result.error) {
    console.warn(`[load-build-env] ${name}: ${result.error.message}`);
    continue;
  }
  const keyCount = result.parsed ? Object.keys(result.parsed).length : 0;
  console.log(
    `[load-build-env] loaded ${name} (${keyCount} key${keyCount === 1 ? "" : "s"})`
  );
  loadedCount++;
}

// Restore shell-provided env. This runs after all .env loads, so
// it's the last write to process.env for any key it covers. CI
// secrets and manual `export FOO=bar` always beat the .env files.
for (const [key, value] of Object.entries(originalEnv)) {
  process.env[key] = value;
}

if (loadedCount === 0) {
  console.log(
    `[load-build-env] no .env files found under ${repoRoot} (this is fine — using process.env only)`
  );
}
