/**
 * services/memory/dreaming/__tests__/orchestrator.test.ts — v1.0.28 U2.
 *
 * Covers the plan's U2 test scenarios:
 *   - shouldRun 门：5 档频率的过点/补跑/间隔语义
 *   - Light 聚合：候选带正确信号值，写进 dream_runs
 *   - 三重 taint 门：auto_sync / dev_seed / SESSION scope / 已晋升无新信号
 *   - REM/Deep 真实实现：REM 调 reflect 脚本 + DREAMS.md 日记；Deep
 *     打分门 + IM 确认门 + 晋升执行接线
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  shouldRun,
  aggregateCandidates,
  isTainted,
  runDreaming,
  type DreamingDeps,
} from '../orchestrator';
import type { DreamRunRecord, RecallStatRecord } from '../../storage/wire';
import type { DreamRunSignals, DreamingSettings } from '../types';
import type { DreamPromotionInput } from '../promotion';
import type { SemanticMemory } from '../../types';
import { makeMemory } from '../../__tests__/fixtures/memories';

// ── helpers ─────────────────────────────────────────────────────────────────

/** 本地时间构造（shouldRun 的时点语义是本地时间，与 croner 一致）。 */
function local(y: number, mo: number, d: number, h: number, mi = 0): number {
  return new Date(y, mo - 1, d, h, mi).getTime();
}

function settings(overrides: Partial<DreamingSettings> = {}): DreamingSettings {
  return { enabled: true, frequency: 'nightly-3am', ...overrides };
}

function stat(memoryId: string, overrides: Partial<RecallStatRecord> = {}): RecallStatRecord {
  return {
    memory_id: memoryId,
    recall_count: 1,
    unique_query_count: 1,
    last_recalled_at: '2026-08-28T02:00:00.000Z',
    im_recall_count: 0,
    ...overrides,
  };
}

/** 收集 dream_runs 写入的内存假存储。 */
function makeRunStore(existing: DreamRunRecord[] = []) {
  const rows = [...existing];
  return {
    rows,
    insertRun: vi.fn(async (run: DreamRunRecord) => {
      rows.push(run);
    }),
    updateRun: vi.fn(async (run: DreamRunRecord) => {
      const i = rows.findIndex((r) => r.id === run.id);
      if (i >= 0) rows[i] = { ...run };
    }),
    latestExecutedRun: vi.fn(async () =>
      rows.filter((r) => r.status !== 'skipped').sort((a, b) => b.started_at.localeCompare(a.started_at))[0] ?? null,
    ),
  };
}

function makeDeps(overrides: Partial<DreamingDeps> & { nowMs: number }): DreamingDeps {
  return {
    now: () => overrides.nowMs,
    loadDreamingSettings: async () => settings(),
    listMemories: async () => [],
    recallStats: async () => [],
    resolveLlm: () => ({ provider: 'openai', model: 'gpt-test' }),
    // REM/Deep 默认假实现：不调网络、不落盘。需要断言接线时在测试里覆盖。
    runReflect: async () => ({
      success: true,
      data: { themes: ['主题'], scores: {}, diary: null },
      durationMs: 1,
    }),
    appendDreamDiary: vi.fn(async () => {}),
    runPromotion: vi.fn(async () => ({
      status: 'done' as const,
      promotedIds: [],
      supersededIds: [],
    })),
    ...overrides,
  };
}

// ── shouldRun ───────────────────────────────────────────────────────────────

