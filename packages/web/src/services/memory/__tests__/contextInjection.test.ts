/**
 * services/memory/__tests__/contextInjection.test.ts — Layer 2.
 *
 * Locks getMemoryContext / appendMemoryContext / buildMemoryContext:
 *   - Empty / whitespace queries short-circuit
 *   - The init guard + scope context are set
 *   - Retrieval result is forwarded to the prompt fragment
 *   - Failures degrade to '' (never throw)
 *   - appendMemoryContext injects the fragment as a # Context section
 *   - buildMemoryContext returns {fragment, isEmpty}
 *
 * Mocks manager + retrieval; the integration sites (SessionPanel / CEO /
 * IM) each have their own 3-line call so a regression here is caught
 * before it propagates.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager, mockUnifiedRetrieve } = vi.hoisted(() => ({
  mockManager: {
    init: vi.fn(async () => {}),
    setScopeContext: vi.fn(),
  },
  mockUnifiedRetrieve: vi.fn(),
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));
vi.mock('../retrieval', () => ({
  unifiedRetrieve: (...args: unknown[]) => mockUnifiedRetrieve(...args),
}));

import { getMemoryContext, appendMemoryContext, buildMemoryContext } from '../contextInjection';

beforeEach(() => {
  mockManager.init.mockReset();
  mockManager.init.mockResolvedValue(undefined);
  mockManager.setScopeContext.mockReset();
  mockUnifiedRetrieve.mockReset();
});

describe('getMemoryContext — input validation', () => {
  it('returns empty string for empty query', async () => {
    expect(await getMemoryContext('', { agentId: 'a', sessionId: 's' })).toBe('');
  });

  it('returns empty string for whitespace-only query', async () => {
    expect(await getMemoryContext('   \n\t  ', { agentId: 'a', sessionId: 's' })).toBe('');
  });

  it('returns empty string when query is not a string', async () => {
    // Runtime guard against bad input — the type system would otherwise
    // reject `null` since query is `string`. The intentional bypass is
    // pointed-at here so future maintainers don't think it's a typo.
    expect(await getMemoryContext(null as unknown as string, { agentId: 'a', sessionId: 's' })).toBe('');
  });
});

describe('getMemoryContext — happy path', () => {
  it('returns the promptFragment from unifiedRetrieve', async () => {
    mockUnifiedRetrieve.mockResolvedValue({
      promptFragment: '# Context\n\n- fact: Project uses React 18',
      memories: [],
      episodes: [],
      kbChunks: [],
      debug: { ftsMs: 0, kbMs: 0, totalMs: 0, rawMemoryCount: 0, rawKbCount: 0 },
    });
    const out = await getMemoryContext('react', { agentId: 'a', sessionId: 's' });
    expect(out).toBe('# Context\n\n- fact: Project uses React 18');
  });

  it('initializes the manager and sets scope context before retrieving', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    await getMemoryContext('q', { agentId: 'alice', sessionId: 'sess-1', knowledgeBaseIds: ['kb-1'] });
    expect(mockManager.init).toHaveBeenCalledTimes(1);
    expect(mockManager.setScopeContext).toHaveBeenCalledWith({
      agentId: 'alice',
      sessionId: 'sess-1',
    });
  });

  it('forwards knowledgeBaseIds to the retrieval context', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    await getMemoryContext('q', { agentId: 'a', sessionId: 's', knowledgeBaseIds: ['kb-a', 'kb-b'] });
    expect(mockUnifiedRetrieve).toHaveBeenCalledWith(
      'q',
      { agentId: 'a', sessionId: 's', knowledgeBaseIds: ['kb-a', 'kb-b'], source: 'context-injection' },
      expect.objectContaining({}),
    );
  });

  it('v1.0.28: caller-provided source label passes through to retrieval', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    await getMemoryContext('q', { agentId: 'a', sessionId: 's', source: 'session' });
    const ctx = mockUnifiedRetrieve.mock.calls[0][1] as { source?: string };
    expect(ctx.source).toBe('session');
  });

  it('defaults knowledgeBaseIds to [] when not provided', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    await getMemoryContext('q', { agentId: 'a', sessionId: 's' });
    const ctx = mockUnifiedRetrieve.mock.calls[0][1] as { knowledgeBaseIds: string[] };
    expect(ctx.knowledgeBaseIds).toEqual([]);
  });

  it('passes budget overrides through to unifiedRetrieve', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    await getMemoryContext('q', {
      agentId: 'a',
      sessionId: 's',
      maxChars: 1000,
      maxMemories: 5,
      maxKBChunks: 2,
    });
    const budget = mockUnifiedRetrieve.mock.calls[0][2];
    expect(budget).toEqual({ maxChars: 1000, maxMemories: 5, maxKBChunks: 2 });
  });
});

describe('getMemoryContext — failure handling', () => {
  it('returns empty string when manager.init throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockManager.init.mockRejectedValue(new Error('db down'));
    const out = await getMemoryContext('q', { agentId: 'a', sessionId: 's' });
    expect(out).toBe('');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('returns empty string when unifiedRetrieve throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockUnifiedRetrieve.mockRejectedValue(new Error('retrieval exploded'));
    const out = await getMemoryContext('q', { agentId: 'a', sessionId: 's' });
    expect(out).toBe('');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('appendMemoryContext', () => {
  it('returns basePrompt unchanged when context is empty', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    const out = await appendMemoryContext('You are helpful.', 'q', { agentId: 'a', sessionId: 's' });
    expect(out).toBe('You are helpful.');
  });

  it('appends the context fragment after a blank line', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '- fact: X' });
    const out = await appendMemoryContext('You are helpful.', 'q', { agentId: 'a', sessionId: 's' });
    expect(out).toBe('You are helpful.\n\n- fact: X');
  });
});

describe('buildMemoryContext', () => {
  it('returns {fragment, isEmpty: true} when nothing was retrieved', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '' });
    const out = await buildMemoryContext('q', { agentId: 'a', sessionId: 's' });
    expect(out).toEqual({ fragment: '', isEmpty: true });
  });

  it('returns {fragment, isEmpty: false} when a fragment is produced', async () => {
    mockUnifiedRetrieve.mockResolvedValue({ promptFragment: '# Context\nstuff' });
    const out = await buildMemoryContext('q', { agentId: 'a', sessionId: 's' });
    expect(out.fragment).toBe('# Context\nstuff');
    expect(out.isEmpty).toBe(false);
  });
});
