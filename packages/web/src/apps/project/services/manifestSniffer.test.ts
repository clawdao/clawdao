/**
 * Tests for manifestSniffer — the 6-format sniffer + TOML extractor.
 *
 * We mock @tauri-apps/plugin-fs (only file IO is Tauri-bound) and
 * js-yaml / fast-xml-parser run in pure-node mode.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mocks must be declared before importing the module under test.
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
}));

import { readTextFile } from '@tauri-apps/plugin-fs';
import {
  sniffManifests,
  buildProjectMeta,
  type SniffResult,
} from './manifestSniffer';

const mockRead = readTextFile as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockRead.mockReset();
});

describe('buildProjectMeta', () => {
  const baseSniff: SniffResult = {
    kind: 'node',
    meta: { version: '1.2.3', author: 'manifest-author', description: 'manifest-desc', tags: ['x'] },
    rawManifests: [{ relPath: 'package.json', rawVersion: '1.2.3', rawAuthor: 'manifest-author' }],
  };

  it('user overrides win over sniff when present', () => {
    const meta = buildProjectMeta(baseSniff, {
      description: 'user-desc',
      tags: ['user-tag'],
      author: 'user-author',
      version: '9.9.9',
      minClawdaoVersion: '1.0.0',
    });
    expect(meta.description).toBe('user-desc');
    expect(meta.tags).toEqual(['user-tag']);
    expect(meta.author).toBe('user-author');
    expect(meta.version).toBe('9.9.9');
    expect(meta.minClawdaoVersion).toBe('1.0.0');
    expect(meta.kind).toBe('node');
  });

  it('falls back to sniff values when user did not provide them', () => {
    const meta = buildProjectMeta(baseSniff, {});
    expect(meta.description).toBe('manifest-desc');
    expect(meta.tags).toEqual(['x']);
    expect(meta.author).toBe('manifest-author');
    expect(meta.version).toBe('1.2.3');
    expect(meta.minClawdaoVersion).toBeUndefined();
  });

  it('defaults version to 1.0.0 when nothing provides it', () => {
    const meta = buildProjectMeta({ kind: 'unknown', meta: {}, rawManifests: [] }, {});
    expect(meta.version).toBe('1.0.0');
    expect(meta.kind).toBe('unknown');
    expect(meta.tags).toEqual([]);
  });

  it('stamps generatorVersion + ISO timestamp', () => {
    const before = Date.now();
    const meta = buildProjectMeta({ kind: 'unknown', meta: {}, rawManifests: [] }, {});
    const after = Date.now();
    const ts = new Date(meta.generatedAt).getTime();
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
    expect(meta.generatorVersion).toBe('1.0.30-pi');
    expect(meta.schemaVersion).toBe(1);
  });
});

describe('sniffManifests — manifest parsing', () => {
  it('detects package.json (node)', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('package.json')) {
        return JSON.stringify({
          name: 'demo',
          version: '2.0.0',
          description: 'desc-from-pkg',
          author: { name: 'Alice' },
          keywords: ['ai', 'tool'],
        });
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('node');
    expect(result.meta.version).toBe('2.0.0');
    expect(result.meta.author).toBe('Alice');
    expect(result.meta.description).toBe('desc-from-pkg');
    expect(result.meta.tags).toEqual(['ai', 'tool']);
    expect(result.rawManifests).toHaveLength(1);
  });

  it('detects pyproject.toml (python) with [project] table', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('pyproject.toml')) {
        return [
          '[build-system]',
          'requires = ["setuptools"]',
          '',
          '[project]',
          'name = "demo"',
          'version = "0.5.0"',
          'description = "py desc"',
          'authors = [{ name = "Bob", email = "b@x" }]',
          'keywords = ["ml", "nlp"]',
        ].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('python');
    expect(result.meta.version).toBe('0.5.0');
    expect(result.meta.author).toBe('Bob');
    expect(result.meta.description).toBe('py desc');
    expect(result.meta.tags).toEqual(['ml', 'nlp']);
  });

  it('detects Cargo.toml (rust) with [package] table', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('Cargo.toml')) {
        return [
          '[package]',
          'name = "demo"',
          'version = "0.1.0"',
          'description = "rs desc"',
          'authors = ["Carol", "Dave"]',
          'keywords = ["cli"]',
        ].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('rust');
    expect(result.meta.version).toBe('0.1.0');
    expect(result.meta.author).toBe('Carol, Dave');
    expect(result.meta.description).toBe('rs desc');
    expect(result.meta.tags).toEqual(['cli']);
  });

  it('detects go.mod (go) — no author field', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('go.mod')) {
        return ['module example.com/demo', '', 'go 1.22'].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('go');
    expect(result.meta.author).toBeUndefined();
    expect(result.meta.description).toContain('Go module');
  });

  it('detects pubspec.yaml (dart)', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('pubspec.yaml')) {
        return ['name: demo', 'version: 0.3.0', 'description: dart desc'].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('dart');
    expect(result.meta.version).toBe('0.3.0');
    expect(result.meta.description).toBe('dart desc');
  });

  it('detects pom.xml (jvm)', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('pom.xml')) {
        return [
          '<?xml version="1.0"?>',
          '<project>',
          '  <modelVersion>4.0.0</modelVersion>',
          '  <version>1.2.3</version>',
          '  <description>mvn desc</description>',
          '</project>',
        ].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('jvm');
    expect(result.meta.version).toBe('1.2.3');
    expect(result.meta.description).toBe('mvn desc');
  });
});

describe('sniffManifests — priority + multi-manifest', () => {
  it('empty directory returns kind=unknown and empty result', async () => {
    mockRead.mockRejectedValue(new Error('not found'));
    const result = await sniffManifests('/tmp/empty');
    expect(result.kind).toBe('unknown');
    expect(result.rawManifests).toEqual([]);
    expect(result.meta).toEqual({});
  });

  it('pyproject wins over package.json (priority order)', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('package.json')) {
        return JSON.stringify({ name: 'js', version: '9.9.9', description: 'js desc' });
      }
      if (p.endsWith('pyproject.toml')) {
        return ['[project]', 'name = "py"', 'version = "1.0.0"', 'description = "py desc"'].join('\n');
      }
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('python');
    // python's parsePyproject returned description + version → merged
    expect(result.meta.description).toBe('py desc');
    expect(result.meta.version).toBe('1.0.0');
    // both manifests listed in sourceManifests even though kind chose one
    expect(result.rawManifests.map((m) => m.relPath)).toEqual([
      'pyproject.toml',
      'package.json',
    ]);
  });

  it('parse failure degrades to unknown kind without crashing', async () => {
    mockRead.mockImplementation(async (p: string) => {
      if (p.endsWith('package.json')) return '{ not json';
      return null;
    });

    const result = await sniffManifests('/tmp/proj');
    expect(result.kind).toBe('unknown');
    expect(result.rawManifests).toHaveLength(1); // attempt recorded
    expect(result.rawManifests[0].relPath).toBe('package.json');
    expect(result.rawManifests[0].rawVersion).toBeUndefined();
  });
});