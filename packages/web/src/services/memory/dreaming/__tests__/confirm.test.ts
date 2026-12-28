/**
 * services/memory/dreaming/__tests__/confirm.test.ts — v1.0.28 U6。
 *
 * 覆盖计划 U6 确认队列行为（IM provenance 确认门的用户裁决路径）：
 *   - 确认：走 promotion 既有安全闸流程（runPromotion 被调用，候选按
 *     memoryId 重建）→ 条目从 needsUserConfirm 移除 + decisions 留痕
 *   - preimage 合并：确认时刻快照与既有 preimage 按 id 去重合并
 *   - 拒绝：仅从队列移除 + 留痕，不调 runPromotion
 *   - 终态保护：重复裁决 → not_found，零副作用
 *   - 无 LLM 凭证 → failed(no_llm_credentials)，队列保持不动可重试
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  confirmDreamPromotion,
  rejectDreamPromotion,
  type DreamConfirmDeps,
} from '../confirm';
import type { DreamRunRecord } from '../../storage/wire';
import type { DreamRunSignals } from '../types';
import type { DreamPromotionOutcome } from '../promotion';

const NOW = '2026-08-28T12:00:00.000Z';

function makeSignals(queue: Array<{ memoryId: string; snippet: string; score: number }>): DreamRunSignals {
  return {
    light: {
      status: 'done',
      candidateCount: queue.length,
      candidates: queue.map((q) => ({
        memoryId: q.memoryId,
        subject: null,
        snippet: q.snippet,
        recallCount: 4,
        uniqueQueryCount: 2,
        lastRecalledAt: '2026-08-28T02:00:00.000Z',
        accessCount: 6,
        importanceScore: 0.6,
        imRecallCount: 1,
      })),
      finishedAt: '2026-08-28T03:01:00.000Z',
    },
    deep: {
      status: 'done',
      scoredCount: queue.length,
      passedCount: queue.length,
      promoted: [],
      needsUserConfirm: queue,
      promotion: { status: 'skipped', reason: 'no_passed_candidates' },
      finishedAt: NOW,
    },
  };
}

function makeRun(signals: DreamRunSignals, overrides: Partial<DreamRunRecord> = {}): DreamRunRecord {
  return {
    id: 'dream-1',
    started_at: '2026-08-28T03:00:00.000Z',
    finished_at: '2026-08-28T03:04:00.000Z',
    phase: 'deep',
    status: 'success',
    signals_json: JSON.stringify(signals),
    preimage_json: null,
    error: null,
    ...overrides,
  };
}

/** 内存假 run 存储 + 依赖注入集。 */
function makeDeps(run: DreamRunRecord | null, outcome?: Partial<DreamPromotionOutcome>) {
  const store = { run };
  const runPromotion = vi.fn(async (): Promise<DreamPromotionOutcome> => ({
    status: 'done',
    promotedIds: ['mem-im'],
    supersededIds: [],
    ...outcome,
  }));
  const deps: DreamConfirmDeps = {
    now: () => Date.parse(NOW),
    getRun: async (id) => (store.run && store.run.id === id ? { ...store.run } : null),
    updateRun: async (r) => {
      store.run = { ...r };
    },
    resolveLlm: () => ({ provider: 'openai', model: 'gpt-5', apiKey: 'k' }),
    runPromotion,
  };
  return { store, deps, runPromotion };
}

const QUEUE = [
  { memoryId: 'mem-im', snippet: 'IM 渠道来的线索', score: 0.72 },
  { memoryId: 'mem-im-2', snippet: '另一条 IM 线索', score: 0.66 },
];

