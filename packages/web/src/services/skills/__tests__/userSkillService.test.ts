/**
 * Tests for services/skills/userSkillService.ts
 *
 * Coverage:
 *   - listAll() invokes `load_user_skills` and returns the array
 *   - listAll() coerces non-array results to `[]`
 *   - read() passes through null when the file is missing
 *   - install() returns the SkillFile shape from Rust
 *   - update() forwards to `update_user_skill` and reuses the install shape
 *   - remove() returns the boolean
 *   - ensureDir() returns the path string
 *
 * Tauri `invoke` is mocked per-test so we can assert the right command
 * names + arg shape.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the Tauri invoke before importing the service so the service
// picks up the mock at module load.
const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { userSkillService } from '../userSkillService';

beforeEach(() => {
  invokeMock.mockReset();
});

describe('userSkillService.listAll', () => {
  it('invokes load_user_skills with dir:null and returns the array', async () => {
    const files = [
      { id: 'a', path: '/x/a.md', modifiedAt: '2026-01-01', size: 10, content: '...' },
    ];
    invokeMock.mockResolvedValueOnce(files);
    const out = await userSkillService.listAll();
    expect(invokeMock).toHaveBeenCalledWith('load_user_skills', { dir: null });
    expect(out).toEqual(files);
  });

  it('coerces non-array results to []', async () => {
    invokeMock.mockResolvedValueOnce(null);
    expect(await userSkillService.listAll()).toEqual([]);
    invokeMock.mockResolvedValueOnce('oops');
    expect(await userSkillService.listAll()).toEqual([]);
  });

  it('forwards custom dir', async () => {
    invokeMock.mockResolvedValueOnce([]);
    await userSkillService.listAll({ dir: '~/my-skills' });
    expect(invokeMock).toHaveBeenCalledWith('load_user_skills', { dir: '~/my-skills' });
  });
});

describe('userSkillService.read', () => {
  it('returns the SkillFile when present', async () => {
    const file = { id: 'a', path: '/x/a.md', modifiedAt: '2026', size: 1, content: 'c' };
    invokeMock.mockResolvedValueOnce(file);
    const out = await userSkillService.read('a');
    expect(invokeMock).toHaveBeenCalledWith('read_user_skill', { id: 'a', dir: null });
    expect(out).toEqual(file);
  });

  it('returns null when Rust returns null (file missing)', async () => {
    invokeMock.mockResolvedValueOnce(null);
    const out = await userSkillService.read('missing');
    expect(out).toBeNull();
  });
});

describe('userSkillService.install', () => {
  it('forwards id + content + dir to install_user_skill', async () => {
    const file = { id: 'new', path: '/x/new.md', modifiedAt: '2026', size: 5, content: 'body' };
    invokeMock.mockResolvedValueOnce(file);
    const out = await userSkillService.install('new', 'body', { dir: '~/d' });
    expect(invokeMock).toHaveBeenCalledWith('install_user_skill', { id: 'new', content: 'body', dir: '~/d' });
    expect(out).toEqual(file);
  });
});

describe('userSkillService.update', () => {
  it('forwards id + content + dir to update_user_skill', async () => {
    const file = { id: 'old', path: '/x/old.md', modifiedAt: '2026', size: 7, content: 'new' };
    invokeMock.mockResolvedValueOnce(file);
    const out = await userSkillService.update('old', 'new');
    expect(invokeMock).toHaveBeenCalledWith('update_user_skill', { id: 'old', content: 'new', dir: null });
    expect(out).toEqual(file);
  });
});

describe('userSkillService.remove', () => {
  it('returns the boolean from Rust', async () => {
    invokeMock.mockResolvedValueOnce(true);
    expect(await userSkillService.remove('a')).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('delete_user_skill', { id: 'a', dir: null });

    invokeMock.mockResolvedValueOnce(false);
    expect(await userSkillService.remove('a', { dir: '~/d' })).toBe(false);
    expect(invokeMock).toHaveBeenLastCalledWith('delete_user_skill', { id: 'a', dir: '~/d' });
  });
});

describe('userSkillService.ensureDir', () => {
  it('returns the directory path', async () => {
    invokeMock.mockResolvedValueOnce('/home/me/.clawdao/skills');
    const out = await userSkillService.ensureDir();
    expect(invokeMock).toHaveBeenCalledWith('ensure_user_skills_dir', { dir: null });
    expect(out).toBe('/home/me/.clawdao/skills');
  });
});