describe('shouldRun — nightly-3am（默认档）', () => {
  // 2026-08-28 是周五
  it('lastRun 昨天 3 点 + now 今天 3:07 → true', () => {
    expect(shouldRun(local(2026, 8, 28, 3, 7), settings(), local(2026, 8, 27, 3, 0))).toBe(true);
  });

  it('now 今天 2:07（未到点）→ false', () => {
    expect(shouldRun(local(2026, 8, 28, 2, 7), settings(), local(2026, 8, 27, 3, 0))).toBe(false);
  });

  it('应用关闭错过 3 点、4:07 打开 → true（补跑）', () => {
    expect(shouldRun(local(2026, 8, 28, 4, 7), settings(), local(2026, 8, 27, 3, 0))).toBe(true);
  });

  it('今天 3 点已跑过 → false', () => {
    expect(shouldRun(local(2026, 8, 28, 19, 7), settings(), local(2026, 8, 28, 3, 1))).toBe(false);
  });

  it('从未运行过 → true（已过时点）', () => {
    expect(shouldRun(local(2026, 8, 28, 3, 7), settings(), null)).toBe(true);
  });

  it('enabled=false → 恒 false', () => {
    expect(shouldRun(local(2026, 8, 28, 3, 7), settings({ enabled: false }), null)).toBe(false);
  });
});

describe('shouldRun — 其他档位', () => {
  it('every-6h：5 小时前 → false；7 小时前 → true', () => {
    const now = local(2026, 8, 28, 12, 0);
    expect(shouldRun(now, settings({ frequency: 'every-6h' }), now - 5 * 3_600_000)).toBe(false);
    expect(shouldRun(now, settings({ frequency: 'every-6h' }), now - 7 * 3_600_000)).toBe(true);
    expect(shouldRun(now, settings({ frequency: 'every-6h' }), null)).toBe(true);
  });

  it('midnight：昨天 23 点跑过 + 今天 0:07 → true', () => {
    expect(shouldRun(local(2026, 8, 28, 0, 7), settings({ frequency: 'midnight' }), local(2026, 8, 27, 23, 0))).toBe(true);
  });

  it('twice-daily：下午档（15:00）与凌晨档（3:00）都触发', () => {
    expect(shouldRun(local(2026, 8, 28, 15, 7), settings({ frequency: 'twice-daily' }), local(2026, 8, 28, 3, 1))).toBe(true);
    expect(shouldRun(local(2026, 8, 28, 3, 7), settings({ frequency: 'twice-daily' }), local(2026, 8, 27, 15, 1))).toBe(true);
    expect(shouldRun(local(2026, 8, 28, 10, 0), settings({ frequency: 'twice-daily' }), local(2026, 8, 28, 3, 1))).toBe(false);
  });

  it('weekly-sunday：2026-08-30 是周日；周六不跑、周日 3 点后跑', () => {
    const sat = local(2026, 8, 29, 10, 0);
    const sun = local(2026, 8, 30, 3, 7);
    const lastSunday = local(2026, 8, 23, 3, 0);
    expect(shouldRun(sat, settings({ frequency: 'weekly-sunday' }), lastSunday)).toBe(false);
    expect(shouldRun(sun, settings({ frequency: 'weekly-sunday' }), lastSunday)).toBe(true);
    // 周日 3 点前也不跑
    expect(shouldRun(local(2026, 8, 30, 1, 0), settings({ frequency: 'weekly-sunday' }), lastSunday)).toBe(false);
  });
});

// ── taint 门 ────────────────────────────────────────────────────────────────

describe('isTainted — 三重排除', () => {
  const clean = makeMemory({ id: 'm1', source: 'extraction', scope: 'global' });

  it('auto_sync / dev_seed 来源排除', () => {
    expect(isTainted(makeMemory({ source: 'auto_sync' }), stat('x'))).toBe(true);
    expect(isTainted(makeMemory({ source: 'dev_seed' }), stat('x'))).toBe(true);
    expect(isTainted(clean, stat('m1'))).toBe(false);
  });

  it('SESSION scope 排除', () => {
    expect(isTainted(makeMemory({ scope: 'session', scopeOwner: 's1' }), stat('x'))).toBe(true);
  });

  it('已 promotedAt 且此后无新召回 → 排除；有新召回 → 放行', () => {
    const promoted = makeMemory({ id: 'm2', promotedAt: '2026-08-27T03:00:00.000Z' });
    expect(isTainted(promoted, undefined)).toBe(true);
    expect(isTainted(promoted, stat('m2', { last_recalled_at: '2026-08-26T10:00:00.000Z' }))).toBe(true);
    expect(isTainted(promoted, stat('m2', { last_recalled_at: '2026-08-28T01:00:00.000Z' }))).toBe(false);
  });
});

