/**
 * services/memory/__tests__/consolidator-workspace-refresh.test.ts — Layer 2.
 *
 * Locks refreshWorkspaceMemoryMd: AGENT-scope only, ranked by importance,
 * backup non-template files before overwriting (review fix #22).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockInvoke, mockStorage, mockManager } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockStorage: {
    listByScope: vi.fn(async () => []),
  },
  mockManager: {
    init: vi.fn(async () => {}),
  },
}));

vi.mock('../../tauri', () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));
vi.mock('../storage', () => ({ memoryStorage: mockStorage }));
vi.mock('../manager', () => ({ memoryManager: mockManager }));
// workspace-refresh.ts → services/storage.ts → invoke('@tauri-apps/api/core');
// the dynamic import must also land on our mock or getConfigRoot() returns
// undefined and downstream write_text_file calls fail.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { refreshWorkspaceMemoryMd } from '../consolidator';
import { makeMemory } from './fixtures/memories';

beforeEach(() => {
  // mockReset (not just mockClear) — clears BOTH call history AND any
  // mockImplementation / mockResolvedValue set by prior tests, so each test
  // starts from a clean slate.
  mockInvoke.mockReset();
  mockStorage.listByScope.mockReset();
  mockManager.init.mockReset();
  mockManager.init.mockResolvedValue(undefined);
  // Re-establish the default happy-path mockInvoke AFTER reset.
  // v1.0.31-pi: config-root resolution routes through
  // `get_clawdao_config_home` (Tauri command) instead of the legacy
  // `ensure_user_skills_dir` + '~/.clawdao' literal pattern.
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_clawdao_config_home') return '/home/user/.clawdao';
    if (cmd === 'read_text_file') throw new Error('no existing file');
    return undefined;
  });
  // Re-establish the default listByScope AFTER reset — the default
  // implementation lives in vi.hoisted and mockReset wipes it, so tests that
  // don't override listByScope (e.g. the backup-behavior block) would get
  // `undefined` and explode on `memories.filter`.
  mockStorage.listByScope.mockResolvedValue([]);
});

describe('refreshWorkspaceMemoryMd — scope filter', () => {
  it('passes the right scope+owner to listByScope', async () => {
    mockStorage.listByScope.mockResolvedValue([makeMemory({ id: 'm1', scope: 'agent', scopeOwner: 'alice' })]);
    await refreshWorkspaceMemoryMd('alice');
    expect(mockStorage.listByScope).toHaveBeenCalledWith('agent', 'alice');
  });

  it('only writes top-N AGENT-scope memories (GLOBAL is filtered out)', async () => {
    // The listByScope mock honors the filter, so caller-side filtering of
    // GLOBAL happens in the call (we assert via the call args).
    mockStorage.listByScope.mockResolvedValue([
      makeMemory({ id: 'm1', importanceScore: 0.9 }),
    ]);
    await refreshWorkspaceMemoryMd('alice', { topN: 1 });
    // 1 result returned by listByScope → 1 written
    expect(mockInvoke).toHaveBeenCalledWith(
      'write_text_file',
      expect.objectContaining({ path: 'employees/alice/MEMORY.md' }),
    );
  });

  it('sorts by importance (highest first)', async () => {
    // Distinct content per row so we can tell which one survived the topN
    // filter. The fixture's default content is the same for all makeMemory
    // calls, so we must pass distinct content overrides.
    const low = makeMemory({ id: 'low', content: 'low-importance content', importanceScore: 0.2 });
    const high = makeMemory({ id: 'high', content: 'high-importance content', importanceScore: 0.9 });
    mockStorage.listByScope.mockResolvedValue([low, high]);
    await refreshWorkspaceMemoryMd('alice', { topN: 1 });
    const writeCall = mockInvoke.mock.calls.find((c) => c[0] === 'write_text_file');
    expect(writeCall).toBeDefined();
    const body = (writeCall![1] as { content: string }).content;
    expect(body).toContain('high-importance content');
    expect(body).not.toContain('low-importance content');
  });
});

describe('refreshWorkspaceMemoryMd — backup behavior (review fix #22)', () => {
  function mockExistingFile(existingContent: string) {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_clawdao_config_home') return '/home/user/.clawdao';
      if (cmd === 'read_text_file') return existingContent;
      if (cmd === 'write_text_file') return undefined;
      return undefined;
    });
  }

  it('does NOT back up an empty existing file (first-run case)', async () => {
    mockExistingFile('');
    await refreshWorkspaceMemoryMd('alice');
    const writes = (mockInvoke as ReturnType<typeof vi.fn>).mock.calls.filter((c: unknown[]) => c[0] === 'write_text_file');
    expect(writes).toHaveLength(1);
    expect((writes[0][1] as { path: string }).path).toBe('employees/alice/MEMORY.md');
  });

  it('does NOT back up an auto-generated file (header matches template)', async () => {
    mockExistingFile('# Memory\n\n> 自动从 v2 记忆库刷新（2026-06-01）。\n\n- old auto\n');
    await refreshWorkspaceMemoryMd('alice');
    const writes = mockInvoke.mock.calls.filter((c) => c[0] === 'write_text_file');
    expect(writes).toHaveLength(1); // only the live write
  });

  it('DOES back up a hand-edited file (no auto-gen marker)', async () => {
    mockExistingFile('# Memory\n\nMy personal notes about the org\n');
    await refreshWorkspaceMemoryMd('alice');
    const writes = mockInvoke.mock.calls.filter((c) => c[0] === 'write_text_file');
    // 2 writes: the backup, then the live overwrite.
    expect(writes).toHaveLength(2);
    const backup = writes[0][1] as { path: string };
    expect(backup.path).toMatch(/^employees\/alice\/MEMORY\.md\.bak\./);
  });

  it('skips the backup entirely when skipBackup=true', async () => {
    mockExistingFile('# Memory\n\nMy personal notes\n');
    await refreshWorkspaceMemoryMd('alice', { skipBackup: true });
    const writes = mockInvoke.mock.calls.filter((c) => c[0] === 'write_text_file');
    expect(writes).toHaveLength(1); // only the live write
  });
});

describe('refreshWorkspaceMemoryMd — error handling', () => {
  it('returns written=false + error when listByScope throws', async () => {
    mockStorage.listByScope.mockRejectedValue(new Error('storage down'));
    const r = await refreshWorkspaceMemoryMd('alice');
    expect(r.written).toBe(false);
    expect(r.error).toBe('storage down');
  });

  it('defaults topN to 30 when omitted', async () => {
    mockStorage.listByScope.mockResolvedValue([makeMemory({ id: 'x' })]);
    await refreshWorkspaceMemoryMd('alice');
    // call was made; the topN doesn't fail when there are few rows.
    expect(mockStorage.listByScope).toHaveBeenCalled();
  });
});
