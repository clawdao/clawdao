#!/usr/bin/env node
/**
 * Regression tests for the platform resolution in
 * `scripts/ci/setup-embedded-services.cjs`.
 *
 * ## The bug this locks down
 *
 * `getPlatform()` returns `{ platform, arch, platformId, bunPlatformId }`,
 * and `platform` is doing double duty: it is BOTH the key into
 * `manifest.platforms.*` (written with Node's ids — `win32`, `darwin`,
 * `linux`) AND the input to a mapping that produces Bun's release-archive
 * spelling (`win32` → `windows`).
 *
 * When `CLAWDAO_BUN_TARGET_TRIPLE` is set (which `scripts/ci/build-win.mjs`
 * does on EVERY Windows build), the triple-parsing branch used to assign
 * the stripped OS segment straight to `platform` — producing `"windows"`,
 * not `"win32"`. Consequences, in order:
 *
 *   1. `manifest.platforms["windows"]` misses.
 *   2. The `|| 'bin/bun'` fallback in `setupBun()` silently wins.
 *   3. The downloaded Windows PE lands at `bin/bun` — no `.exe`.
 *   4. Windows will not spawn an extensionless file, so
 *      `spawnSync(bun, ['build', ...])` returns
 *      `{ status: null, error: ENOENT }`.
 *   5. The script logged only `status` → `Bun build failed (exit null)`.
 *   6. The tsc fallback then ALSO failed, because it spawned
 *      `node_modules/.bin/tsc.cmd` without `shell: true`, which Node
 *      >= 20.12 refuses outright (`{ status: null, error: EINVAL }`).
 *   7. `yarn build:win:x64` died in `beforeBuildCommand`.
 *
 * Each test below pins one link in that chain, so a future refactor that
 * reintroduces any of them fails here instead of 40 minutes into a
 * Windows packaging run.
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve as pathResolve, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const SCRIPT = pathResolve(__dirname, "..", "ci", "setup-embedded-services.cjs");
// ⭐ plan 076 S1.1：核心主程序（= 内嵌服务 agent-server）搬到了
//   `packages/clawdao/`（npm 包 `@clawdao/clawdao`），manifest 在**包根**。
const MANIFEST = pathResolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "packages",
  "clawdao",
  "manifest.json",
);

// Importing must NOT execute the build pipeline — hence the
// `require.main === module` guard in the script under test.
const {
  getPlatform,
  toNodePlatformId,
  resolveRuntimeBinRel,
  describeSpawnResult,
} = require(SCRIPT);

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const ORIGINAL_TRIPLE = process.env.CLAWDAO_BUN_TARGET_TRIPLE;

function withTriple(triple) {
  if (triple === undefined) delete process.env.CLAWDAO_BUN_TARGET_TRIPLE;
  else process.env.CLAWDAO_BUN_TARGET_TRIPLE = triple;
  return getPlatform();
}

afterEach(() => {
  if (ORIGINAL_TRIPLE === undefined) delete process.env.CLAWDAO_BUN_TARGET_TRIPLE;
  else process.env.CLAWDAO_BUN_TARGET_TRIPLE = ORIGINAL_TRIPLE;
});

describe("getPlatform() — manifest key uses the NODE platform id", () => {
  // Every triple `scripts/ci/build-win.mjs` and `build-mac.mjs` can emit.
  const WINDOWS_TRIPLES = ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"];
  const MAC_TRIPLES = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
  const LINUX_TRIPLES = ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"];

  for (const triple of WINDOWS_TRIPLES) {
    it(`${triple} → platform "win32" (NOT Bun's "windows")`, () => {
      assert.equal(withTriple(triple).platform, "win32");
    });

    it(`${triple} still downloads the windows-* release archive`, () => {
      // The download URL must keep Bun's spelling — that part was
      // always right and must not "fix" itself into a 404.
      const p = withTriple(triple);
      assert.match(p.bunPlatformId, /^windows-(x64|aarch64)$/);
      assert.equal(p.bunPlatformId, p.platform.replace("win32", "windows") + "-" + p.arch);
    });
  }

  for (const triple of MAC_TRIPLES) {
    it(`${triple} → platform "darwin"`, () => {
      assert.equal(withTriple(triple).platform, "darwin");
    });
  }

  for (const triple of LINUX_TRIPLES) {
    it(`${triple} → platform "linux"`, () => {
      assert.equal(withTriple(triple).platform, "linux");
    });
  }

  it("universal-apple-darwin still resolves to darwin", () => {
    const p = withTriple("universal-apple-darwin");
    assert.equal(p.platform, "darwin");
    assert.equal(p.arch, "x64");
  });

  it("arch is always canonical (x64 | aarch64)", () => {
    for (const triple of [...WINDOWS_TRIPLES, ...MAC_TRIPLES, ...LINUX_TRIPLES]) {
      assert.ok(
        ["x64", "aarch64"].includes(withTriple(triple).arch),
        `${triple} produced arch=${withTriple(triple).arch}`,
      );
    }
  });

  it("platformId is <node-platform>-<arch>", () => {
    assert.equal(withTriple("x86_64-pc-windows-msvc").platformId, "win32-x64");
  });

  it("rejects a malformed triple with a named error", () => {
    process.env.CLAWDAO_BUN_TARGET_TRIPLE = "not-a-triple";
    assert.throws(() => getPlatform(), /not a valid target triple/);
  });

  it("rejects an unknown OS segment instead of guessing", () => {
    process.env.CLAWDAO_BUN_TARGET_TRIPLE = "x86_64-pc-plan9";
    assert.throws(() => getPlatform(), /Unsupported platform\/arch/);
  });
});

describe("toNodePlatformId()", () => {
  it("maps Bun's release spelling back to Node's id", () => {
    assert.equal(toNodePlatformId("windows"), "win32");
    assert.equal(toNodePlatformId("Windows"), "win32");
    assert.equal(toNodePlatformId("win32"), "win32");
  });

  it("passes darwin / linux through", () => {
    assert.equal(toNodePlatformId("darwin"), "darwin");
    assert.equal(toNodePlatformId("linux"), "linux");
    assert.equal(toNodePlatformId("macos"), "darwin");
  });

  it("returns undefined for anything unknown", () => {
    assert.equal(toNodePlatformId("plan9"), undefined);
  });
});

describe("resolveRuntimeBinRel() — no silent default", () => {
  it("resolves the real manifest for win32 to a .exe", () => {
    const p = withTriple("x86_64-pc-windows-msvc");
    // The whole point: an extensionless `bin/bun` is NOT executable on
    // Windows, so this must carry the extension.
    assert.equal(resolveRuntimeBinRel(manifest, p), "bin/bun.exe");
    assert.ok(resolveRuntimeBinRel(manifest, p).endsWith(".exe"));
  });

  it("resolves the real manifest for darwin / linux to an extensionless name", () => {
    for (const triple of ["aarch64-apple-darwin", "x86_64-unknown-linux-gnu"]) {
      assert.equal(resolveRuntimeBinRel(manifest, withTriple(triple)), "bin/bun");
    }
  });

  it("THROWS when the manifest has no entry for the platform", () => {
    // This is the regression guard for the `|| 'bin/bun'` default that
    // turned a key mismatch into an unrunnable binary 40 lines later.
    assert.throws(
      () => resolveRuntimeBinRel(manifest, { platform: "windows", arch: "x64", platformId: "windows-x64" }),
      /no platforms\["windows"\]\.bin/,
    );
  });

  it("the error names the available keys so the fix is obvious", () => {
    try {
      resolveRuntimeBinRel(manifest, { platform: "sunos", arch: "x64", platformId: "sunos-x64" });
      assert.fail("expected a throw");
    } catch (err) {
      assert.match(err.message, /win32/);
      assert.match(err.message, /darwin/);
      assert.match(err.message, /linux/);
    }
  });

  it("every declared manifest platform round-trips to a real bin path", () => {
    for (const nodeId of Object.keys(manifest.platforms)) {
      const rel = resolveRuntimeBinRel(manifest, { platform: nodeId, arch: "x64" });
      assert.equal(typeof rel, "string");
      assert.ok(rel.length > 0);
    }
  });
});

describe("describeSpawnResult() — 'exit null' must never be the whole story", () => {
  it("names the spawn error code when the process never started", () => {
    // The exact shape Node returns for spawning a non-runnable path.
    const r = { status: null, signal: null, error: Object.assign(new Error("spawnSync x ENOENT"), { code: "ENOENT" }) };
    const d = describeSpawnResult(r);
    assert.match(d, /spawn failed/);
    assert.match(d, /ENOENT/);
  });

  it("names EINVAL (the .cmd-without-shell trap) distinctly", () => {
    const r = { status: null, signal: null, error: Object.assign(new Error("spawnSync x EINVAL"), { code: "EINVAL" }) };
    assert.match(describeSpawnResult(r), /EINVAL/);
  });

  it("names the signal when the process was killed", () => {
    assert.match(describeSpawnResult({ status: null, signal: "SIGILL", error: undefined }), /SIGILL/);
  });

  it("falls back to the exit code on an ordinary failure", () => {
    assert.match(describeSpawnResult({ status: 1, signal: null, error: undefined }), /exit 1/);
  });

  it("never emits a bare 'exit null'", () => {
    const nulls = [
      { status: null, signal: null, error: undefined },
      { status: null, signal: null, error: new Error("boom") },
      { status: null, signal: "SIGKILL", error: undefined },
    ];
    for (const r of nulls) {
      assert.doesNotMatch(describeSpawnResult(r), /exit null/);
    }
  });
});

describe("module surface", () => {
  it("importing the script does not run the setup pipeline", () => {
    // Guarded by `require.main === module`; if this regresses, merely
    // requiring the file would download 86MB of bun into the repo.
    assert.equal(typeof getPlatform, "function");
    assert.equal(typeof resolveRuntimeBinRel, "function");
    assert.equal(typeof describeSpawnResult, "function");
  });
});