// ── Light 聚合 ──────────────────────────────────────────────────────────────

describe('aggregateCandidates — Light 阶段信号聚合', () => {
  it('5 条记忆不同 recall 次数/query 数 → 候选带正确信号值', () => {
    // subject/predicate 置空——fixture 默认同键会被去重合并（那是下一个场景）
    const memories: SemanticMemory[] = [
      makeMemory({ id: 'a', subject: undefined, predicate: undefined, accessCount: 10, importanceScore: 0.7 }),
      makeMemory({ id: 'b', subject: undefined, predicate: undefined, accessCount: 5, importanceScore: 0.6 }),
      makeMemory({ id: 'c', subject: undefined, predicate: undefined, accessCount: 0, importanceScore: 0.5 }),
      makeMemory({ id: 'd', subject: undefined, predicate: undefined, accessCount: 2, importanceScore: 0.4 }),
      makeMemory({ id: 'e', subject: undefined, predicate: undefined, accessCount: 1, importanceScore: 0.3 }),
    ];
    const stats = [
      stat('a', { recall_count: 8, unique_query_count: 4, last_recalled_at: '2026-08-28T02:00:00.000Z' }),
      stat('b', { recall_count: 3, unique_query_count: 3 }),
      stat('c', { recall_count: 1, unique_query_count: 1 }),
      // d: 窗口内无召回 → 不成候选
      // e: 无 stats 行 → 不成候选
    ];
    const candidates = aggregateCandidates(memories, stats);
    expect(candidates.map((c) => c.memoryId).sort()).toEqual(['a', 'b', 'c']);
    const a = candidates.find((c) => c.memoryId === 'a')!;
    expect(a.recallCount).toBe(8);
    expect(a.uniqueQueryCount).toBe(4);
    expect(a.lastRecalledAt).toBe('2026-08-28T02:00:00.000Z');
    expect(a.accessCount).toBe(10);
    expect(a.snippet.length).toBeLessThanOrEqual(200);
  });

  it('taint 门：auto_sync / dev_seed / session 不进候选集', () => {
    const memories = [
      makeMemory({ id: 'ok', source: 'extraction' }),
      makeMemory({ id: 'roster', source: 'auto_sync' }),
      makeMemory({ id: 'seed', source: 'dev_seed' }),
      makeMemory({ id: 'sess', scope: 'session', scopeOwner: 's1' }),
    ];
    const stats = memories.map((m) => stat(m.id, { recall_count: 5, unique_query_count: 3 }));
    const candidates = aggregateCandidates(memories, stats);
    expect(candidates.map((c) => c.memoryId)).toEqual(['ok']);
  });

  it('subject+predicate 去重：同键记忆合并，保留信号最强者', () => {
    const memories = [
      makeMemory({ id: 'dup1', subject: 'proj', predicate: 'stack', content: 'v1' }),
      makeMemory({ id: 'dup2', subject: 'proj', predicate: 'stack', content: 'v2' }),
      makeMemory({ id: 'solo', subject: undefined, predicate: undefined }),
    ];
    const stats = [
      stat('dup1', { recall_count: 2, unique_query_count: 2 }),
      stat('dup2', { recall_count: 6, unique_query_count: 1 }),
      stat('solo', { recall_count: 1, unique_query_count: 1 }),
    ];
    const candidates = aggregateCandidates(memories, stats);
    expect(candidates.length).toBe(2);
    const keeper = candidates.find((c) => c.subject === 'proj')!;
    expect(keeper.memoryId).toBe('dup2'); // recall 次数更高者胜出
  });
});

