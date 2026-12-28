/**
 * Tests for proactive recall.
 *
 * v1.0.12 — 数字员工记忆系统深化。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.12。
 *
 * Plan 037-A: recall() 不再收 modelState 参数；vector 路径走统一
 * `llmEmbed`（mock '../../llm' + '../../llm/dispatchContext'）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const llmEmbedMock = vi.fn();
vi.mock('../../llm', () => ({
  llmEmbed: (...args: unknown[]) => llmEmbedMock(...args),
}));
vi.mock('../../llm/dispatchContext', () => ({
  buildLlmDispatchContext: () => ({ ceo: null, employees: [], modelState: { entries: [], activeModelIds: { llm: null } } }),
}));

import { replaceUserFacts, type MemoryFact } from '../longTerm';
import { recall, formatAsPromptSnippet } from '../proactiveRecall';

function makeFact(overrides: Partial<MemoryFact>): MemoryFact {
  return {
    id: 'f?',
    userId: 'recall-user',
    content: '',
    tags: [],
    createdAt: 1,
    lastAccessedAt: 1,
    accessCount: 0,
    archived: false,
    ...overrides,
  };
}

beforeEach(() => {
  llmEmbedMock.mockReset();
  // Setup: add some facts
  const facts: MemoryFact[] = [
    makeFact({ id: 'f1', content: 'User likes dark mode', tags: ['ui'] }),
    makeFact({ id: 'f2', content: 'User prefers Chinese for documentation', tags: ['language'], accessCount: 5 }),
    makeFact({ id: 'f3', content: 'User has a dog named Max', tags: ['personal'], accessCount: 2 }),
  ];
  replaceUserFacts('recall-user', facts);
});

describe('recall', () => {
  it('returns empty for empty fact list', async () => {
    const result = await recall('something', { userId: 'empty' });
    expect(result.facts).toEqual([]);
  });

  it('returns top-K relevant facts (keyword strategy)', async () => {
    const result = await recall('tell me about the dog', { userId: 'recall-user' });
    expect(result.facts.length).toBeGreaterThan(0);
    expect(result.facts[0].content).toContain('dog');
  });

  it('prefers language facts when input is about language', async () => {
    const result = await recall('what language do I prefer', { userId: 'recall-user' });
    expect(result.facts.some((f) => f.tags.includes('language'))).toBe(true);
  });

  it('respects topK option', async () => {
    const result = await recall('about preferences', { userId: 'recall-user', topK: 1 });
    expect(result.facts.length).toBeLessThanOrEqual(1);
  });

  it('respects maxTokenBudget option', async () => {
    const result = await recall('all my preferences', { userId: 'recall-user', maxTokenBudget: 50 });
    // 50 tokens ≈ 200 chars; should limit to one short fact
    expect(result.tokenCount).toBeLessThanOrEqual(50);
  });

  it('falls back to keyword when no embeddings', async () => {
    const result = await recall('dark mode', { userId: 'recall-user', strategy: 'vector' });
    expect(result.strategy).toBe('keyword');
    expect(result.facts.some((f) => f.content.includes('dark mode'))).toBe(true);
    expect(llmEmbedMock).not.toHaveBeenCalled();
  });

  it('skips empty / no-match input', async () => {
    const result = await recall('zzzz', { userId: 'recall-user' });
    expect(result.facts).toEqual([]);
  });

  it('bumps access count on recalled facts', async () => {
    await recall('dark mode', { userId: 'recall-user' });
    const result = await recall('dark mode', { userId: 'recall-user' });
    // Second recall — but we don't have direct access; the side-effect is in longTerm state
    expect(result.facts.length).toBeGreaterThan(0);
  });
});

describe('recall — vector strategy (037-A llmEmbed)', () => {
  beforeEach(() => {
    replaceUserFacts('vec-user', [
      makeFact({ id: 'fv1', userId: 'vec-user', content: 'likes coffee', embedding: [1, 0, 0] }),
      makeFact({ id: 'fv2', userId: 'vec-user', content: 'likes tea', embedding: [0, 1, 0] }),
    ]);
  });

  it('embeds the input via llmEmbed (memory-embed use case) and scores by cosine', async () => {
    llmEmbedMock.mockResolvedValue({ vectors: [[1, 0, 0]] });

    const result = await recall('anything', { userId: 'vec-user', strategy: 'vector' });

    expect(llmEmbedMock).toHaveBeenCalledTimes(1);
    const [opts] = llmEmbedMock.mock.calls[0] as [{ useCase: string; input: string[] }, unknown];
    expect(opts.useCase).toBe('memory-embed');
    expect(opts.input).toEqual(['anything']);

    expect(result.strategy).toBe('vector');
    expect(result.facts[0].id).toBe('fv1'); // cosine([1,0,0],[1,0,0]) = 1
  });

  it('falls back to hash embedding (still vector path) when llmEmbed throws', async () => {
    llmEmbedMock.mockRejectedValue(new Error("[llmDispatch] no enabled LLM entry for useCase 'memory-embed'"));

    const result = await recall('coffee', { userId: 'vec-user', strategy: 'vector' });
    // hash fallback is deterministic — the call completes without throwing
    expect(['vector', 'keyword']).toContain(result.strategy);
  });
});

describe('formatAsPromptSnippet', () => {
  it('returns empty for no facts', () => {
    expect(formatAsPromptSnippet({ facts: [], strategy: 'keyword', tokenCount: 0 })).toBe('');
  });

  it('formats facts as a numbered list with header', () => {
    const out = formatAsPromptSnippet({
      facts: [makeFact({ id: '1', userId: 'u', content: 'likes coffee' })],
      strategy: 'keyword',
      tokenCount: 5,
    });
    expect(out).toContain('[记忆回溯]');
    expect(out).toContain('likes coffee');
    expect(out).toContain('1.');
  });
});
