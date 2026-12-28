/**
 * Tests for LlmTriggerEvaluator — LLM-driven cron trigger evaluation.
 *
 * v1.0.10 — 数字员工主动任务。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Plan 037-A: DefaultLlmTriggerEvaluator 的 LLM 调用走统一 dispatch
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

import {
  DefaultLlmTriggerEvaluator,
  HeuristicLlmTriggerEvaluator,
  type LlmTriggerInput,
} from '../llmTriggerEvaluator';

const baseInput: LlmTriggerInput = {
  lastResult: 'service healthy',
  lastError: undefined,
  promptTemplate: 'evaluate health',
  threshold: 0.5,
  jobName: 'health-check',
  consecutiveErrors: 0,
  runCount: 5,
};

describe('HeuristicLlmTriggerEvaluator', () => {
  const evaluator = new HeuristicLlmTriggerEvaluator();

  it('scores 0 (fire now) when last run errored', async () => {
    const out = await evaluator.evaluate({ ...baseInput, lastError: 'connection refused' });
    expect(out.score).toBe(0);
    expect(out.reasoning).toContain('errored');
  });

  it('scores 0 (fire now) when consecutive errors >= 3', async () => {
    const out = await evaluator.evaluate({ ...baseInput, consecutiveErrors: 3 });
    expect(out.score).toBe(0);
  });

  it('scores 0.3 (re-check soon) when result is empty', async () => {
    const out = await evaluator.evaluate({ ...baseInput, lastResult: '' });
    expect(out.score).toBeCloseTo(0.3);
  });

  it('scores 0.8 (defer) for a normal result', async () => {
    const out = await evaluator.evaluate(baseInput);
    expect(out.score).toBe(0.8);
  });

  it('produces high confidence for error cases', async () => {
    const out = await evaluator.evaluate({ ...baseInput, lastError: 'fail' });
    expect(out.confidence).toBeGreaterThan(0.9);
  });

  it('produces medium confidence for the default path', async () => {
    const out = await evaluator.evaluate(baseInput);
    expect(out.confidence).toBeLessThan(0.8);
  });

  it('ignores whitespace-only result', async () => {
    const out = await evaluator.evaluate({ ...baseInput, lastResult: '   \n\t  ' });
    expect(out.score).toBe(0.3);
  });
});

describe('DefaultLlmTriggerEvaluator (037-A dispatch)', () => {
  beforeEach(() => {
    llmCompleteMock.mockReset();
  });

  it('parses the LLM JSON reply via the cron-trigger use case', async () => {
    llmCompleteMock.mockResolvedValue({
      text: '{"score": 0.2, "reasoning": "service degraded", "confidence": 0.9, "overrideIntervalMs": 30000}',
    });

    const evaluator = new DefaultLlmTriggerEvaluator();
    const out = await evaluator.evaluate(baseInput);

    expect(llmCompleteMock).toHaveBeenCalledTimes(1);
    const [opts] = llmCompleteMock.mock.calls[0] as [{ useCase: string; prompt: string }, unknown];
    expect(opts.useCase).toBe('cron-trigger');
    expect(opts.prompt).toContain('health-check');

    expect(out.score).toBeCloseTo(0.2);
    expect(out.reasoning).toBe('service degraded');
    expect(out.confidence).toBeCloseTo(0.9);
    expect(out.overrideIntervalMs).toBe(30000);
  });

  it('tolerates ```json fences in the reply', async () => {
    llmCompleteMock.mockResolvedValue({ text: '```json\n{"score": 0.7, "reasoning": "ok", "confidence": 0.6}\n```' });

    const out = await new DefaultLlmTriggerEvaluator().evaluate(baseInput);
    expect(out.score).toBeCloseTo(0.7);
  });

  it('falls back to heuristic when dispatch throws (e.g. no enabled LLM entry)', async () => {
    llmCompleteMock.mockRejectedValue(new Error("[llmDispatch] no enabled LLM entry for useCase 'cron-trigger'"));

    const out = await new DefaultLlmTriggerEvaluator().evaluate(baseInput);
    expect(out.score).toBe(0.8); // heuristic default path
  });

  it('falls back to heuristic when the reply has no JSON', async () => {
    llmCompleteMock.mockResolvedValue({ text: 'no json here' });

    const out = await new DefaultLlmTriggerEvaluator().evaluate({ ...baseInput, lastError: 'boom' });
    expect(out.score).toBe(0); // heuristic error path
  });
});