// ── runDreaming 编排 ────────────────────────────────────────────────────────

describe('runDreaming — 编排', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gate 未过：落 skipped 行（phase=gate），不跑 Light', async () => {
    const store = makeRunStore([
      {
        id: 'prev', started_at: new Date(local(2026, 8, 28, 3, 0)).toISOString(),
        finished_at: null, phase: 'deep', status: 'success', signals_json: '{}',
        preimage_json: null, error: null,
      },
    ]);
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 10, 0), // 今天 3 点已跑过 → 未到期
      ...store,
    }));
    expect(run?.status).toBe('skipped');
    expect(run?.phase).toBe('gate');
    expect(JSON.parse(run!.signals_json).gate.reason).toBe('not_due');
  });

  it('happy path：到期 → Light 聚合写 signals_json，REM 调脚本，Deep 打分门', async () => {
    const store = makeRunStore();
    const memories = [makeMemory({ id: 'a', subject: 'proj', predicate: 'stack' })];
    const stats = [stat('a', { recall_count: 4, unique_query_count: 2 })];
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      listMemories: async () => memories,
      recallStats: async () => stats,
      ...store,
    }));

    expect(run?.status).toBe('success');
    expect(store.insertRun).toHaveBeenCalledTimes(1);
    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.light?.status).toBe('done');
    expect(signals.light?.candidates.map((c) => c.memoryId)).toEqual(['a']);
    expect(signals.light?.candidates[0].recallCount).toBe(4);
    expect(signals.light?.candidates[0].imRecallCount).toBe(0);
    // REM：假脚本返回 done；无评分 → relevance/richness 按 0 计
    expect(signals.rem).toMatchObject({ status: 'done', themes: ['主题'] });
    // Deep：relevance=0 拉低总分（≈0.34 < 0.6）→ 不过门，晋升 skipped
    expect(signals.deep).toMatchObject({
      status: 'done',
      scoredCount: 1,
      passedCount: 0,
      promotion: { status: 'skipped', reason: 'no_passed_candidates' },
    });
    // 窗口：首次运行 → since=null（全量）
    expect(signals.window?.since).toBeNull();
  });

  it('无启用 LLM 配置 → Light 仍完成，REM/Deep 标 no_llm_credentials', async () => {
    const store = makeRunStore();
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      resolveLlm: () => null,
      ...store,
    }));
    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.light?.status).toBe('done');
    expect(signals.rem).toMatchObject({ status: 'skipped', reason: 'no_llm_credentials' });
    expect(signals.deep).toMatchObject({ status: 'skipped', reason: 'no_llm_credentials' });
    expect(run?.status).toBe('success');
  });

  it('第二次运行：Light 窗口从上次 executed 运行的 started_at 起算', async () => {
    const prevStarted = new Date(local(2026, 8, 27, 3, 0)).toISOString();
    const store = makeRunStore([
      { id: 'prev', started_at: prevStarted, finished_at: prevStarted, phase: 'deep', status: 'success', signals_json: '{}', preimage_json: null, error: null },
      // 中间夹着一条 gate-skip——不能当 lastRunAt
      { id: 'skip', started_at: new Date(local(2026, 8, 27, 4, 7)).toISOString(), finished_at: null, phase: 'gate', status: 'skipped', signals_json: '{}', preimage_json: null, error: null },
    ]);
    const recallStats = vi.fn(async () => []);
    await runDreaming(makeDeps({ nowMs: local(2026, 8, 28, 3, 7), recallStats, ...store }));
    expect(recallStats).toHaveBeenCalledWith(prevStarted);
  });

  it('崩溃续跑：上次运行卡在 running 且过期 → 复用该行，沿用原窗口', async () => {
    const staleStarted = new Date(local(2026, 8, 28, 3, 0) - 3 * 3_600_000).toISOString(); // 3h 前
    const existingSignals: DreamRunSignals = {
      window: { since: '2026-08-27T03:00:00.000Z', until: staleStarted },
    };
    const store = makeRunStore([
      { id: 'stale', started_at: staleStarted, finished_at: null, phase: 'light', status: 'running', signals_json: JSON.stringify(existingSignals), preimage_json: null, error: null },
    ]);
    const recallStats = vi.fn(async () => []);
    const run = await runDreaming(makeDeps({ nowMs: local(2026, 8, 28, 3, 7), recallStats, ...store }));
    expect(store.insertRun).not.toHaveBeenCalled(); // 不新建行
    expect(run?.id).toBe('stale');
    expect(recallStats).toHaveBeenCalledWith('2026-08-27T03:00:00.000Z'); // 原窗口
    expect(run?.status).toBe('success');
  });

  it('Light 阶段抛错 → run 标 failed，错误收敛进 error 字段，不抛出', async () => {
    const store = makeRunStore();
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      listMemories: async () => { throw new Error('db locked'); },
      ...store,
    }));
    expect(run?.status).toBe('failed');
    expect(run?.error).toBe('db locked');
  });
});

