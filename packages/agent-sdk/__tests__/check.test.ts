import { describe, it, expect } from 'vitest';
import { checkAdapter } from '../src/check';
import { generateTemplate } from '../src/template';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'clawdao-test-'));
}

describe('checkAdapter', () => {
  it('passes for a valid adapter', () => {
    const dir = makeTmpDir();
    try {
      generateTemplate({ id: 'test', displayName: 'Test', author: 'me', outDir: dir, kind: 'typescript' });
      const result = checkAdapter(dir);
      expect(result.errors).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports missing manifest.yml', () => {
    const dir = makeTmpDir();
    try {
      const result = checkAdapter(dir);
      expect(result.errors).toContain('manifest.yml not found');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports missing package.json fields', () => {
    const dir = makeTmpDir();
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x' }));
      const result = checkAdapter(dir);
      expect(result.errors.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('generateTemplate', () => {
  it('creates a TypeScript template', () => {
    const dir = makeTmpDir();
    try {
      const files = generateTemplate({ id: 'foo', displayName: 'Foo', author: 'me', outDir: dir, kind: 'typescript' });
      expect(files.length).toBeGreaterThanOrEqual(4);
      expect(files.some((f) => f.endsWith('package.json'))).toBe(true);
      expect(files.some((f) => f.endsWith('manifest.yml'))).toBe(true);
      expect(files.some((f) => f.endsWith('src/index.ts'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates a JavaScript template', () => {
    const dir = makeTmpDir();
    try {
      const files = generateTemplate({ id: 'bar', displayName: 'Bar', author: 'me', outDir: dir, kind: 'javascript' });
      expect(files.some((f) => f.endsWith('index.js'))).toBe(true);
      expect(files.some((f) => f.endsWith('manifest.yml'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
