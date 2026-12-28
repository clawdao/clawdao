#!/usr/bin/env node
/**
 * Regression tests for the persistent Bun cache in
 * `scripts/ci/setup-embedded-services.cjs`.
 *
 * ## The problem this locks down
 *
 * `packages/clawdao/bin/bun` is a single per-target slot inside the repo.
 * A macOS release build runs arm64 → x64 → universal back-to-back, and each
 * arch flip overwrites that slot ⇒ the "version matches, skip download"
 * check misses every time ⇒ Bun (~50–100 MB) was re-downloaded on every
 * build. The downloaded zip was deleted immediately, so nothing survived to
 * reuse.
 *
 * The fix keeps one validated binary per (version, Bun platform id) under
 * `~/.cache/clawdao/bun`, and consults it before touching the network.
 *
 * ## What is pinned here
 *
 *   - where the cache lives (and how `CLAWDAO_BUN_CACHE_DIR` overrides it),
 *   - the per-platform entry path (`bun` vs `bun.exe`),
 *   - every reason a cache entry must be REJECTED (missing / truncated /
 *     not executable / wrong arch / wrong version / won't run),
 *   - that a written entry is executable and leaves no temp file behind.
 *
 * The network path itself is not exercised here — a real `yarn build:mac`
 * does that. These tests pin the decisions that make the cache safe to use.
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const SCRIPT = pathResolve(__dirname, "..", "ci", "setup-embedded-services.cjs");
const {
  resolveBunCacheDir,
  bunCacheBinaryName,
  bunCacheBinaryPath,
  inspectCachedBun,
  storeBunInCache,
  copyBunIntoPlace,
  MIN_CACHED_BUN_BYTES,
} = require(SCRIPT);

const VERSION = "1.4.2";
const DARWIN_AARCH64 = { platform: "darwin", arch: "aarch64", bunPlatformId: "darwin-aarch64" };
const WIN32_X64 = { platform: "win32", arch: "x64", bunPlatformId: "windows-x64" };

let tmpRoot;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "clawdao-bun-cache-test-"));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

/** Create a file big enough to pass the truncation floor (sparse, fast). */
function makePlausibleBinary(p) {
  writeFileSync(p, "");
  truncateSync(p, MIN_CACHED_BUN_BYTES + 1024);
  chmodSync(p, 0o755);
  return p;
}

describe("resolveBunCacheDir()", () => {
  it("defaults to ~/.cache/clawdao/bun (same family as the vendors cache)", () => {
    assert.equal(
      resolveBunCacheDir({}, "/Users/tester"),
      join("/Users/tester", ".cache", "clawdao", "bun"),
    );
  });

  it("honors CLAWDAO_BUN_CACHE_DIR (absolute or relative → absolute)", () => {
    assert.equal(
      resolveBunCacheDir({ CLAWDAO_BUN_CACHE_DIR: "/opt/bun-cache" }, "/Users/tester"),
      pathResolve("/opt/bun-cache"),
    );
    assert.equal(
      resolveBunCacheDir({ CLAWDAO_BUN_CACHE_DIR: "rel/path" }, "/Users/tester"),
      pathResolve("rel/path"),
    );
  });

  it("returns null when explicitly disabled (off / 0 / false)", () => {
    for (const value of ["off", "0", "false", "FALSE"]) {
      assert.equal(resolveBunCacheDir({ CLAWDAO_BUN_CACHE_DIR: value }, "/Users/tester"), null);
    }
  });

  it("ignores a blank override and falls back to the default", () => {
    assert.equal(
      resolveBunCacheDir({ CLAWDAO_BUN_CACHE_DIR: "  " }, "/Users/tester"),
      join("/Users/tester", ".cache", "clawdao", "bun"),
    );
  });

  it("returns null when there is no home directory and no override", () => {
    assert.equal(resolveBunCacheDir({}, ""), null);
  });
});

describe("bunCacheBinaryPath()", () => {
  it("is keyed by VERSION and bun platform id — an arch flip is a DIFFERENT entry", () => {
    const cacheDir = join(tmpRoot, "cache");
    assert.equal(
      bunCacheBinaryPath(cacheDir, VERSION, DARWIN_AARCH64),
      join(cacheDir, `bun-v${VERSION}`, "darwin-aarch64", "bun"),
    );
    assert.notEqual(
      bunCacheBinaryPath(cacheDir, VERSION, DARWIN_AARCH64),
      bunCacheBinaryPath(cacheDir, VERSION, { ...DARWIN_AARCH64, bunPlatformId: "darwin-x64" }),
    );
  });

  it("uses bun.exe on Windows and bun everywhere else", () => {
    assert.equal(bunCacheBinaryName("win32"), "bun.exe");
    assert.equal(bunCacheBinaryName("darwin"), "bun");
    assert.equal(bunCacheBinaryName("linux"), "bun");
    assert.match(bunCacheBinaryPath(tmpRoot, VERSION, WIN32_X64), /windows-x64[/\\]bun\.exe$/);
  });
});

