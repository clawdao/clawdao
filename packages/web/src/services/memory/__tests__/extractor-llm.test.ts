/**
 * services/memory/__tests__/extractor-llm.test.ts — Layer 2.
 *
 * Locks the LLM orchestrator: combines quick + LLM, dedup, episode +
 * scratchpad writes, failure semantics.
 *
 * Mocks scriptRunner (the only external dep) + memoryManager (the writer).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockScriptRunner, mockMemoryManager, mockMemoryStorage } = vi.hoisted(() => ({
  mockScriptRunner: { run: vi.fn() },
  mockMemoryManager: {
    init: vi.fn(async () => {}),
    add: vi.fn(async (input: unknown) => {
      const i = input as { type: string; content: string };
      return {
        id: 'mem-' + Math.random().toString(36).slice(2, 8),
        type: i.type,
        content: i.content,
      };
    }),
    updateScratchpad: vi.fn(async (patch: Record<string, unknown>, scope: string, scopeOwner: string | null) => ({
      id: 'scratch-x',
      scope,
      scopeOwner,
      content: (patch.content as string | undefined) ?? '',
      activeProjects: patch.activeProjects ?? [],
      currentFocus: (patch.currentFocus as string | undefined) ?? '',
      openQuestions: patch.openQuestions ?? [],
      nextSteps: patch.nextSteps ?? [],
      updatedAt: new Date().toISOString(),
    })),
  },
  mockMemoryStorage: {
    upsertEpisode: vi.fn(async () => {}),
  },
}));

vi.mock('../../scriptRunner', () => ({ scriptRunner: mockScriptRunner }));
vi.mock('../manager', () => ({ memoryManager: mockMemoryManager }));
vi.mock('../storage', () => ({ memoryStorage: mockMemoryStorage }));

import { extractFromSession } from '../extractor/llm';

beforeEach(() => {
  for (const m of [mockScriptRunner, mockMemoryManager, mockMemoryStorage]) {
    for (const fn of Object.values(m)) {
      if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
    }
  }
});

const sampleMessages = [
  { role: 'user' as const, content: '我喜欢简洁的回答' },
  { role: 'assistant' as const, content: '好的，记住了。' },
  { role: 'user' as const, content: '项目使用 React' },
];

describe('extractFromSession — quick + LLM merge', () => {
  it('saves quick-rule facts when LLM extraction is disabled', async () => {
    const result = await extractFromSession({
      sessionId: 'sess-1',
      messages: sampleMessages,
      scope: 'global',
      useLLM: false,
    });
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
    expect(result.quickCount).toBeGreaterThanOrEqual(2); // preference + tooling
    expect(result.llmCount).toBe(0);
    expect(result.llmError).toBeUndefined();
    expect(result.savedMemories.length).toBeGreaterThanOrEqual(2);
  });

  it('calls scriptRunner with the expected payload when LLM is enabled', async () => {
    mockScriptRunner.run.mockResolvedValue({ success: true, data: { extracted: [], episode: null, scratchpad: null }, durationMs: 1 });
    await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', scopeOwner: null, useLLM: true,
    });
    expect(mockScriptRunner.run).toHaveBeenCalledTimes(1);
    const [name, payload] = mockScriptRunner.run.mock.calls[0];
    expect(name).toBe('memory-extract');
    expect(payload.messages).toEqual(sampleMessages);
    expect(payload.quickMemories).toBeInstanceOf(Array);
    expect(payload.quickMemories.length).toBeGreaterThanOrEqual(2);
  });

  it('saves both quick + LLM memories in a single call', async () => {
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        extracted: [
          { type: 'skill', content: 'LLM 推断的能力', subject: 'alice', predicate: 'can-do', confidence: 0.8, importanceScore: 0.6 },
        ],
        episode: null,
        scratchpad: null,
      },
    });
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.quickCount).toBeGreaterThanOrEqual(2);
    expect(result.llmCount).toBe(1);
    // saved = quick + LLM (dedup'd by manager.add — here they have different subject/predicate)
    expect(result.savedMemories.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps quick memories even when the LLM step fails', async () => {
    mockScriptRunner.run.mockResolvedValue({ success: false, error: 'gateway offline', durationMs: 0 });
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.llmError).toContain('gateway offline');
    expect(result.savedMemories.length).toBeGreaterThanOrEqual(2);
    expect(result.llmCount).toBe(0);
  });
});

describe('extractFromSession — episode + scratchpad', () => {
  it('persists an episode when the LLM produces one', async () => {
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        extracted: [],
        episode: { goal: 'discuss memory', outcome: 'success', summary: 'covered 6 phases' },
        scratchpad: null,
      },
    });
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.episode).not.toBeNull();
    expect(result.episode?.sessionId).toBe('sess-1');
    expect(result.episode?.summary).toBe('covered 6 phases');
    expect(mockMemoryStorage.upsertEpisode).toHaveBeenCalledTimes(1);
  });

  it('updates the scratchpad when the LLM produces one', async () => {
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        extracted: [],
        episode: null,
        scratchpad: { currentFocus: 'wiring up the cron', nextSteps: ['commit', 'test'] },
      },
    });
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.scratchpad).not.toBeNull();
    expect(result.scratchpad?.currentFocus).toBe('wiring up the cron');
  });

  it('does not crash when both episode and scratchpad are null', async () => {
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: { extracted: [], episode: null, scratchpad: null },
    });
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.episode).toBeNull();
    expect(result.scratchpad).toBeNull();
  });
});

describe('extractFromSession — never throws', () => {
  it('returns an error report instead of throwing when the script result has no data', async () => {
    mockScriptRunner.run.mockResolvedValue({ success: true, durationMs: 1 }); // data is undefined
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.llmError).toBeDefined();
    expect(result.savedMemories.length).toBeGreaterThanOrEqual(2); // quick-only
  });

  it('skips LLM entirely on empty messages', async () => {
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: [], scope: 'global',
    });
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
    expect(result.savedMemories).toEqual([]);
    expect(result.quickCount).toBe(0);
  });

  it('per-memory manager.add failures are non-fatal', async () => {
    let n = 0;
    (mockMemoryManager.add as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      n++;
      if (n % 2 === 0) throw new Error('storage blip');
      return { id: 'mem-x', type: 'fact', content: '' };
    });
    mockScriptRunner.run.mockResolvedValue({ success: true, data: { extracted: [], episode: null, scratchpad: null }, durationMs: 1 });
    // Should not throw even though every other add fails.
    const result = await extractFromSession({
      sessionId: 'sess-1', messages: sampleMessages, scope: 'global', useLLM: true,
    });
    expect(result.savedMemories.length).toBeGreaterThan(0);
  });
});
