#!/usr/bin/env node
/**
 * Smoke tests for the release-script family (`upload-release.mjs`,
 * `deprecate-release.mjs`).
 *
 * ## Why this exists
 *
 * The 2026-09-08 v1.0.29-rc1 dry-run hit a `createS3Clients is not defined`
 * ReferenceError on the Linux build, 30+ min after the libasound2-dev fix
 * had unblocked the actual `tauri build`. The bug: commit 1989471b
 * ("feat(ci+docs): wire GH Pages mirror into release pipeline + ADR-038")
 * renamed `createS3Client()` → `createS3Clients()` everywhere EXCEPT in
 * the import line of `upload-release.mjs` — copy-paste rename miss. CI only
 * exercised the function AFTER the build succeeded, so unit tests on
 * the export-level s3-client.mjs (covered by `s3-client.mirrors.test.mjs`)
 * could not have caught this; only the script-level "the top-level
 * `main()` runs and reaches the S3 call site" smoke test can.
 *
 * ## What it checks
 *
 * For each of `upload-release.mjs` and `deprecate-release.mjs`, the test
 * invokes the script with a *minimal valid* arg set that gets the script
 * past all early-exit guards (args parsing, key guard, bundle-dir scan,
 * "no files found" exit, etc.) and reaches the first
 * `createS3Clients()` / `getS3Clients()` call site. At that point, if the
 * import chain has a missing/renamed symbol, the script throws
 * `ReferenceError: ... is not defined` and exits non-zero. We assert that
 * NO `ReferenceError: ... is not defined` appears in stdout/stderr.
 *
 * After the call site, the script may legitimately fail for other
 * reasons (no S3 creds in the test env, fake SHA256SUMS is not
 * well-formed, etc.). Those are expected and the test tolerates them —
 * the test only asserts that the failure mode is NOT a ReferenceError.
 *
 * ## Arg sets
 *
 * - `upload-release.mjs`: a tmp fixture dir containing a fake
 *   `SHA256SUMS-linux.txt` is pointed at via `--tauri-bundle-dir`.
 *   The script then sees a sums file, gets past the
 *   `files.length === 0 && sumsFiles.length === 0` early exit, and
 *   reaches line 758's `await getS3Clients()`. Without
 *   `--skip-key-guard`, the key guard would run first and we'd need
 *   a valid 4-way key setup; we skip it for the smoke test.
 *
 * - `deprecate-release.mjs`: `--version 0.0.0-a --to 0.0.0-b`
 *   (satisfies the mandatory arg check at line 239; reaches
 *   `await createS3Clients()` at line 251).
 *
 * ## What it does NOT check
 *
 *   - Real S3 upload semantics (covered by `generate-manifest.mirror.test.mjs`
 *     which exercises the s3-client.mjs layer the same way these scripts do).
 *   - Per-platform bundle layout (covered by `generate-manifest.platform-patterns.test.mjs`).
 *   - Network reachability. CI has its own integration test path via the
 *     actual `release.yml` workflow.
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/release-scripts.smoke.test.mjs
 *
 * Cost: ~500ms per script (subprocess spawn + node startup + s3 client init).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptsDir = pathResolve(__dirname, "..");

/**
 * Run a release script with args that get it past all early-exit guards
 * to the first `createS3Clients()` / `getS3Clients()` call site, and
 * assert that no `ReferenceError: ... is not defined` appears.
 *
 * The script may legitimately fail AFTER reaching the call site (no
 * S3 creds in the test env, fake SHA256SUMS is not well-formed, etc.).
 * Those failures are expected; we only care that the failure is NOT a
 * `ReferenceError` from a missing/renamed import.
 *
 * @param {string} scriptName  e.g. "upload-release.mjs"
 * @param {string[]} args      args to pass to the script
 * @param {object}   [opts]
 * @param {string}   [opts.cwd]  working dir for the subprocess
 */
