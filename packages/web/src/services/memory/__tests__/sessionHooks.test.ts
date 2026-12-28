/**
 * services/memory/__tests__/sessionHooks.test.ts — Layer 2.
 *
 * Locks the three lifecycle hooks: onSessionStart (sets scope + ensures
 * scratchpad + writes SESSION_META), onSessionEnd (full extraction),
 * onTopicChange (quick rules only, never LLM).
 *
 * Mocks: memoryManager, memoryStorage, scriptRunner (via extractFromSession).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager, mockStorage, mockScriptRunner, mockKbBridge } = vi.hoisted(() => ({
  mockKbBridge: {
    linkMemoryToMatchingKb: vi.fn(async () => []),
  },
  mockManager: {
    init: vi.fn(async () => {}),
    setScopeContext: vi.fn(),
    clearScopeContext: vi.fn(),
    isInitialized: vi.fn(() => true),
    add: vi.fn(async (input: { type: string; content: string; subject?: string }) => ({
      id: 'mem-' + Math.random().toString(36).slice(2, 8),
      type: input.type,
      content: input.content,
      subject: input.subject,
    })),
    getScratchpad: vi.fn(async () => null),
    updateScratchpad: vi.fn(async (patch: Record<string, unknown>, scope: string, scopeOwner: string | null) => ({
      id: 'scratch-y',
      scope,
      scopeOwner,
      content: (patch.content as string) ?? '',
      activeProjects: [],
      currentFocus: '',
      openQuestions: [],
      nextSteps: [],
      updatedAt: new Date().toISOString(),
    })),
  },
  mockStorage: {
    enqueueExtraction: vi.fn(async () => {}),
    listAllEpisodes: vi.fn(async () => []),
    upsertEpisode: vi.fn(async () => {}),
    getScratchpad: vi.fn(async () => null),
    upsertScratchpad: vi.fn(async () => {}),
  },
  mockScriptRunner: { run: vi.fn() },
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));
vi.mock('../storage', () => ({ memoryStorage: mockStorage }));
vi.mock('../../scriptRunner', () => ({ scriptRunner: mockScriptRunner }));
vi.mock('../kbBridge', () => mockKbBridge);

import { onSessionStart, onSessionEnd, onTopicChange } from '../sessionHooks';

beforeEach(() => {
  for (const m of [mockManager, mockStorage, mockScriptRunner, mockKbBridge]) {
    for (const fn of Object.values(m)) {
      if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
    }
  }
  // Default: LLM succeeds with nothing extracted
  mockScriptRunner.run.mockResolvedValue({ success: true, data: { extracted: [], episode: null, scratchpad: null }, durationMs: 1 });
});

describe('onSessionStart', () => {
  it('sets scope context to { sessionId, agentId }', async () => {
    await onSessionStart({ sessionId: 'sess-1', agentId: 'alice', title: 'planning' });
    expect(mockManager.setScopeContext).toHaveBeenCalledWith({
      agentId: 'alice',
      sessionId: 'sess-1',
    });
  });

  it('always creates a SESSION_META memory so downstream grounding works', async () => {
    await onSessionStart({ sessionId: 'sess-1', agentId: null, title: 'My session' });
    expect(mockManager.add).toHaveBeenCalledTimes(1);
    const m = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(m.type).toBe('session_meta');
    expect(m.scope).toBe('session');
    expect(m.scopeOwner).toBe('sess-1');
    expect(m.content).toContain('My session');
  });

  it('initializes the manager before any other operation', async () => {
    await onSessionStart({ sessionId: 'sess-1' });
    expect(mockManager.init).toHaveBeenCalledTimes(1);
  });

  it('ensures a session scratchpad exists (idempotent)', async () => {
    mockStorage.getScratchpad.mockResolvedValue({
      id: 'existing', scope: 'session', scopeOwner: 'sess-1',
      content: '', activeProjects: [], currentFocus: '',
      openQuestions: [], nextSteps: [], updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await onSessionStart({ sessionId: 'sess-1' });
    // existing found → no updateScratchpad call
    expect(mockManager.updateScratchpad).not.toHaveBeenCalled();
  });

  it('creates a fresh scratchpad when none exists', async () => {
    mockStorage.getScratchpad.mockResolvedValue(null);
    await onSessionStart({ sessionId: 'sess-1' });
    // sessionHooks calls memoryManager.updateScratchpad (the manager wraps
    // the storage.upsertScratchpad), so the high-level manager is what
    // we observe at this layer.
    expect(mockManager.updateScratchpad).toHaveBeenCalledTimes(1);
    expect(mockManager.updateScratchpad.mock.calls[0][1]).toBe('session');
    expect(mockManager.updateScratchpad.mock.calls[0][2]).toBe('sess-1');
  });
});

describe('onSessionEnd', () => {
  it('runs full extraction (quick + LLM)', async () => {
    const result = await onSessionEnd(
      { sessionId: 'sess-1', agentId: 'alice', title: 't' },
      [
        { role: 'user', content: '我喜欢简洁的回答' },
        { role: 'user', content: '项目使用 React' },
      ],
    );
    expect(result).not.toBeNull();
    expect(mockScriptRunner.run).toHaveBeenCalledTimes(1);
    expect(result!.savedMemories.length).toBeGreaterThanOrEqual(2);
  });

  it('links extracted memories to bound KBs (reference direction)', async () => {
    const result = await onSessionEnd(
      { sessionId: 'sess-1', knowledgeBaseIds: ['kb-1', 'kb-2'] },
      [
        { role: 'user', content: '我喜欢简洁的回答' },
        { role: 'user', content: '项目使用 React' },
      ],
    );
    expect(result).not.toBeNull();
    expect(mockKbBridge.linkMemoryToMatchingKb).toHaveBeenCalled();
    const [memory, kbIds] = (mockKbBridge.linkMemoryToMatchingKb as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(kbIds).toEqual(['kb-1', 'kb-2']);
    expect(memory.id).toBeTruthy();
  });

  it('skips the KB bridge entirely when the session has no KB binding', async () => {
    await onSessionEnd({ sessionId: 'sess-1' }, [
      { role: 'user', content: '项目使用 React' },
    ]);
    expect(mockKbBridge.linkMemoryToMatchingKb).not.toHaveBeenCalled();
  });

  it('enqueues the session for the daily consolidator even when extraction fails', async () => {
    mockScriptRunner.run.mockResolvedValue({ success: false, error: 'offline', durationMs: 0 });
    await onSessionEnd({ sessionId: 'sess-1', agentId: 'alice', title: 't' }, [
      { role: 'user', content: 'hi' },
    ]);
    expect(mockStorage.enqueueExtraction).toHaveBeenCalledWith('sess-1', expect.any(Number));
  });

  it('clears scope context after the run (success path)', async () => {
    await onSessionEnd({ sessionId: 'sess-1', title: 't' }, [
      { role: 'user', content: '记住了' },
    ]);
    expect(mockManager.clearScopeContext).toHaveBeenCalled();
  });

  it('clears scope context even when the extractor throws', async () => {
    mockScriptRunner.run.mockRejectedValue(new Error('gateway crashed'));
    await onSessionEnd({ sessionId: 'sess-1', title: 't' }, [
      { role: 'user', content: '记住了' },
    ]);
    expect(mockManager.clearScopeContext).toHaveBeenCalled();
  });

  it('returns null when there are no messages', async () => {
    const result = await onSessionEnd({ sessionId: 'sess-1' }, []);
    expect(result).toBeNull();
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
  });
});

describe('onTopicChange', () => {
  it('runs only quick rules, never LLM (cheap + LLM-free)', async () => {
    // Use realistic-length content so the regex patterns' character-class
    // constraints (e.g. 2-80 chars after the verb) all match.
    const n = await onTopicChange(
      { sessionId: 'sess-1', agentId: 'alice' },
      [
        { role: 'user', content: '我喜欢简洁的答案' },
        { role: 'user', content: '项目使用 React' },
      ],
    );
    expect(n).toBeGreaterThanOrEqual(2);
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
    // Every saved memory was added via manager.add, not via the LLM stage.
    expect(mockManager.add).toHaveBeenCalled();
  });

  it('returns 0 when last messages have no extractable facts', async () => {
    const n = await onTopicChange({ sessionId: 'sess-1' }, [
      { role: 'user', content: '你好' },
      { role: 'user', content: '再见' },
    ]);
    expect(n).toBe(0);
  });
});
