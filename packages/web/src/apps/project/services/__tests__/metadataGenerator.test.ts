/**
 * metadataGenerator 单元测试（Plan 037-A）
 *
 * 037-A 起 provider 选择 + chat 调用全部内收到统一 dispatch
 * （llmComplete({ useCase: 'metadata-gen' })）；resolver 选模型行为
 * （activeModelIds.llm / fallback 链 / providerIdFromDisplayName）的
 * 断言在 services/llm/__tests__/dispatch.test.ts。本文件只钉调用口：
 *   - 以 metadata-gen useCase + buildLlmDispatchContext 的 ctx 调 llmComplete
 *   - SKILL.md system prompt + project 信息进 prompt
 *   - dispatch 抛错 / 空回复 / 非 JSON → 返回 null（不抛出）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCompleteMock = vi.fn();
vi.mock('../../../../services/llm', () => ({
  llmComplete: (...args: unknown[]) => llmCompleteMock(...args),
}));

const sharedCtx = {
  ceo: null,
  employees: [],
  modelState: { entries: [], activeModelIds: { llm: null } },
};
vi.mock('../../../../services/llm/dispatchContext', () => ({
  buildLlmDispatchContext: () => sharedCtx,
}));

import { generateMetadata } from '../metadataGenerator';
import type { SniffResult } from '../manifestSniffer';

const sniff: SniffResult = { kind: 'unknown', meta: {}, rawManifests: [] };

describe('generateMetadata (037-A dispatch)', () => {
  beforeEach(() => {
    llmCompleteMock.mockReset();
    llmCompleteMock.mockResolvedValue({ text: '{"description":"A project","tags":["tool"]}' });
  });

  it('calls llmComplete with the metadata-gen use case and the shared dispatch context', async () => {
    const result = await generateMetadata('demo', sniff, []);

    expect(result).toEqual({ description: 'A project', tags: ['tool'] });
    expect(llmCompleteMock).toHaveBeenCalledTimes(1);
    const [opts, ctx] = llmCompleteMock.mock.calls[0] as [
      { useCase: string; prompt: string },
      unknown,
    ];
    expect(opts.useCase).toBe('metadata-gen');
    // same object identity — the ctx assembled by buildLlmDispatchContext
    expect(ctx).toBe(sharedCtx);
  });

  it('packs the SKILL system prompt + project info into the single prompt', async () => {
    await generateMetadata('demo-project', sniff, ['cli'], 'alice');

    const [opts] = llmCompleteMock.mock.calls[0] as [{ prompt: string }, unknown];
    expect(opts.prompt).toContain('demo-project');
    expect(opts.prompt).toContain('User-supplied tags: cli');
    expect(opts.prompt).toContain('User-supplied author: alice');
    // SKILL.md body is prepended (system prompt merged into the single prompt)
    expect(opts.prompt.length).toBeGreaterThan(100);
  });

  it('returns null when dispatch throws (e.g. no enabled LLM entry)', async () => {
    llmCompleteMock.mockRejectedValue(new Error("[llmDispatch] no enabled LLM entry for useCase 'metadata-gen'"));

    const result = await generateMetadata('demo', sniff, []);
    expect(result).toBeNull();
  });

  it('returns null on empty response text', async () => {
    llmCompleteMock.mockResolvedValue({ text: '' });

    const result = await generateMetadata('demo', sniff, []);
    expect(result).toBeNull();
  });

  it('returns null on non-JSON response', async () => {
    llmCompleteMock.mockResolvedValue({ text: 'sorry, I cannot help' });

    const result = await generateMetadata('demo', sniff, []);
    expect(result).toBeNull();
  });

  it('omits empty fields from the parsed result', async () => {
    llmCompleteMock.mockResolvedValue({ text: '{"description":"  ","tags":[]}' });

    const result = await generateMetadata('demo', sniff, []);
    expect(result).toBeNull();
  });
});
