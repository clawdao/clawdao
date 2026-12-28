/**
 * services/memory/dreaming/__tests__/promotion.test.ts — v1.0.28 U5.
 *
 * Covers the plan's U5 test scenarios：
 *   - Happy path: 2 条重复候选 → 合并为 1 条，loser 标 superseded，
 *     priority 提升，preimage 已存且先于写操作
 *   - Safety: 重写丢 50% 内容 → 校验失败，零写回，error 返回
 *   - Safety: 重写缺源 id 引用 → 校验失败，同上
 *   - Error path: LLM 不可用 → skipped，不产生 preimage，记忆无变化
 *   - Integration: agent scope 晋升后触发 workspace-refresh
 *   - 幂等: winner 已有本次运行的 promotedAt → 整组跳过
 */

import { describe, it, expect, vi } from 'vitest';
import {
  buildPreimage,
  validatePromotionRewrite,
  contentPreservedRatio,
  nextPriority,
  runDreamPromotion,
  PROMOTED_CONTENT_MAX,
  type DreamPromotionDeps,
  type DreamPromotionItem,
  type DreamPromoteScriptOutput,
} from '../promotion';
import type { SemanticMemory } from '../../types';
import type { DreamCandidate } from '../types';
import { makeMemory } from '../../__tests__/fixtures/memories';

const RUN_STARTED = '2026-08-28T03:00:00.000Z';

function candidate(memoryId: string): DreamCandidate {
  return {
    memoryId,
    subject: 'proj',
    snippet: '',
    recallCount: 5,
    uniqueQueryCount: 3,
    lastRecalledAt: '2026-08-28T02:00:00.000Z',
    accessCount: 10,
    importanceScore: 0.7,
    imRecallCount: 0,
  };
}

const LLM = { provider: 'openai', model: 'gpt-test', apiKey: 'k' };

/** 内存假存储 + 全部依赖注入。 */
function makeHarness(
  memories: SemanticMemory[],
  scriptOutput: DreamPromoteScriptOutput | null,
) {
  const rows = new Map(memories.map((m) => [m.id, m]));
  const calls: string[] = [];
  const deps = {
    now: () => Date.parse('2026-08-28T03:05:00.000Z'),
    getMemory: async (id: string) => rows.get(id) ?? null,
    runScript: vi.fn(async () => {
      calls.push('llm');
      if (!scriptOutput) return { success: false as const, error: 'LLM down', durationMs: 1 };
      return { success: true as const, data: scriptOutput, durationMs: 1 };
    }),
    persistPreimage: vi.fn(async (_json: string) => {
      calls.push('preimage');
    }),
    updateMemory: vi.fn(async (id: string, patch: Partial<SemanticMemory>) => {
      calls.push(`update:${id}`);
      const m = rows.get(id);
      if (m) rows.set(id, { ...m, ...patch, id: m.id });
    }),
    promotePriority: vi.fn(async (memory: SemanticMemory, newPriority: string) => {
      calls.push(`promote:${memory.id}`);
      rows.set(memory.id, { ...memory, priority: newPriority as SemanticMemory['priority'] });
    }),
    refreshWorkspace: vi.fn(async (_employeeId: string) => {
      calls.push('refresh');
    }),
  } satisfies DreamPromotionDeps;
  return { rows, calls, deps };
}

function inputFor(ids: string[], deps: { persistPreimage: (j: string) => Promise<void> }) {  return {
    runId: 'dream-test',
    runStartedAt: RUN_STARTED,
    candidates: ids.map(candidate),
    llm: LLM,
    persistPreimage: deps.persistPreimage,
  };
}

// ── 纯函数 ──────────────────────────────────────────────────────────────────

describe('nextPriority', () => {
  it('沿阶梯升一档，permanent 原地', () => {
    expect(nextPriority('transient')).toBe('short_term');
    expect(nextPriority('short_term')).toBe('long_term');
    expect(nextPriority('long_term')).toBe('permanent');
    expect(nextPriority('permanent')).toBe('permanent');
  });
});

describe('contentPreservedRatio', () => {
  it('完全相同 → 1；完全不同 → 0；空源 → 1', () => {
    expect(contentPreservedRatio('项目使用 React 18', '项目使用 React 18')).toBe(1);
    expect(contentPreservedRatio('React', 'zzzzz')).toBe(0);
    expect(contentPreservedRatio('', 'anything')).toBe(1);
  });
});

