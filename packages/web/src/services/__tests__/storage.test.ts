/**
 * services/storage — v1.0.25-pi Plan 28 Stage 4 tests.
 *
 * jsdom env. We mock `@tauri-apps/api/core` so the Tauri runtime
 * isn't required; the renderer-side `getStorageRoot()` now delegates
 * to the Rust `get_clawdao_home` command (see `core/paths.rs`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/path', () => ({
  join: vi.fn(),
}));

// ⭐ plan 076 W1：源码（`services/storage.ts`）现在走**集中抽象**
//   ⇒ mock 也要挂在**这一层**上，否则抽象层会判定成「web 形态」
//   ⇒ 去发**真实 HTTP**（测试会挂住）。
vi.mock('@/services/tauri', () => ({
  invoke: vi.fn(),
}));

import { join } from '@tauri-apps/api/path';
import { invoke } from '@/services/tauri';

import {
  _resetBaseForTest,
  ensureStorageDirs,
  getExternalSessionsDir,
  getKnowledgeDir,
  getMemoriesDir,
  getSessionFilePath,
  getSessionsDir,
  getSkillsDir,
  getStorageRoot,
} from '../storage';
import { CEO_SESSION_KEY, LEGACY_CEO_SESSION_KEY } from '../pi/ceoSessionKey';

const HOME = '/Users/test';
// v1.0.31-pi — workspace default renamed `~/workspace` → `~/ClawDao`.
const BASE = `${HOME}/ClawDao`;
const CONFIG_BASE = `${HOME}/.clawdao`;

function mockTauri() {
  // join is a passthrough joiner in tests (mirrors tauri behavior on POSIX).
  vi.mocked(join).mockImplementation(async (...parts: string[]) =>
    parts.filter((p) => p.length > 0).join('/').replace(/\/+/g, '/')
  );
  // The renderer asks Rust for the canonical base; mock that resolution.
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === 'get_clawdao_home') return BASE;
    if (cmd === 'get_clawdao_config_home') return CONFIG_BASE;
    return undefined;
  });
}

describe('services/storage (Plan 28 Stage 4)', () => {
  beforeEach(() => {
    _resetBaseForTest();
    mockTauri();
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('getStorageRoot', () => {
    it('returns the base resolved by the Rust `get_clawdao_home` command', async () => {
      await expect(getStorageRoot()).resolves.toBe(BASE);
      expect(invoke).toHaveBeenCalledWith('get_clawdao_home');
    });

    it('caches the base after the first resolve', async () => {
      await getStorageRoot();
      await getStorageRoot();
      expect(invoke).toHaveBeenCalledTimes(1);
    });

    it('honors CLAWDAO_HOME overrides by trusting whatever Rust returns', async () => {
      const CUSTOM = '/srv/custom';
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_clawdao_home') return CUSTOM;
        return undefined;
      });
      _resetBaseForTest();
      await expect(getStorageRoot()).resolves.toBe(CUSTOM);
    });
  });

  describe('subdir accessors', () => {
    it('builds the canonical ~/workspace subdir layout', async () => {
      await expect(getSessionsDir()).resolves.toBe(`${BASE}/sessions`);
      await expect(getExternalSessionsDir()).resolves.toBe(
        `${BASE}/sessions/external`,
      );
      await expect(getMemoriesDir()).resolves.toBe(`${BASE}/memories`);
      await expect(getKnowledgeDir()).resolves.toBe(`${BASE}/knowledge`);
      await expect(getSkillsDir()).resolves.toBe(`${BASE}/skills`);
    });
  });

  describe('getSessionFilePath', () => {
    it('maps the canonical CEO key to employee-ceo.jsonl (Plan 053 §3.1)', async () => {
      // The CEO is just an Employee with id `ceo` — its JSONL lives next
      // to every other employee's. This replaces the old `ceo.jsonl` path
      // so that one org roster (and one file naming convention) covers
      // both CEO and Employees.
      await expect(getSessionFilePath(CEO_SESSION_KEY)).resolves.toBe(
        `${BASE}/sessions/employee-ceo.jsonl`,
      );
    });

    it('keeps the legacy `ceo.jsonl` path readable for old data', async () => {
      // Backward-compat: pre-Plan 053 sessions saved under the old
      // `LEGACY_CEO_SESSION_KEY` (or the bare `'ceo'` alias) must
      // still resolve to the same on-disk path so we can migrate
      // lazily on first read.
      await expect(getSessionFilePath(LEGACY_CEO_SESSION_KEY)).resolves.toBe(
        `${BASE}/sessions/ceo.jsonl`,
      );
    });

    it('maps employee session keys to employee-<id>.jsonl', async () => {
      await expect(getSessionFilePath('clawdao:employee:emp-42')).resolves.toBe(
        `${BASE}/sessions/employee-emp-42.jsonl`,
      );
    });

    it('routes external session keys into the external/ subdir', async () => {
      await expect(getSessionFilePath('ext:openclaw')).resolves.toBe(
        `${BASE}/sessions/external/openclaw.jsonl`,
      );
    });

    it('falls back to a flat filename for unknown keys', async () => {
      await expect(getSessionFilePath('my-custom-session')).resolves.toBe(
        `${BASE}/sessions/my-custom-session.jsonl`,
      );
    });
  });

  describe('ensureStorageDirs', () => {
    it('invokes ensure_directory for every subdir', async () => {
      await ensureStorageDirs();
      const paths = vi.mocked(invoke).mock.calls
        .filter((c) => c[0] === 'ensure_directory')
        .map((c) => (c[1] as { path: string }).path);
      expect(paths).toEqual(
        expect.arrayContaining([
          `${BASE}/sessions`,
          `${BASE}/sessions/external`,
          `${BASE}/memories`,
          `${BASE}/knowledge`,
          `${BASE}/skills`,
        ]),
      );
      expect(paths).toHaveLength(5);
    });

    it('does not throw when ensure_directory fails (logs warn)', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'ensure_directory') throw new Error('disk full');
        if (cmd === 'get_clawdao_home') return BASE;
        if (cmd === 'get_clawdao_config_home') return CONFIG_BASE;
        return undefined;
      });
      _resetBaseForTest();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await expect(ensureStorageDirs()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('is idempotent: invoking twice creates the same 5 dirs both times', async () => {
      await ensureStorageDirs();
      vi.mocked(invoke).mockClear();
      await ensureStorageDirs();
      expect(
        vi.mocked(invoke).mock.calls.filter((c) => c[0] === 'ensure_directory'),
      ).toHaveLength(5);
    });
  });
});
