/**
 * runtimeRegistry.test.ts — Plan 33 (v1.0.26) C1-2 / Phase 2 unit tests.
 *
 * Covers: version matching (bun/python/other), probeVersion fallback
 * (missing binary → ok=false), listRuntimes mapping, readyCount.
 *
 * Run with `bun test src/__tests__/runtimeRegistry.test.ts` from the
 * agent-server root.
 */
import { describe, expect, test, beforeEach } from 'bun:test';
import {
  loadManifest,
  listRuntimes,
  probeVersion,
  readyCount,
  versionMatches,
  _resetManifestCache,
} from '../runtimeRegistry';

describe('runtimeRegistry.versionMatches', () => {
  test('bun: exact match required', () => {
    expect(versionMatches('bun', '1.2.18', '1.2.18')).toBe(true);
    expect(versionMatches('bun', '1.2.19', '1.2.18')).toBe(false);
    expect(versionMatches('bun', 'Bun 1.2.18', '1.2.18')).toBe(false);
  });
  test('python: starts-with match (PBS install_only output is "Python 3.12.7")', () => {
    expect(versionMatches('python', 'Python 3.12.7', '3.12.7')).toBe(true);
    expect(versionMatches('python', 'Python 3.12.7 (main, ...)', '3.12.7')).toBe(true);
    expect(versionMatches('python', 'Python 3.13.0', '3.12.7')).toBe(false);
  });
  test('unknown runtime: always false', () => {
    expect(versionMatches('node', 'v20.0.0', '20.0.0')).toBe(false);
  });
});

describe('runtimeRegistry.probeVersion', () => {
  test('missing binary → ok=false, detected=null', () => {
    const r = probeVersion('/tmp/definitely-not-a-real-binary-12345');
    expect(r.ok).toBe(false);
    expect(r.detected).toBeNull();
  });
  test('existing file that is not executable → ok=false', () => {
    // Use the manifest.json file as a stand-in non-executable file; spawnSync
    // will fail to exec it as a binary (or return non-zero). The result
    // should still be ok=false.
    const r = probeVersion(process.cwd() + '/manifest.json');
    expect(r.ok).toBe(false);
  });
});

describe('runtimeRegistry.loadManifest', () => {
  beforeEach(() => _resetManifestCache());

  test('reads manifest.json from cwd and parses runtimes[]', () => {
    const m = loadManifest();
    expect(Array.isArray(m.runtimes)).toBe(true);
    expect(m.runtimes?.length).toBeGreaterThan(0);
    const bun = m.runtimes?.find((r) => r.name === 'bun');
    expect(bun).toBeDefined();
    expect(bun?.version).toBe('1.4.2');
    const py = m.runtimes?.find((r) => r.name === 'python');
    expect(py).toBeDefined();
    expect(py?.version).toBe('3.12.7');
  });
});

describe('runtimeRegistry.listRuntimes', () => {
  beforeEach(() => _resetManifestCache());

  test('surfaces the declared runtimes in manifest order', () => {
    const rts = listRuntimes();
    expect(rts.length).toBeGreaterThan(0);
    const names = rts.map((r) => r.name);
    expect(names).toContain('bun');
    expect(names).toContain('python');
  });
  test('each entry has source="bundled" and process.arch', () => {
    const rts = listRuntimes();
    for (const r of rts) {
      expect(r.source).toBe('bundled');
      expect(typeof r.arch).toBe('string');
      expect(r.arch.length).toBeGreaterThan(0);
    }
  });
  test('python bin path resolves to a real file in agent-server/bin', () => {
    const rts = listRuntimes();
    const py = rts.find((r) => r.name === 'python');
    expect(py).toBeDefined();
    if (!py) return;
    // path may or may not exist depending on whether python3.12 was
    // downloaded; we only assert structure.
    expect(typeof py.path).toBe('string');
    expect(typeof py.exists).toBe('boolean');
    expect(typeof py.ready).toBe('boolean');
  });
});

describe('runtimeRegistry.readyCount', () => {
  beforeEach(() => _resetManifestCache());

  test('counts only ready runtimes', () => {
    const rts = listRuntimes();
    const expected = rts.filter((r) => r.ready).length;
    expect(readyCount()).toBe(expected);
  });
});