// ── REM 阶段（U4 接线）───────────────────────────────────────────────────────

describe('runDreaming — REM 阶段', () => {
  beforeEach(() => vi.clearAllMocks());

  const oneCandidate = {
    listMemories: async () => [makeMemory({ id: 'a', subject: 'proj', predicate: 'stack' })],
    recallStats: async () => [stat('a', { recall_count: 4, unique_query_count: 2 })],
  };

  it('LLM 返回 themes/scores/diary → rem done，评分落 signals，日记追加', async () => {
    const store = makeRunStore();
    const appendDreamDiary = vi.fn(async () => {});
    const runReflect = vi.fn(async () => ({
      success: true as const,
      data: {
        themes: ['技术选型'],
        scores: { a: { relevance: 0.9, richness: 0.8, reason: '持续重要' } },
        diary: {
          whatHappened: '梦见了项目栈。',
          reflections: '反复出现。',
          candidates: [{ memoryId: 'a', durability: 'likely_durable' as const, text: '项目栈' }],
          lastingUpdates: '值得固化。',
        },
      },
      durationMs: 1,
    }));
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      ...oneCandidate,
      runReflect,
      appendDreamDiary,
      ...store,
    }));

    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.rem).toMatchObject({
      status: 'done',
      themes: ['技术选型'],
      diaryAppended: true,
    });
    expect(signals.rem?.scores?.a).toMatchObject({ relevance: 0.9, richness: 0.8 });
    // 日记条目按 openclaw 格式拼装后追加
    expect(appendDreamDiary).toHaveBeenCalledTimes(1);
    const entry = appendDreamDiary.mock.calls[0][0] as string;
    expect(entry).toContain('<!-- dream-entry -->');
    expect(entry).toContain('## What Happened');
    expect(entry).toContain('- [likely_durable] 项目栈 [memory/a]');
  });

  it('LLM 返回失败 → rem skipped 记原因，不阻断运行完成', async () => {
    const store = makeRunStore();
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      ...oneCandidate,
      runReflect: async () => ({ success: false as const, error: 'unable to parse LLM response', durationMs: 1 }),
      ...store,
    }));
    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.rem).toMatchObject({ status: 'skipped', reason: 'unable to parse LLM response' });
    expect(run?.status).toBe('success');
  });

  it('候选集为空 → 不调 LLM，不写日记（no_candidates）', async () => {
    const store = makeRunStore();
    const runReflect = vi.fn(async () => ({
      success: true as const,
      data: { themes: [], scores: {}, diary: null },
      durationMs: 1,
    }));
    const appendDreamDiary = vi.fn(async () => {});
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      runReflect,
      appendDreamDiary,
      ...store,
    }));
    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.rem).toMatchObject({ status: 'skipped', reason: 'no_candidates' });
    expect(signals.deep).toMatchObject({ status: 'skipped', reason: 'no_candidates' });
    expect(runReflect).not.toHaveBeenCalled();
    expect(appendDreamDiary).not.toHaveBeenCalled();
  });
});

