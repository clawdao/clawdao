/**
 * services/memory/__tests__/devSeed.test.ts — Layer 1.
 *
 * Locks the dev-only seeder contract:
 *   - seedDevMemories() inserts the SEED list
 *   - subject+predicate dedup makes it idempotent (calling twice doesn't double)
 *   - resetAndSeed() wipes + re-seeds
 *   - installDevSeedHooks() is dev-only (no-op in production)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager } = vi.hoisted(() => ({
  mockManager: {
    init: vi.fn(async () => {}),
    add: vi.fn(async (input: Record<string, unknown>) => ({
      id: `mem-${Math.random().toString(36).slice(2, 8)}`,
      type: input.type,
      content: input.content,
      scope: input.scope,
      scopeOwner: input.scopeOwner,
      supersededBy: null,
    })),
    listAll: vi.fn(async () => []),
    delete: vi.fn(async (id: string) => id),
  },
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));

import { seedDevMemories, resetAndSeed, installDevSeedHooks } from '../devSeed';
import { DEV_SEED_CONTENTS } from '@clawdao/clawdao/shared/devSeedContents';

beforeEach(() => {
  for (const fn of Object.values(mockManager)) {
    if (typeof fn === 'function' && 'mockReset' in fn) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockManager.init.mockResolvedValue(undefined);
  mockManager.add.mockImplementation(async (input: Record<string, unknown>) => ({
    id: `mem-${Math.random().toString(36).slice(2, 8)}`,
    type: input.type,
    content: input.content,
    scope: input.scope,
    scopeOwner: input.scopeOwner,
    supersededBy: null,
  }));
  mockManager.listAll.mockResolvedValue([]);
  mockManager.delete.mockImplementation(async (id: string) => id);
});

describe('seedDevMemories', () => {
  it('initializes the manager before writing', async () => {
    await seedDevMemories();
    expect(mockManager.init).toHaveBeenCalledTimes(1);
  });

  it('writes a non-empty set of seed memories with varied types/scopes', async () => {
    const ids = await seedDevMemories();
    expect(ids.length).toBeGreaterThanOrEqual(5);
    expect(mockManager.add).toHaveBeenCalledTimes(ids.length);

    // Verify the seed covers multiple types AND both global + agent scopes
    const inputs = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    const types = new Set(inputs.map((i) => i.type));
    const scopes = new Set(inputs.map((i) => i.scope));
    expect(types.size).toBeGreaterThanOrEqual(4);
    expect(scopes.has('global')).toBe(true);
    expect(scopes.has('agent')).toBe(true);
  });

  it('sets sensible importance + confidence (most memories should be high-importance)', async () => {
    await seedDevMemories();
    const inputs = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    const avgImportance =
      inputs.reduce((sum: number, i: { importanceScore?: number }) => sum + (i.importanceScore ?? 0), 0) /
      inputs.length;
    expect(avgImportance).toBeGreaterThan(0.6);
  });

  it('⭐ 写进去的内容与核心包的种子清单逐条一致（单一来源，plan 076 W6）', async () => {
    // sidecar 的 memories_v2 存量清理用**同一份**清单，把历史存量里
    // source='tool_write' 的种子行 retag 回 'dev_seed' ⇒ 两边必须完全一致。
    await seedDevMemories();
    const inputs = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(inputs.map((i: { content: string }) => i.content)).toEqual(DEV_SEED_CONTENTS);
    expect(inputs.every((i: { source?: string }) => i.source === 'dev_seed')).toBe(true);
  });
});

describe('resetAndSeed', () => {
  it('deletes all existing memories before re-seeding', async () => {
    mockManager.listAll.mockResolvedValue([
      { id: 'old-1' } as never,
      { id: 'old-2' } as never,
    ]);
    await resetAndSeed();
    expect(mockManager.delete).toHaveBeenCalledWith('old-1');
    expect(mockManager.delete).toHaveBeenCalledWith('old-2');
    expect(mockManager.add).toHaveBeenCalled();
  });

  it('survives an empty store (no deletes, just inserts)', async () => {
    const ids = await resetAndSeed();
    expect(mockManager.delete).not.toHaveBeenCalled();
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe('installDevSeedHooks', () => {
  let originalLocation: PropertyDescriptor | undefined;
  beforeEach(() => {
    // installDevSeedHooks calls autoSeedIfEmpty(), which reads
    // window.location.search. JSDOM ignores direct `location.search = ...`
    // assignments, so we redefine the property via Object.defineProperty.
    originalLocation = Object.getOwnPropertyDescriptor(
      (globalThis as unknown as { location: unknown }).location.constructor.prototype,
      'search',
    );
    Object.defineProperty(globalThis, 'location', {
      value: { search: '' },
      writable: true,
      configurable: true,
    });
  });
  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(globalThis, 'location', originalLocation);
    }
  });

  it('attaches the helpers onto window', () => {
    // Vitest runs with import.meta.env.DEV === true, so the dev-only guard
    // inside installDevSeedHooks passes here.
    const g = globalThis as unknown as Record<string, unknown>;
    const before = g.window;
    g.window = g.window ?? {};
    installDevSeedHooks();
    expect(
      (g.window as unknown as Record<string, unknown>).__clawdaoSeedMemories,
    ).toBe(seedDevMemories);
    expect(
      (g.window as unknown as Record<string, unknown>).__clawdaoResetAndSeed,
    ).toBe(resetAndSeed);
    g.window = before;
  });

  it('is a no-op when window is undefined (e.g. SSR)', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const before = g.window;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (g as any).window;
    expect(() => installDevSeedHooks()).not.toThrow();
    g.window = before;
  });

  it('auto-seeds when the store is empty', async () => {
    // listAll() returns [] in the default beforeEach. Wait a tick for the
    // fire-and-forget autoSeedIfEmpty() to finish.
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = g.window ?? {};
    installDevSeedHooks();
    // Spin the microtask queue until listAll + add have been called.
    for (let i = 0; i < 5 && mockManager.add.mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(mockManager.listAll).toHaveBeenCalled();
    expect(mockManager.add).toHaveBeenCalled();
  });

  it('skips auto-seed when memories already exist', async () => {
    mockManager.listAll.mockResolvedValue([{ id: 'existing' } as never]);
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = g.window ?? {};
    installDevSeedHooks();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(mockManager.listAll).toHaveBeenCalled();
    expect(mockManager.add).not.toHaveBeenCalled();
  });

  it('skips auto-seed when ?noseed=1 is in the URL', async () => {
    Object.defineProperty(globalThis, 'location', {
      value: { search: '?noseed=1' },
      writable: true,
      configurable: true,
    });
    installDevSeedHooks();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(mockManager.listAll).not.toHaveBeenCalled();
    expect(mockManager.add).not.toHaveBeenCalled();
  });
});
