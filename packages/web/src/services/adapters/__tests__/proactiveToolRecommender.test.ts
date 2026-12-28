/**
 * Tests for ProactiveToolRecommender.
 *
 * v1.0.11 — 数字员工主动工具调用。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.11。
 *
 * Plan 037-A: LlmProactiveToolRecommender 的 LLM 调用走统一 dispatch
 * （mock '../../llm' + '../../llm/dispatchContext'），不再手写 fetch mock。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCompleteMock = vi.fn();
vi.mock('../../llm', () => ({
  llmComplete: (...args: unknown[]) => llmCompleteMock(...args),
}));
vi.mock('../../llm/dispatchContext', () => ({
  buildLlmDispatchContext: () => ({ ceo: null, employees: [], modelState: { entries: [], activeModelIds: { llm: null } } }),
}));

import { KeywordProactiveToolRecommender, LlmProactiveToolRecommender } from '../proactiveToolRecommender';
import type { ToolCallContext, ToolDefinition } from '../toolCallContext';

const tools: ToolDefinition[] = [
  { name: 'web-search', description: 'Search the web for current information' },
  { name: 'github-automation', description: 'Manage GitHub pull requests and commits' },
  { name: 'file-read', description: 'Read a file from the local filesystem' },
];

function makeContext(overrides: Partial<ToolCallContext> = {}): ToolCallContext {
  return {
    sessionId: 'sess-1',
    agentId: 'agent-1',
    lastUserInput: 'hello world',
    lastAgentOutput: 'greeting acknowledged',
    availableTools: tools,
    recentToolCalls: [],
    ...overrides,
  };
}

describe('KeywordProactiveToolRecommender', () => {
  const recommender = new KeywordProactiveToolRecommender();

  it('returns empty when no tools are available', async () => {
    const out = await recommender.recommend('search the web', makeContext({ availableTools: [] }));
    expect(out).toEqual([]);
  });

  it('returns empty when input has no usable tokens', async () => {
    const out = await recommender.recommend('  ', makeContext());
    expect(out).toEqual([]);
  });

  it('recommends web-search when input contains "search the web"', async () => {
    const out = await recommender.recommend('search the web for the latest news', makeContext());
    expect(out.length).toBeGreaterThan(0);
    expect(out[0].toolName).toBe('web-search');
    expect(out[0].confidence).toBeGreaterThanOrEqual(0.3);
  });

  it('recommends github-automation when input mentions "github"', async () => {
    const out = await recommender.recommend('show me my github pull requests', makeContext());
    expect(out.length).toBeGreaterThan(0);
    expect(out[0].toolName).toBe('github-automation');
  });

  it('boosts confidence for recently-used tools', async () => {
    const ctx = makeContext({
      lastUserInput: 'show me my github pull requests',
      recentToolCalls: [
        { toolName: 'github-automation', args: {}, success: true, invokedAt: 1, sessionId: 'sess-1' },
      ],
    });
    const out = await recommender.recommend('show me my github pull requests', ctx);
    expect(out[0].toolName).toBe('github-automation');
    expect(out[0].confidence).toBeGreaterThanOrEqual(0.3);
  });

  it('respects topK limit', async () => {
    const recommender2 = new KeywordProactiveToolRecommender(0.1, 1);
    const out = await recommender2.recommend('search github file read', makeContext());
    expect(out.length).toBeLessThanOrEqual(1);
  });

  it('respects minConfidence threshold', async () => {
    const recommender2 = new KeywordProactiveToolRecommender(0.9);
    const out = await recommender2.recommend('search the web', makeContext());
    expect(out.length).toBe(0);
  });

  it('returns recommendations sorted by confidence desc', async () => {
    const ctx = makeContext({ lastUserInput: 'search the web for github info and read the file' });
    const out = await recommender.recommend('search the web for github info and read the file', ctx);
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1].confidence).toBeGreaterThanOrEqual(out[i].confidence);
    }
  });

  it('includes argsPreview from tool defaults', async () => {
    const customTools: ToolDefinition[] = [
      { name: 'web-search', description: 'Search the web', defaultArgs: { engine: 'google' } },
    ];
    const ctx = makeContext({ availableTools: customTools });
    const out = await recommender.recommend('search the web', ctx);
    expect(out[0]?.argsPreview).toEqual({ engine: 'google' });
  });
});

describe('LlmProactiveToolRecommender (037-A dispatch)', () => {
  beforeEach(() => {
    llmCompleteMock.mockReset();
  });

  it('parses LLM recommendations via the tool-rec use case', async () => {
    llmCompleteMock.mockResolvedValue({
      text: '[{"toolName": "web-search", "reason": "user wants current info", "confidence": 0.9, "argsPreview": {}}, {"toolName": "unknown-tool", "reason": "x", "confidence": 0.8}]',
    });

    const recommender = new LlmProactiveToolRecommender();
    const out = await recommender.recommend('search the web for news', makeContext());

    expect(llmCompleteMock).toHaveBeenCalledTimes(1);
    const [opts] = llmCompleteMock.mock.calls[0] as [{ useCase: string; prompt: string }, unknown];
    expect(opts.useCase).toBe('tool-rec');
    expect(opts.prompt).toContain('web-search');

    // unknown-tool filtered out (not in availableTools)
    expect(out).toHaveLength(1);
    expect(out[0].toolName).toBe('web-search');
    expect(out[0].confidence).toBeCloseTo(0.9);
  });

  it('returns [] without calling the LLM when no tools are available', async () => {
    const recommender = new LlmProactiveToolRecommender();
    const out = await recommender.recommend('anything', makeContext({ availableTools: [] }));
    expect(out).toEqual([]);
    expect(llmCompleteMock).not.toHaveBeenCalled();
  });

  it('falls back to keyword matching when dispatch throws', async () => {
    llmCompleteMock.mockRejectedValue(new Error("[llmDispatch] no enabled LLM entry for useCase 'tool-rec'"));

    const recommender = new LlmProactiveToolRecommender();
    const out = await recommender.recommend('search the web for the latest news', makeContext());

    expect(out.length).toBeGreaterThan(0);
    expect(out[0].toolName).toBe('web-search');
  });
});