describe('confirmDreamPromotion', () => {
  let run: DreamRunRecord;

  beforeEach(() => {
    run = makeRun(makeSignals(QUEUE));
  });

  it('确认 → 走 promotion 安全闸（候选按 memoryId 重建）→ 出队 + decisions 留痕', async () => {
    const { store, deps, runPromotion } = makeDeps(run);
    const result = await confirmDreamPromotion('dream-1', 'mem-im', deps);

    expect(result.status).toBe('done');
    // 晋升输入：单候选，字段来自该 run 的 Light 候选；runStartedAt 是幂等基准
    expect(runPromotion).toHaveBeenCalledTimes(1);
    const promoInput = runPromotion.mock.calls[0][0];
    expect(promoInput.runId).toBe('dream-1');
    expect(promoInput.runStartedAt).toBe('2026-08-28T03:00:00.000Z');
    expect(promoInput.candidates).toHaveLength(1);
    expect(promoInput.candidates[0]).toMatchObject({
      memoryId: 'mem-im',
      recallCount: 4,
      uniqueQueryCount: 2,
      imRecallCount: 1,
    });

    // 出队 + 留痕：mem-im 移除，mem-im-2 保留
    const signals = JSON.parse(store.run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.needsUserConfirm?.map((i) => i.memoryId)).toEqual(['mem-im-2']);
    expect(signals.deep?.decisions).toEqual([
      { memoryId: 'mem-im', action: 'confirmed', result: 'done', at: NOW },
    ]);
  });

  it('preimage 合并：确认时刻快照与既有快照按记忆 id 去重', async () => {
    run.preimage_json = JSON.stringify([{ id: 'mem-old', content: '旧快照' }]);
    const { store, deps, runPromotion } = makeDeps(run);
    runPromotion.mockImplementation(async (input) => {
      await input.persistPreimage(JSON.stringify([
        { id: 'mem-old', content: '旧快照' },
        { id: 'mem-im', content: '确认时刻快照' },
      ]));
      return { status: 'done', promotedIds: ['mem-im'], supersededIds: [] };
    });

    await confirmDreamPromotion('dream-1', 'mem-im', deps);
    const preimage = JSON.parse(store.run!.preimage_json!) as Array<{ id: string }>;
    expect(preimage.map((p) => p.id)).toEqual(['mem-old', 'mem-im']);
  });

  it('无 LLM 凭证 → failed(no_llm_credentials)，队列保持不动可重试', async () => {
    const { store, deps, runPromotion } = makeDeps(run);
    deps.resolveLlm = () => null;
    const result = await confirmDreamPromotion('dream-1', 'mem-im', deps);

    expect(result).toEqual({ status: 'failed', error: 'no_llm_credentials' });
    expect(runPromotion).not.toHaveBeenCalled();
    const signals = JSON.parse(store.run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.needsUserConfirm).toHaveLength(2);
    expect(signals.deep?.decisions ?? []).toEqual([]);
  });

  it('晋升子状态 skipped/failed 也出队留痕（安全闸失败不重试）', async () => {
    const { store, deps } = makeDeps(run, {
      status: 'failed',
      error: 'safety gate rejected rewrite',
      promotedIds: [],
    });
    const result = await confirmDreamPromotion('dream-1', 'mem-im', deps);
    expect(result.status).toBe('done'); // 裁决本身完成；outcome 携带 failed
    if (result.status === 'done') expect(result.outcome.status).toBe('failed');
    const signals = JSON.parse(store.run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.decisions?.[0]).toMatchObject({ action: 'confirmed', result: 'failed' });
  });

  it('终态保护：重复裁决 / 未知条目 → not_found，零副作用', async () => {
    const { store, deps, runPromotion } = makeDeps(run);
    await confirmDreamPromotion('dream-1', 'mem-im', deps);
    const second = await confirmDreamPromotion('dream-1', 'mem-im', deps);
    expect(second).toEqual({ status: 'not_found' });
    expect(runPromotion).toHaveBeenCalledTimes(1);

    expect(await confirmDreamPromotion('dream-1', 'mem-ghost', deps)).toEqual({ status: 'not_found' });
    expect(await confirmDreamPromotion('dream-missing', 'mem-im', deps)).toEqual({ status: 'not_found' });
    const signals = JSON.parse(store.run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.needsUserConfirm).toHaveLength(1); // mem-im-2 未被波及
  });
});

describe('rejectDreamPromotion', () => {
  it('拒绝 → 仅从队列移除 + 留痕，不调 runPromotion', async () => {
    const run = makeRun(makeSignals(QUEUE));
    const { store, deps, runPromotion } = makeDeps(run);
    const result = await rejectDreamPromotion('dream-1', 'mem-im', deps);

    expect(result).toEqual({ status: 'rejected' });
    expect(runPromotion).not.toHaveBeenCalled();
    const signals = JSON.parse(store.run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.needsUserConfirm?.map((i) => i.memoryId)).toEqual(['mem-im-2']);
    expect(signals.deep?.decisions).toEqual([
      { memoryId: 'mem-im', action: 'rejected', at: NOW },
    ]);
  });

  it('拒绝未知条目 / 未知 run → not_found', async () => {
    const run = makeRun(makeSignals(QUEUE));
    const { deps } = makeDeps(run);
    expect(await rejectDreamPromotion('dream-1', 'mem-ghost', deps)).toEqual({ status: 'not_found' });
    expect(await rejectDreamPromotion('dream-missing', 'mem-im', deps)).toEqual({ status: 'not_found' });
  });
});
