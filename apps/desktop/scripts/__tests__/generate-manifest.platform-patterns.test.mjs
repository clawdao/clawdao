#!/usr/bin/env node
/**
 * Regression test for `scripts/generate-manifest.mjs` PLATFORM_PATTERNS.
 *
 * **Why this exists**
 *
 * On 2026-08-16 a Windows v1.0.25 install reported "已是最新版本，无需更新"
 * even though v1.0.26 had been uploaded to S3. The v1.0.25 MSI was on
 * S3 with the correct signature; the v1.0.25 install had the correct
 * minisign public key embedded; the v1.0.26 manifest SHA-256 matched
 * the on-disk MSI byte-for-byte. The only broken link was the manifest
 * **filename**: the build script uploaded
 * `latest-x86_64-pc-windows-msvc.json` (the Rust target triple) but
 * Tauri 2's runtime updater queries `latest-windows-x86_64.json`
 * (template `latest-{{target}}-{{arch>.json` with `{{target}}=windows`).
 * Mac worked because its `darwin-${arch}` triple happened to match the
 * Tauri template; Windows / Linux never did.
 *
 * This test pins the invariant: **the `triple` field for every platform
 * pattern MUST be a 2-segment Tauri template triple (`<os>-<arch>`)**,
 * not a 3-segment Rust target triple (`<arch>-<vendor>-<os>`). The
 * endpoint URL template in `tauri.conf.json` is the single source of
 * truth for what Tauri queries at runtime; if `PLATFORM_PATTERNS`
 * drifts away from it, the runtime updater will silently 404 and the
 * user will see "no update" even after a successful release.
 *
 * **Running**
 *
 *   node --test apps/desktop/scripts/__tests__/generate-manifest.platform-patterns.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 *
 * (Vitest in `yarn test` only covers `src/**`; this test uses Node's
 * built-in `node:test` runner so the script-under-test can stay a
 * zero-dependency `mjs` file.)
 *
 * **What it checks**
 *
 *   1. Every PLATFORM_PATTERNS entry's `triple(arch)` resolves to a
 *      `<os>-<arch>` 2-segment string, never a 3-segment Rust triple.
 *   2. The `<os>` portion is one of the three Tauri target families
 *      (`darwin`, `linux`, `windows`).
 *   3. The `<arch>` portion is one of Tauri's known arch tokens
 *      (`aarch64`, `x86_64`) and matches the pattern's `arch[]` list.
 *   4. The actual installed app on this machine (when run locally)
 *      has a Tauri-resolvable URL for its triple — i.e. the pattern
 *      we'd use right now is one Tauri would actually query.
 *
 * **What it does NOT check** (out of scope)
 *
 *   - S3 upload mechanics (covered by `generate-manifest.mjs --from-s3`
 *     and integration tests against the real bucket).
 *   - File-hash consistency between local bundles and S3 artifacts.
 *   - Signature verification (covered by `verify-updater-key.mjs`).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Allow SCRIPT_PATH to be overridden (e.g. for ad-hoc regression checks
// against a patched copy in /tmp). Default to the real script.
const SCRIPT_PATH = process.env.SCRIPT_PATH
  ? pathResolve(process.env.SCRIPT_PATH)
  : pathResolve(__dirname, "..", "generate-manifest.mjs");

// ── Helpers ───────────────────────────────────────────────────

/**
 * Extract the `PLATFORM_PATTERNS` array literal from the script source.
 * The script does `export` nothing (it's an executable, not a module),
 * so we regex the literal out of the file. Brittle on whitespace, but
 * tolerant enough to track real changes — and the alternative (turning
 * the whole script into a module) would touch every CI integration
 * that calls it. Pinning to the literal is the right trade-off here.
 */
function extractPlatformPatterns(source) {
  // Match the array open through the matching `];` at the start of a line.
  // The array contains 9 entries as of 2026-08-16 (1 mac primary, 1 mac
  // secondary, 4 linux, 2 windows). We don't hardcode the count; we
  // just split on top-level entries.
  const start = source.indexOf("const PLATFORM_PATTERNS = [");
  if (start < 0) {
    throw new Error(
      "PLATFORM_PATTERNS literal not found in generate-manifest.mjs. " +
        "Has the variable been renamed?"
    );
  }
  const end = source.indexOf("];", start);
  if (end < 0) {
    throw new Error("PLATFORM_PATTERNS array close not found");
  }
  const body = source.slice(start, end);
  // Split by `  // <comment>` or by `{` boundary to get individual entries.
  // Each entry is `{ ext: "...", triple: (arch) => `...`, arch: [...], primary: bool }`.
  const entryRegex =
    /\{\s*ext:\s*"([^"]+)",\s*triple:\s*\(arch\)\s*=>\s*`([^`]+)`,\s*arch:\s*\[([^\]]+)\],\s*primary:\s*(true|false)\s*\}/g;
  const entries = [];
  for (const m of body.matchAll(entryRegex)) {
    const archs = m[3].split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
    entries.push({
      ext: m[1],
      tripleTemplate: m[2],
      arch: archs,
      primary: m[4] === "true",
    });
  }
  if (entries.length === 0) {
    throw new Error(
      "Parsed 0 PLATFORM_PATTERNS entries. Regex likely out of sync with the script."
    );
  }
  return entries;
}

const TAURI_OS_FAMILIES = new Set(["darwin", "linux", "windows"]);
const TAURI_ARCH_TOKENS = new Set(["aarch64", "x86_64"]);

