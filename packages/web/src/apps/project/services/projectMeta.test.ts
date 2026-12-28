/**
 * Tests for projectMeta service (Plan 24 stage 1 — TS wrapper).
 *
 * We mock @tauri-apps/api/core so we can drive invoke() success +
 * failure paths without spawning the actual sidecar.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import { readProjectMeta, writeProjectMeta, projectMetaExists } from './projectMeta';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('readProjectMeta', () => {
  it('returns absent when path is empty', async () => {
    const result = await readProjectMeta('');
    expect(result).toEqual({ status: 'absent' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('returns ok with meta when Rust returns Some(meta)', async () => {
    mockInvoke.mockResolvedValue({
      schemaVersion: 1,
      description: 'hello',
      tags: ['x'],
      version: '1.0.0',
      kind: 'node',
      sourceManifests: [],
      generatedAt: '2026-07-20T00:00:00Z',
      generatorVersion: '1.0.30-pi',
    });
    const result = await readProjectMeta('/tmp/proj');
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.meta.kind).toBe('node');
      expect(result.meta.tags).toEqual(['x']);
    }
  });

  it('returns absent when Rust returns null', async () => {
    mockInvoke.mockResolvedValue(null);
    const result = await readProjectMeta('/tmp/proj');
    expect(result).toEqual({ status: 'absent' });
  });

  it('downgrades invoke failures to absent (no throw)', async () => {
    mockInvoke.mockRejectedValue(new Error('IPC broken'));
    const result = await readProjectMeta('/tmp/proj');
    expect(result).toEqual({ status: 'absent' });
  });
});

describe('writeProjectMeta', () => {
  it('returns false on empty path and skips invoke', async () => {
    const ok = await writeProjectMeta('', { description: 'x' });
    expect(ok).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('fills defaults and forwards a complete meta to invoke', async () => {
    mockInvoke.mockResolvedValue(undefined);
    const ok = await writeProjectMeta('/tmp/proj', { description: 'hello', tags: ['a'] });
    expect(ok).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('write_project_meta', {
      projectRoot: '/tmp/proj',
      meta: expect.objectContaining({
        schemaVersion: 1,
        description: 'hello',
        tags: ['a'],
        version: '1.0.0',
        kind: 'unknown',
        generatorVersion: '1.0.30-pi',
        generatedAt: expect.any(String),
      }),
    });
  });

  it('returns false and swallows invoke errors', async () => {
    mockInvoke.mockRejectedValue(new Error('disk full'));
    const ok = await writeProjectMeta('/tmp/proj', {});
    expect(ok).toBe(false);
  });
});

describe('projectMetaExists', () => {
  it('returns false on empty path without invoking', async () => {
    const exists = await projectMetaExists('');
    expect(exists).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('returns whatever invoke resolved', async () => {
    mockInvoke.mockResolvedValue(true);
    expect(await projectMetaExists('/tmp/proj')).toBe(true);
    mockInvoke.mockResolvedValue(false);
    expect(await projectMetaExists('/tmp/proj')).toBe(false);
  });

  it('returns false on invoke error', async () => {
    mockInvoke.mockRejectedValue(new Error('boom'));
    expect(await projectMetaExists('/tmp/proj')).toBe(false);
  });
});