describe('buildPreimage', () => {
  it('快照含安全闸/审计字段，JSON 可解析', () => {
    const m = makeMemory({ id: 'mem-1' });
    const parsed = JSON.parse(buildPreimage([m]));
    expect(parsed[0]).toMatchObject({ id: 'mem-1', priority: m.priority, content: m.content });
    expect(parsed[0]).toHaveProperty('supersededBy');
    expect(parsed[0]).toHaveProperty('promotedAt');
  });
});

describe('validatePromotionRewrite — 三重校验闸', () => {
  const originals = [
    makeMemory({ id: 'a', content: '项目使用 React 18 + TypeScript' }),
    makeMemory({ id: 'b', content: '项目栈是 React 18 和 TypeScript' }),
  ];
  const good: DreamPromotionItem = {
    winnerId: 'a',
    sourceIds: ['a', 'b'],
    content: '项目使用 React 18 + TypeScript 技术栈',
  };

  it('合法重写 → ok', () => {
    expect(validatePromotionRewrite(originals, [good]).ok).toBe(true);
  });

  it('缺源 id 引用 → 失败', () => {
    const r = validatePromotionRewrite(originals, [{ ...good, sourceIds: [] }]);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('缺源记忆 id 引用');
  });

  it('winnerId 不在 sourceIds / 引用候选集外 id → 失败', () => {
    expect(validatePromotionRewrite(originals, [{ ...good, winnerId: 'zzz' }]).ok).toBe(false);
    expect(
      validatePromotionRewrite(originals, [{ ...good, sourceIds: ['a', 'ghost'] }]).ok,
    ).toBe(false);
  });

  it('content 超长 → 失败', () => {
    const long = '项目使用 React 18 + TypeScript' + '长'.repeat(PROMOTED_CONTENT_MAX);
    expect(validatePromotionRewrite(originals, [{ ...good, content: long }]).ok).toBe(false);
  });

  it('内容丢失率 > 25% → 失败（两组各丢一条 = 50%）', () => {
    const four = [
      makeMemory({ id: 'a', content: '项目使用 React 18' }),
      makeMemory({ id: 'b', content: '数据库是 SQLite WAL 模式' }),
      makeMemory({ id: 'c', content: '构建工具是 Vite 加 Rolldown' }),
      makeMemory({ id: 'd', content: '测试框架用 Vitest 跑' }),
    ];
    const rewrite: DreamPromotionItem[] = [
      { winnerId: 'a', sourceIds: ['a', 'b'], content: '项目使用 React 18' }, // b 丢
      { winnerId: 'c', sourceIds: ['c', 'd'], content: '构建工具是 Vite 加 Rolldown' }, // d 丢
    ];
    const r = validatePromotionRewrite(four, rewrite);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('内容丢失率');
  });
});

// ── 执行编排 ────────────────────────────────────────────────────────────────