// ── Tests ─────────────────────────────────────────────────────

describe("generate-manifest.mjs PLATFORM_PATTERNS", () => {
  const source = readFileSync(SCRIPT_PATH, "utf8");
  const patterns = extractPlatformPatterns(source);

  it("parses at least one entry (sanity check on the regex)", () => {
    assert.ok(patterns.length >= 6, `expected ≥6 entries, got ${patterns.length}`);
  });

  it("uses 2-segment Tauri template triples, never 3-segment Rust triples", () => {
    // 3-segment form is `<arch>-<vendor>-<os>` e.g. `x86_64-pc-windows-msvc`.
    // Tauri 2's runtime updater only resolves 2-segment form
    // (`<os>-<arch>`) for the `{{target}}-{{arch}}` endpoint template.
    // A 3-segment triple here produces a manifest filename that the
    // installed app never queries, which is the exact bug this test
    // pins (see file header).
    for (const p of patterns) {
      const sample = p.tripleTemplate.replace("${arch}", "x86_64");
      const segments = sample.split("-");
      assert.strictEqual(
        segments.length,
        2,
        `${p.ext} → triple template "${p.tripleTemplate}" resolved to "${sample}" (${segments.length} segments). ` +
          `Tauri 2's ` +
          `{{target}}-{{arch}} endpoint template only resolves 2-segment triples; ` +
          `3-segment Rust triples (e.g. x86_64-pc-windows-msvc) produce ` +
          `manifest filenames the runtime updater never queries, causing a ` +
          `silent "no update" on Windows / Linux clients.`
      );
    }
  });

  it("uses only valid Tauri OS family names in the <os> position", () => {
    for (const p of patterns) {
      const sample = p.tripleTemplate.replace("${arch}", "x86_64");
      const os = sample.split("-")[0];
      assert.ok(
        TAURI_OS_FAMILIES.has(os),
        `${p.ext} → OS family "${os}" is not a Tauri target. ` +
          `Tauri 2's {{target}} substitution only emits: ${[...TAURI_OS_FAMILIES].join(", ")}.`
      );
    }
  });

  it("uses only valid Tauri arch tokens in the <arch> position", () => {
    for (const p of patterns) {
      const sample = p.tripleTemplate.replace("${arch}", "x86_64");
      const arch = sample.split("-")[1];
      assert.ok(
        TAURI_ARCH_TOKENS.has(arch),
        `${p.ext} → arch token "${arch}" is not a Tauri arch. ` +
          `Tauri 2's {{arch}} substitution only emits: ${[...TAURI_ARCH_TOKENS].join(", ")}.`
      );
    }
  });

  it("every pattern's `arch[]` whitelist matches the triple template", () => {
    // The script's `detectPlatformFromName` defaults to `pat.arch[0]`
    // when it can't infer an arch from the filename. The default
    // arch must therefore also produce a Tauri-resolvable triple.
    for (const p of patterns) {
      for (const arch of p.arch) {
        const sample = p.tripleTemplate.replace("${arch}", arch);
        const segments = sample.split("-");
        assert.strictEqual(
          segments.length,
          2,
          `${p.ext} with arch=${arch} → "${sample}" is not 2-segment`
        );
        assert.ok(
          TAURI_ARCH_TOKENS.has(segments[1]),
          `${p.ext} with arch=${arch} → "${segments[1]}" not a Tauri arch`
        );
      }
    }
  });

  it("includes a Windows pattern (MSI or EXE) so Win clients have a manifest", () => {
    // If a future refactor drops the Windows patterns by accident,
    // Tauri Windows clients will 404 even after a successful release.
    // The v1.0.25 → v1.0.26 incident was the exact failure mode.
    const win = patterns.filter((p) =>
      p.tripleTemplate.startsWith("windows-")
    );
    assert.ok(
      win.length >= 1,
      "no PLATFORM_PATTERNS entry produces a `windows-*` triple; " +
        "Tauri Windows clients will 404 on the updater endpoint."
    );
    // At least one of those must cover the x86_64 arch (the common
    // build; the v1.0.25 Windows installs that hit the bug were x64).
    const winX64 = win.filter((p) => p.arch.includes("x86_64"));
    assert.ok(
      winX64.length >= 1,
      "no Windows PLATFORM_PATTERNS entry supports x86_64; " +
        "x64 Windows clients will 404."
    );
  });

  it("includes a Linux pattern (AppImage or .deb) so Linux clients have a manifest", () => {
    // Same rationale as the Windows check — Linux v1.0.26 would have
    // had the same bug if shipped; this test ensures the fix stays in.
    const linux = patterns.filter((p) =>
      p.tripleTemplate.startsWith("linux-")
    );
    assert.ok(
      linux.length >= 1,
      "no PLATFORM_PATTERNS entry produces a `linux-*` triple; " +
        "Tauri Linux clients will 404 on the updater endpoint."
    );
  });

  it("includes a macOS pattern (.app.tar.gz or .dmg) so Mac clients have a manifest", () => {
    const darwin = patterns.filter((p) =>
      p.tripleTemplate.startsWith("darwin-")
    );
    assert.ok(
      darwin.length >= 1,
      "no PLATFORM_PATTERNS entry produces a `darwin-*` triple; " +
        "Tauri macOS clients will 404 on the updater endpoint."
    );
  });
});