describe("inspectCachedBun() — every rejection reason", () => {
  const opts = { wantedVersion: VERSION, targetArch: "arm64" };

  it("rejects a missing entry", () => {
    assert.deepEqual(inspectCachedBun(join(tmpRoot, "nope"), opts), {
      ok: false,
      reason: "not present",
    });
  });

  it("rejects a truncated download (below the size floor)", () => {
    const p = join(tmpRoot, "bun");
    writeFileSync(p, "not really bun");
    chmodSync(p, 0o755);
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "arm64", readVersion: () => VERSION });
    assert.equal(hit.ok, false);
    assert.match(hit.reason, /suspiciously small/);
  });

  it("rejects a non-executable cache file", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    chmodSync(p, 0o644);
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "arm64", readVersion: () => VERSION });
    assert.equal(hit.ok, false);
    assert.equal(hit.reason, "not executable");
  });

  it("rejects an unrecognized binary format instead of guessing", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "unknown", readVersion: () => VERSION });
    assert.equal(hit.ok, false);
    assert.match(hit.reason, /unrecognized binary format/);
  });

  it("rejects the WRONG ARCH — this is the arm64/x64 release-build flip", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "x86_64", readVersion: () => VERSION });
    assert.equal(hit.ok, false);
    assert.match(hit.reason, /arch x86_64 != target arm64/);
  });

  it("rejects a stale VERSION", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    const hit = inspectCachedBun(p, {
      ...opts,
      readArch: () => "arm64",
      readVersion: () => "1.3.0",
    });
    assert.equal(hit.ok, false);
    assert.match(hit.reason, /version 1\.3\.0 != 1\.4\.2/);
  });

  it("rejects an entry that cannot run on this host", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "arm64", readVersion: () => null });
    assert.equal(hit.ok, false);
    assert.match(hit.reason, /--version\` failed/);
  });

  it("accepts a matching entry and reports version + arch", () => {
    const p = makePlausibleBinary(join(tmpRoot, "bun"));
    const hit = inspectCachedBun(p, { ...opts, readArch: () => "arm64", readVersion: () => VERSION });
    assert.deepEqual(hit, { ok: true, version: VERSION, arch: "arm64" });
  });
});

describe("storeBunInCache() / copyBunIntoPlace()", () => {
  it("writes an executable entry into <cache>/bun-v<ver>/<platform>/bun", () => {
    const cacheDir = join(tmpRoot, "cache");
    const src = join(tmpRoot, "src-bun");
    makePlausibleBinary(src);

    const dest = storeBunInCache(cacheDir, VERSION, DARWIN_AARCH64, src, "test");
    assert.equal(dest, bunCacheBinaryPath(cacheDir, VERSION, DARWIN_AARCH64));
    assert.ok(existsSync(dest));
    assert.ok((statSync(dest).mode & 0o111) !== 0, "cached bun must be executable");
    // No stray temp files anywhere in the entry directory.
    const leftovers = readdirSync(dirname(dest)).filter((n) => n.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  });

  it("is a no-op when the cache is disabled", () => {
    const src = join(tmpRoot, "src-bun");
    makePlausibleBinary(src);
    assert.equal(storeBunInCache(null, VERSION, DARWIN_AARCH64, src, "test"), null);
  });

  it("does not throw when the cache directory cannot be written", () => {
    // /dev/null/<...> can never be a directory → mkdir fails on every OS.
    const unwritable = process.platform === "win32" ? join(tmpRoot, "nul", "x") : "/dev/null/clawdao";
    const src = join(tmpRoot, "src-bun");
    makePlausibleBinary(src);
    assert.equal(storeBunInCache(unwritable, VERSION, DARWIN_AARCH64, src, "test"), null);
  });

  it("copyBunIntoPlace replaces an existing file atomically (revive a stale slot)", () => {
    const src = join(tmpRoot, "new-bun");
    const dest = join(tmpRoot, "slot", "bun");
    makePlausibleBinary(src);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, "stale");
    copyBunIntoPlace(src, dest);
    assert.equal(statSync(dest).size, statSync(src).size);
    assert.ok((statSync(dest).mode & 0o111) !== 0);
  });
});
