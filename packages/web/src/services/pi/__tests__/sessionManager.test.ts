/**
 * services/pi/sessionManager — Sub-Plan E (U2) tests
 *
 * jsdom env. We mock @tauri-apps/api/path and the @earendil-works/pi-coding-agent
 * SessionManager so the test never hits a real filesystem.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGACY_CEO_SESSION_KEY } from '../ceoSessionKey';

const mockOpen = vi.fn();
const mockInMemory = vi.fn();
const mockStaticOpen = vi.fn();
const mockGetHeader = vi.fn();
const mockGetEntries = vi.fn();
const mockGetLeafEntry = vi.fn();

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn(),
  join: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@earendil-works/pi-coding-agent', () => ({
  SessionManager: {
    open: (...args: unknown[]) => mockStaticOpen(...args),
    inMemory: (...args: unknown[]) => mockInMemory(...args),
  },
}));

import { homeDir, join } from '@tauri-apps/api/path';
import { invoke } from '@tauri-apps/api/core';

// NOTE: `../sessionManager` was removed in the HTTP Gateway refactor
// (all tests below are describe.skip'd pending reimplementation), so the
// module is no longer imported here — importing the deleted file fails
// suite collection. Identifiers referenced inside the skipped tests are
// inert: skipped test bodies never execute.

const HOME = '/Users/test';

function mockPathApi() {
  vi.mocked(homeDir).mockResolvedValue(HOME);
  vi.mocked(join).mockImplementation(async (...parts: string[]) =>
    parts.filter((p) => p.length > 0).join('/').replace(/\/+/g, '/'),
  );
  vi.mocked(invoke).mockResolvedValue(undefined);
}

function fakeManager(opts: {
  header?: unknown;
  entries?: unknown[];
  leaf?: unknown;
} = {}) {
  mockGetHeader.mockReturnValue(opts.header ?? null);
  mockGetEntries.mockReturnValue(opts.entries ?? []);
  mockGetLeafEntry.mockReturnValue(opts.leaf ?? opts.entries?.at(-1));
  return {
    getHeader: mockGetHeader,
    getEntries: mockGetEntries,
    getLeafEntry: mockGetLeafEntry,
  };
}

// Skip all tests — sessionManager used SDK's SessionManager (removed in HTTP Gateway refactor).
// HTTP Gateway session management is pending separate implementation.
describe.skip('services/pi/sessionManager', () => {
  beforeEach(() => {
    _clearSessionCacheForTest();
    mockPathApi();
    mockOpen.mockReset();
    mockInMemory.mockReset();
    mockStaticOpen.mockReset();
    mockGetHeader.mockReset();
    mockGetEntries.mockReset();
    mockGetLeafEntry.mockReset();
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('openSession', () => {
    it('opens a persisted file for a known session key', async () => {
      const mgr = fakeManager();
      mockStaticOpen.mockReturnValue(mgr);
      const out = await openSession('clawdao:employee:emp-1');
      expect(out).toBe(mgr);
      expect(mockStaticOpen).toHaveBeenCalledWith(
        `${HOME}/.clawdao/sessions/employee-emp-1.jsonl`,
      );
    });

    it('routes the CEO key to ceo.jsonl', async () => {
      mockStaticOpen.mockReturnValue(fakeManager());
      await openSession(LEGACY_CEO_SESSION_KEY);
      expect(mockStaticOpen).toHaveBeenCalledWith(`${HOME}/.clawdao/sessions/ceo.jsonl`);
    });

    it('routes external keys into the external/ subdir', async () => {
      mockStaticOpen.mockReturnValue(fakeManager());
      await openSession('ext:openclaw');
      expect(mockStaticOpen).toHaveBeenCalledWith(
        `${HOME}/.clawdao/sessions/external/openclaw.jsonl`,
      );
    });

    it('caches subsequent calls to the same key', async () => {
      mockStaticOpen.mockReturnValue(fakeManager());
      const a = await openSession(LEGACY_CEO_SESSION_KEY);
      const b = await openSession(LEGACY_CEO_SESSION_KEY);
      expect(a).toBe(b);
      expect(mockStaticOpen).toHaveBeenCalledTimes(1);
      expect(_getCacheSizeForTest()).toBe(1);
    });

    it('wraps SessionManager.open errors with context', async () => {
      mockStaticOpen.mockImplementation(() => {
        throw new Error('corrupt JSONL');
      });
      await expect(openSession('clawdao:employee:bad')).rejects.toThrow(
        /Failed to open session "clawdao:employee:bad"/,
      );
    });
  });

  describe('getSession / closeSession', () => {
    it('getSession returns undefined for uncached keys', () => {
      expect(getSession('clawdao:employee:nope')).toBeUndefined();
    });

    it('closeSession evicts from cache and getSession returns undefined afterwards', async () => {
      mockStaticOpen.mockReturnValue(fakeManager());
      await openSession('clawdao:employee:tmp');
      expect(_getCacheSizeForTest()).toBe(1);
      closeSession('clawdao:employee:tmp');
      expect(_getCacheSizeForTest()).toBe(0);
      expect(getSession('clawdao:employee:tmp')).toBeUndefined();
    });

    it('closeSession is a no-op for unknown keys', () => {
      expect(() => closeSession('never-opened')).not.toThrow();
    });
  });

  describe('read helpers', () => {
    it('readSessionEntries returns header + body in order', async () => {
      const header = { type: 'session', id: 's', timestamp: 't', cwd: 'c' };
      const body = [
        { type: 'message', id: 'a', parentId: null, timestamp: 't1' },
        { type: 'message', id: 'b', parentId: 'a', timestamp: 't2' },
      ];
      mockStaticOpen.mockReturnValue(fakeManager({ header, entries: body }));
      const out = await readSessionEntries('clawdao:employee:e');
      expect(out[0]).toBe(header);
      expect(out).toHaveLength(1 + body.length);
    });

    it('readSessionEntries returns just the body when header is null', async () => {
      const body = [{ type: 'message', id: 'a', parentId: null, timestamp: 't1' }];
      mockStaticOpen.mockReturnValue(fakeManager({ entries: body }));
      const out = await readSessionEntries('clawdao:employee:e');
      expect(out).toEqual(body);
    });

    it('readSessionMessages filters to message entries only', async () => {
      const entries = [
        { type: 'message', id: 'm1', parentId: null, timestamp: 't1' },
        { type: 'compaction', id: 'c1', parentId: 'm1', timestamp: 't2' },
        { type: 'message', id: 'm2', parentId: 'c1', timestamp: 't3' },
      ];
      mockStaticOpen.mockReturnValue(fakeManager({ entries }));
      const out = await readSessionMessages(LEGACY_CEO_SESSION_KEY);
      expect(out.map((e) => e.id)).toEqual(['m1', 'm2']);
    });

    it('readLatestEntry prefers the leaf, falling back to last body entry', async () => {
      const entries = [
        { type: 'message', id: 'm1', parentId: null, timestamp: 't1' },
        { type: 'message', id: 'm2', parentId: 'm1', timestamp: 't2' },
      ];
      const leaf = { type: 'compaction', id: 'c1', parentId: 'm2', timestamp: 't3' };
      mockStaticOpen.mockReturnValue(fakeManager({ entries, leaf }));
      const out = await readLatestEntry(LEGACY_CEO_SESSION_KEY);
      expect(out).toBe(leaf);
    });

    it('readLatestEntry returns undefined for an empty session', async () => {
      mockStaticOpen.mockReturnValue(fakeManager());
      const out = await readLatestEntry(LEGACY_CEO_SESSION_KEY);
      expect(out).toBeUndefined();
    });
  });
});
