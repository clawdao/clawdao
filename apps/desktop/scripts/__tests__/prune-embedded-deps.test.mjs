import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import prune from '../lib/prune-embedded-deps.cjs';

const { pruneNodeModulesForBundle } = prune;

let root;
let nm;

function write(rel, contents = 'x') {
  const full = path.join(nm, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-embedded-deps-'));
  nm = path.join(root, 'deps', 'node_modules');
  fs.mkdirSync(nm, { recursive: true });

  // The exact tree shape that got a user blocked: a runtime module, its
  // published test suite, and a binary fixture inside that suite.
  write('thread-stream/index.js');
  write('thread-stream/test/ts-commonjs-default-export.zip', 'PK-zip-bytes fixture');
  write('thread-stream/lib/stream.js');
  write('@scope/pkg/dist/index.js');
  write('@scope/pkg/__tests__/index.test.js');
  write('@scope/pkg/docs/readme.md');
  write('@scope/pkg/benchmark/run.js');
  write('@scope/pkg/examples/demo.js');
  write('@scope/pkg/dist/index.js.map');
  write('pkg-with-no-tests/index.cjs');
  write('.bin/tool-shim');
  write('.package-lock.json');
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('pruneNodeModulesForBundle', () => {
  it('removes the .zip fixture AV flagged, along with its test tree', () => {
    const stats = pruneNodeModulesForBundle(nm);

    assert.equal(fs.existsSync(path.join(nm, 'thread-stream/test')), false);
    assert.equal(
      fs.existsSync(path.join(nm, 'thread-stream/test/ts-commonjs-default-export.zip')),
      false,
    );
    // The runtime module itself must survive — this is a shipped app.
    assert.equal(fs.existsSync(path.join(nm, 'thread-stream/index.js')), true);
    assert.equal(fs.existsSync(path.join(nm, 'thread-stream/lib/stream.js')), true);
    assert.ok(stats.removedEntries >= 4);
    assert.ok(stats.bytesSaved > 0);
  });

  it('removes docs, benchmarks, examples and sourcemaps', () => {
    pruneNodeModulesForBundle(nm);

    for (const gone of ['__tests__', 'docs', 'benchmark', 'examples']) {
      assert.equal(fs.existsSync(path.join(nm, '@scope/pkg', gone)), false, `${gone} should go`);
    }
    assert.equal(fs.existsSync(path.join(nm, '@scope/pkg/dist/index.js.map')), false);
    assert.equal(fs.existsSync(path.join(nm, '@scope/pkg/dist/index.js')), true);
  });

  it('keeps .bin shims and unrelated top-level files', () => {
    pruneNodeModulesForBundle(nm);

    assert.equal(fs.existsSync(path.join(nm, '.bin/tool-shim')), true);
    assert.equal(fs.existsSync(path.join(nm, '.package-lock.json')), true);
    assert.equal(fs.existsSync(path.join(nm, 'pkg-with-no-tests/index.cjs')), true);
  });

  it('is idempotent — a second pass removes nothing and reports zero', () => {
    const stats = pruneNodeModulesForBundle(nm);
    assert.equal(stats.removedEntries, 0);
    assert.equal(stats.bytesSaved, 0);
  });

  it('never deletes a symlinked package (and never follows one out of the tree)', () => {
    const outside = path.join(root, 'outside-target');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'do not delete me');
    fs.writeFileSync(path.join(outside, 'nested.zip'), 'also precious');

    const link = path.join(nm, 'linked-pkg');
    let linked = false;
    try {
      fs.symlinkSync(outside, link, 'junction');
      linked = true;
    } catch {
      // Creating junctions needs Developer Mode or admin on some hosts.
      // Skipping is fine: the production code path is still exercised by
      // the "is a real directory" assertions above.
      return;
    }

    const stats = pruneNodeModulesForBundle(nm);

    assert.equal(stats.skippedSymlinks, 1);
    assert.equal(fs.existsSync(path.join(outside, 'precious.txt')), true);
    assert.equal(fs.existsSync(path.join(outside, 'nested.zip')), true);
    assert.equal(fs.existsSync(link), true);
  });

  it('returns zeroes for a missing tree instead of throwing', () => {
    const stats = pruneNodeModulesForBundle(path.join(root, 'does-not-exist'));
    assert.deepEqual(stats, { removedEntries: 0, bytesSaved: 0, skippedSymlinks: 0 });
  });
});

// ---------------------------------------------------------------------------
// Production mode — CLAWDAO_BUNDLE_PRUNE_DEPS=1 drops the whole tree.
//
// The rationale is in prune-embedded-deps.cjs: `bin/launcher.js` is
// `bun build`n with the full module graph inlined (3,049 modules, verified),
// so the ~11.6k dependency files a release build used to ship are read by
// nothing at runtime. Cutting them takes the payload from ~10,200 files to
// ~140, which is what re-opens WiX's 32-bit light.exe.
//
// It has to be opt-in: `tauri dev` runs the same setup script, and the
// bundle `bin/launcher.js` is produced by `bun build --target bun`, which
// needs this very directory populated to inline the whole module graph.
// ---------------------------------------------------------------------------
describe('dropDepsForProductionBundle', () => {
  let svc;
  let deps;

  beforeEach(() => {
    svc = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-deps-'));
    deps = path.join(svc, 'deps', 'node_modules');
    const put = (rel, contents = 'x') => {
      const full = path.join(deps, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, contents);
    };
    put('hono/dist/index.js');
    put('hono/dist/index.js.map');
    put('@earendil-works/pi-ai/dist/index.js');
    put('zod/index.js');
    put('.package-lock.json');
    // deps/ keeps its own bookkeeping files next to node_modules.
    fs.writeFileSync(path.join(svc, 'deps', 'package.json'), '{}');
    fs.writeFileSync(path.join(svc, 'deps', '.gitkeep'), '');
    // src/ is committed source — must survive.
    fs.mkdirSync(path.join(svc, 'src', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(svc, 'src', 'launcher.ts'), '// entry');
    fs.writeFileSync(path.join(svc, 'src', 'scripts', 'memory-extract.mjs'), '// script');
    // The compiled entry + manifest are the payload that actually runs.
    fs.mkdirSync(path.join(svc, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(svc, 'bin', 'launcher.js'), '// bundled');
    fs.writeFileSync(path.join(svc, 'manifest.json'), '{}');
  });

  afterEach(() => {
    fs.rmSync(svc, { recursive: true, force: true });
  });

  it('is a no-op unless CLAWDAO_BUNDLE_PRUNE_DEPS=1 (dev must keep the tree)', () => {
    for (const env of [{}, { CLAWDAO_BUNDLE_PRUNE_DEPS: '' }, { CLAWDAO_BUNDLE_PRUNE_DEPS: 'true' }]) {
      const stats = prune.dropDepsForProductionBundle(svc, { env });
      assert.equal(stats.enabled, false, `env=${JSON.stringify(env)} should stay off`);
      assert.equal(stats.dropped, false);
      assert.equal(fs.existsSync(deps), true, 'deps/node_modules must survive in dev');
    }
  });

  it('tolerates surrounding whitespace in the flag', () => {
    assert.equal(prune.isProductionPruneEnabled({ CLAWDAO_BUNDLE_PRUNE_DEPS: ' 1 ' }), true);
  });

  it('drops the whole tree and reports a plausible count', () => {
    const stats = prune.dropDepsForProductionBundle(svc, { env: { CLAWDAO_BUNDLE_PRUNE_DEPS: '1' } });

    assert.equal(stats.enabled, true);
    assert.equal(stats.dropped, true);
    assert.ok(stats.removedEntries >= 5, `counted ${stats.removedEntries} files`);
    assert.ok(stats.bytesSaved > 0);
    assert.equal(fs.existsSync(deps), false, 'deps/node_modules must be gone');
  });

  it('keeps everything the shipped runtime actually reads', () => {
    prune.dropDepsForProductionBundle(svc, { env: { CLAWDAO_BUNDLE_PRUNE_DEPS: '1' } });

    assert.equal(fs.existsSync(path.join(svc, 'bin', 'launcher.js')), true, 'the bundled entry');
    assert.equal(fs.existsSync(path.join(svc, 'manifest.json')), true, 'read at runtime by listRuntimes');
    assert.equal(fs.existsSync(path.join(svc, 'deps', 'package.json')), true, 'next bun install needs it');
    assert.equal(fs.existsSync(path.join(svc, 'deps', '.gitkeep')), true);
    assert.equal(fs.existsSync(path.join(svc, 'src', 'launcher.ts')), true, 'committed source');
  });

  it('is idempotent — a second call is a clean no-op', () => {
    const env = { CLAWDAO_BUNDLE_PRUNE_DEPS: '1' };
    assert.equal(prune.dropDepsForProductionBundle(svc, { env }).dropped, true);
    const second = prune.dropDepsForProductionBundle(svc, { env });
    assert.equal(second.enabled, true);
    assert.equal(second.dropped, false);
    assert.equal(second.removedEntries, 0);
  });

  it('unlinks the <service>/node_modules junction instead of recursing through it', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-deps-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'precious.txt'), 'do not delete me');
      const link = path.join(svc, 'node_modules');
      try {
        fs.symlinkSync(deps, link, 'junction');
      } catch {
        return; // junction creation needs privileges on some hosts
      }

      prune.dropDepsForProductionBundle(svc, { env: { CLAWDAO_BUNDLE_PRUNE_DEPS: '1' } });

      assert.equal(fs.existsSync(link), false, 'the link itself is unlinked');
      assert.equal(fs.existsSync(path.join(outside, 'precious.txt')), true, 'target tree untouched');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('does not throw when there is no deps tree at all', () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-deps-bare-'));
    try {
      const stats = prune.dropDepsForProductionBundle(bare, { env: { CLAWDAO_BUNDLE_PRUNE_DEPS: '1' } });
      assert.equal(stats.enabled, true);
      assert.equal(stats.dropped, false);
      assert.equal(stats.removedEntries, 0);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});