// ── Deep 阶段（U3 门 + U5 接线 + IM 确认门）─────────────────────────────────

describe('runDreaming — Deep 阶段', () => {
  beforeEach(() => vi.clearAllMocks());

  /** 让候选 'a' 过门的 REM 评分（relevance+richness 拉高加权总分）。 */
  const passingScores = {
    runReflect: async () => ({
      success: true as const,
      data: {
        themes: [],
        scores: { a: { relevance: 1, richness: 1 } },
        diary: null,
      },
      durationMs: 1,
    }),
  };
  const passingCandidate = {
    listMemories: async () => [makeMemory({ id: 'a', subject: 'proj', predicate: 'stack' })],
  };

  it('过门候选（非 IM）→ runPromotion 被调，晋升结果落 signals.deep', async () => {
    const store = makeRunStore();
    const runPromotion = vi.fn(async (_input: DreamPromotionInput) => ({
      status: 'done' as const,
      promotedIds: ['a'],
      supersededIds: [],
    }));
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      ...passingCandidate,
      recallStats: async () => [stat('a', { recall_count: 4, unique_query_count: 2 })],
      ...passingScores,
      runPromotion,
      ...store,
    }));

    expect(runPromotion).toHaveBeenCalledTimes(1);
    const promoInput = runPromotion.mock.calls[0][0];
    expect(promoInput.candidates.map((c) => c.memoryId)).toEqual(['a']);
    // persistPreimage 回调写 run 行（铁律：preimage 先于写操作落盘）
    await promoInput.persistPreimage('{"pre":1}');
    expect(store.rows[0].preimage_json).toBe('{"pre":1}');

    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.deep).toMatchObject({
      status: 'done',
      passedCount: 1,
      promoted: ['a'],
      needsUserConfirm: [],
      promotion: { status: 'done' },
    });
  });

  it('IM provenance 确认门：imRecallCount>0 的过门候选不自动写回', async () => {
    const store = makeRunStore();
    const runPromotion = vi.fn(async () => ({
      status: 'done' as const,
      promotedIds: [],
      supersededIds: [],
    }));
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      ...passingCandidate,
      recallStats: async () => [stat('a', { recall_count: 4, unique_query_count: 2, im_recall_count: 2 })],
      ...passingScores,
      runPromotion,
      ...store,
    }));

    // 过门但被确认门拦下 → 不进 runPromotion
    expect(runPromotion).not.toHaveBeenCalled();
    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.passedCount).toBe(1);
    expect(signals.deep?.promoted).toEqual([]);
    expect(signals.deep?.needsUserConfirm).toHaveLength(1);
    expect(signals.deep?.needsUserConfirm?.[0].memoryId).toBe('a');
    expect(signals.deep?.promotion).toMatchObject({ status: 'skipped', reason: 'no_passed_candidates' });
  });

  it('安全闸失败 → 零写回，error 落 dream_runs，run 仍记 success', async () => {
    const store = makeRunStore();
    const run = await runDreaming(makeDeps({
      nowMs: local(2026, 8, 28, 3, 7),
      ...passingCandidate,
      recallStats: async () => [stat('a', { recall_count: 4, unique_query_count: 2 })],
      ...passingScores,
      runPromotion: async () => ({
        status: 'failed' as const,
        error: 'safety gate rejected rewrite: 内容丢失率 1/2 超过 25%',
        promotedIds: [],
        supersededIds: [],
      }),
      ...store,
    }));

    const signals = JSON.parse(run!.signals_json) as DreamRunSignals;
    expect(signals.deep?.promotion?.status).toBe('failed');
    expect(run?.status).toBe('success');
    expect(run?.error).toContain('safety gate');
  });
});