function runScriptExpectingPostImportError(scriptName, args, opts = {}) {
  const scriptPath = pathResolve(scriptsDir, scriptName);
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: opts.cwd || scriptsDir,
    env: { ...process.env },
    encoding: "utf8",
    timeout: 30_000,
  });

  const stdout = result.stdout || "";
  const stderr = result.stderr || "";
  const combined = stdout + "\n" + stderr;

  // The CI bug we're guarding against: a top-level ReferenceError like
  // `createS3Clients is not defined`. If the script's import chain has a
  // missing/renamed symbol, that's the exact text you'll see in stderr
  // (Node prints it as `ReferenceError: createS3Clients is not defined`).
  assert.doesNotMatch(
    combined,
    /ReferenceError.*is not defined|is not defined/i,
    `${scriptName} hit a ReferenceError — an import is missing or renamed. ` +
      `args: ${args.join(" ")}\n` +
      `exit=${result.status}\n` +
      `stderr:\n${stderr}\nstdout:\n${stdout}`,
  );

  // The script MUST have actually executed past the args check. If the
  // args weren't valid for this script, we'd see a "Usage:" message
  // and exit before reaching the S3 call site — which means our
  // smoke test isn't actually exercising the import chain. Fail loudly
  // so we know to fix the test, not the production code.
  assert.doesNotMatch(
    combined,
    /^Usage:/im,
    `${scriptName} exited on its own usage-error path — the smoke test's ` +
      `args (${args.join(" ")}) didn't get it past the args check, so the ` +
      `test is NOT exercising the import chain. Update the test's args. ` +
      `exit=${result.status} stderr:\n${stderr}`,
  );

  // The script MUST NOT have exited via the "no files found" early
  // exit. That exit is at line 717 of upload-release.mjs and it
  // happens BEFORE getS3Clients(). We detect it by the distinctive
  // log line.
  assert.doesNotMatch(
    combined,
    /No .* files? found|sums found; nothing to re-upload/i,
    `${scriptName} exited via the "no files found" early-exit path — ` +
      `the smoke test's fixture didn't get the script past line 717, ` +
      `so the test is NOT exercising the import chain. Update the test's ` +
      `fixture. exit=${result.status} stderr:\n${stderr}`,
  );
}

describe("release-scripts.mjs — import chain smoke (catches renamed imports)", () => {
  it("upload-release.mjs reaches its createS3Clients() call site without ReferenceError", () => {
    // Build a tmp fixture dir mimicking the layout upload-release
    // expects for Linux bundles: a `deb/` subdir with a fake .deb
    // file. The script's `collectFiles` walks `getPlatformSubdirs`
    // (deb/rpm/appimage/AppImage for linux), so without a file in
    // one of those subdirs, it exits at line 731 ("no files found")
    // BEFORE reaching getS3Clients() at line 758. A fake .deb at the
    // top level (no subdir) won't be picked up.
    const fixtureDir = mkdtempSync(pathJoin(tmpdir(), "upload-release-smoke-"));
    try {
      const debDir = pathJoin(fixtureDir, "deb");
      mkdirSync(debDir, { recursive: true });
      writeFileSync(pathJoin(debDir, "clawdao_0.0.0-smoke_amd64.deb"), "fake-deb");

      // --skip-key-guard skips the 4-way key check (which would
      // require a real .env.production.local + local updater_key).
      // --tauri-bundle-dir points the script at our fixture so it
      // finds the fake .deb.
      runScriptExpectingPostImportError("upload-release.mjs", [
        "--platform", "linux",
        "--version", "0.0.0-smoke",
        "--skip-key-guard",
        "--tauri-bundle-dir", fixtureDir,
      ]);
    } finally {
      try { rmSync(fixtureDir, { recursive: true, force: true }); } catch {}
    }
  });

  it("deprecate-release.mjs reaches its createS3Clients() call site without ReferenceError", () => {
    // Mandatory args are --version + --to (must differ). Reaches
    // line 251's `await createS3Clients()`.
    runScriptExpectingPostImportError("deprecate-release.mjs", [
      "--version", "0.0.0-a",
      "--to", "0.0.0-b",
    ]);
  });
});