describe('runDreamPromotion', () => {
  it('happy path：2 条重复候选合并为 1 条，preimage 先于写操作', async () => {
    const a = makeMemory({ id: 'a', content: '项目使用 React 18 + TypeScript', priority: 'short_term' });
    const b = makeMemory({ id: 'b', content: '项目栈是 React 18 和 TypeScript', priority: 'short_term' });
    const { rows, calls, deps } = makeHarness([a, b], {
      promotions: [{
        winnerId: 'a',
        sourceIds: ['a', 'b'],
        content: '项目使用 React 18 + TypeScript 技术栈',
        tags: ['stack'],
      }],
    });

    const out = await runDreamPromotion(inputFor(['a', 'b'], deps), deps);

    expect(out.status).toBe('done');
    expect(out.promotedIds).toEqual(['a']);
    expect(out.supersededIds).toEqual(['b']);
    // preimage 先于任何写操作
    expect(calls.indexOf('preimage')).toBeGreaterThan(-1);
    expect(calls.indexOf('preimage')).toBeLessThan(calls.indexOf('promote:a'));
    expect(calls.indexOf('preimage')).toBeLessThan(calls.indexOf('update:b'));
    // winner：priority 提升 + 内容重写 + promotedAt 设置
    const winner = rows.get('a')!;
    expect(winner.priority).toBe('long_term');
    expect(winner.content).toBe('项目使用 React 18 + TypeScript 技术栈');
    expect(winner.promotedAt).toBe('2026-08-28T03:05:00.000Z');
    expect(winner.tags).toContain('stack');
    // loser：supersededBy 链
    expect(rows.get('b')!.supersededBy).toBe('a');
  });

  it('safety：重写丢了 50% 内容 → 校验失败，零写回，preimage 已存', async () => {
    const a = makeMemory({ id: 'a', content: '项目使用 React 18' });
    const b = makeMemory({ id: 'b', content: '数据库是 SQLite WAL 模式' });
    const { calls, deps } = makeHarness([a, b], {
      promotions: [{ winnerId: 'a', sourceIds: ['a', 'b'], content: '项目使用 React 18' }],
    });

    const out = await runDreamPromotion(inputFor(['a', 'b'], deps), deps);

    expect(out.status).toBe('failed');
    expect(out.error).toContain('safety gate');
    expect(deps.persistPreimage).toHaveBeenCalledTimes(1); // preimage 保留供审计
    expect(calls.filter((c) => c.startsWith('promote:') || c.startsWith('update:'))).toEqual([]);
  });

  it('safety：重写缺源引用 → 校验失败，零写回', async () => {
    const a = makeMemory({ id: 'a' });
    const { deps } = makeHarness([a], {
      promotions: [{ winnerId: 'a', sourceIds: [], content: 'x' }],
    });
    // 脚本层 normalize 会过滤空 sourceIds——这里直接构造非法输出测校验闸
    const out = await runDreamPromotion(inputFor(['a'], deps), {
      ...deps,
      runScript: async () => ({
        success: true,
        data: { promotions: [{ winnerId: 'a', sourceIds: [], content: 'x' }] },
        durationMs: 1,
      }),
    });
    expect(out.status).toBe('failed');
    expect(deps.promotePriority).not.toHaveBeenCalled();
  });

  it('error path：LLM 不可用 → skipped，不产生 preimage，记忆无变化', async () => {
    const a = makeMemory({ id: 'a' });
    const { calls, deps } = makeHarness([a], null);

    const out = await runDreamPromotion(inputFor(['a'], deps), deps);

    expect(out.status).toBe('skipped');
    expect(out.reason).toBe('LLM down');
    expect(deps.persistPreimage).not.toHaveBeenCalled();
    expect(calls).toEqual(['llm']);
  });

  it('LLM 返回空晋升列表 → skipped（no_promotions_proposed），无 preimage', async () => {
    const a = makeMemory({ id: 'a' });
    const { deps } = makeHarness([a], { promotions: [], notes: '无需晋升' });
    const out = await runDreamPromotion(inputFor(['a'], deps), deps);
    expect(out).toMatchObject({ status: 'skipped', reason: 'no_promotions_proposed' });
    expect(deps.persistPreimage).not.toHaveBeenCalled();
  });

  it('integration：agent scope 晋升后触发该员工的 workspace-refresh', async () => {
    const a = makeMemory({ id: 'a', content: '员工偏好简洁回复', scope: 'agent', scopeOwner: 'emp-1' });
    const { deps } = makeHarness([a], {
      promotions: [{ winnerId: 'a', sourceIds: ['a'], content: '员工偏好简洁回复' }],
    });
    const out = await runDreamPromotion(inputFor(['a'], deps), deps);
    expect(out.status).toBe('done');
    expect(deps.refreshWorkspace).toHaveBeenCalledWith('emp-1');
  });

  it('global scope 晋升不触发 workspace-refresh', async () => {
    const a = makeMemory({ id: 'a', content: '项目使用 React 18', scope: 'global', scopeOwner: null });
    const { deps } = makeHarness([a], {
      promotions: [{ winnerId: 'a', sourceIds: ['a'], content: '项目使用 React 18' }],
    });
    await runDreamPromotion(inputFor(['a'], deps), deps);
    expect(deps.refreshWorkspace).not.toHaveBeenCalled();
  });

  it('幂等：winner 已有本次运行的 promotedAt → 整组跳过，不重复晋升', async () => {
    const a = makeMemory({
      id: 'a',
      content: '项目使用 React 18',
      promotedAt: '2026-08-28T03:04:00.000Z', // ≥ runStartedAt
    });
    const b = makeMemory({ id: 'b', content: '项目栈是 React 18' });
    const { rows, deps } = makeHarness([a, b], {
      promotions: [{ winnerId: 'a', sourceIds: ['a', 'b'], content: '项目使用 React 18' }],
    });
    const out = await runDreamPromotion(inputFor(['a', 'b'], deps), deps);
    expect(out.status).toBe('done');
    expect(out.promotedIds).toEqual([]);
    expect(out.supersededIds).toEqual([]);
    expect(deps.promotePriority).not.toHaveBeenCalled();
    expect(rows.get('b')!.supersededBy).toBeNull();
  });

  it('候选记忆已被删除/ superseded → memories_missing，跳过', async () => {
    const a = makeMemory({ id: 'a', supersededBy: 'other' });
    const { deps } = makeHarness([a], { promotions: [] });
    const out = await runDreamPromotion(inputFor(['a'], deps), deps);
    expect(out).toMatchObject({ status: 'skipped', reason: 'memories_missing' });
  });
});
