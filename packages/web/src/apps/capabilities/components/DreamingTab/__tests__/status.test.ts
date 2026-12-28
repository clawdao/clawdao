/**
 * DreamingTab/__tests__/status.test.ts — v1.0.28 U6。
 *
 * 覆盖计划 U6 状态装配场景：
 *   - Happy path：dream_runs + memories → 三组列表分类正确
 *     （已扎根 = 最近执行的 Light 候选，groundedCount > 0）
 *   - Edge：从未运行过梦境 → lastRun null + 三阶段灰显（场景「空闲」态数据源）
 *   - 三阶段状态点：done/skipped/failed → success/skipped/failed；
 *     run 在某阶段 failed → 该阶段红点
 *   - 下次排程：5 档频率的 nextScheduledRunMs
 *   - IM 待确认队列：deep.needsUserConfirm → confirmQueue（带 runId）
 *   - 频率切换：设置落盘后 loadSettings 读到新值，orchestrator 的
 *     shouldRun 用新频率判定（settings 持久化链路 mock localStore）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── settings 持久化链路：in-memory localStore ────────────────────────────────

const { storeMap } = vi.hoisted(() => ({ storeMap: new Map<string, unknown>() }));
vi.mock('../../../../../services/store', () => ({
  localStore: {
    getItem: async <T,>(key: string): Promise<T | null> =>
      (storeMap.get(key) as T | undefined) ?? null,
    setItem: async <T,>(key: string, value: T): Promise<void> => {
      storeMap.set(key, value);
    },
    removeItem: async (key: string): Promise<void> => {
      storeMap.delete(key);
    },
  },
}));

import {
  assembleDreamingStatus,
  nextScheduledRunMs,
  type AssembleInput,
} from '../../../../../services/memory/dreaming/status';
import { shouldRun } from '../../../../../services/memory/dreaming/orchestrator';
import { loadSettings, saveSettings } from '../../../../../services/settings';
import type { DreamRunRecord, RecallStatRecord } from '../../../../../services/memory/storage/wire';
import type { DreamRunSignals, DreamingSettings } from '../../../../../services/memory/dreaming/types';
import { makeMemory } from '../../../../../services/memory/__tests__/fixtures/memories';

// ── helpers ─────────────────────────────────────────────────────────────────

function local(y: number, mo: number, d: number, h: number, mi = 0): number {
  return new Date(y, mo - 1, d, h, mi).getTime();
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

function makeRun(overrides: Partial<DreamRunRecord> = {}): DreamRunRecord {
  return {
    id: 'dream-1',
    started_at: '2026-08-28T03:00:00.000Z',
    finished_at: '2026-08-28T03:04:00.000Z',
    phase: 'deep',
    status: 'success',
    signals_json: '{}',
    preimage_json: null,
    error: null,
    ...overrides,
  };
}

function input(overrides: Partial<AssembleInput> = {}): AssembleInput {
  return {
    settings: { enabled: true, frequency: 'nightly-3am' },
    memories: [],
    stats: [],
    latestRun: null,
    latestExecuted: null,
    nowMs: local(2026, 8, 28, 12),
    ...overrides,
  };
}

const SIGNALS_FULL: DreamRunSignals = {
  light: {
    status: 'done',
    candidateCount: 1,
    candidates: [
      {
        memoryId: 'mem-grounded',
        subject: 'project',
        snippet: '项目使用 React 18 + TypeScript',
        recallCount: 5,
        uniqueQueryCount: 3,
        lastRecalledAt: '2026-08-28T02:00:00.000Z',
        accessCount: 8,
        importanceScore: 0.7,
        imRecallCount: 0,
      },
    ],
    finishedAt: '2026-08-28T03:01:00.000Z',
  },
  rem: { status: 'skipped', reason: 'no_llm_credentials', finishedAt: '2026-08-28T03:02:00.000Z' },
  deep: {
    status: 'done',
    scoredCount: 1,
    passedCount: 0,
    promoted: [],
    needsUserConfirm: [{ memoryId: 'mem-im', snippet: 'IM 渠道来的线索', score: 0.72 }],
    promotion: { status: 'skipped', reason: 'no_passed_candidates' },
    finishedAt: '2026-08-28T03:03:00.000Z',
  },
};

// ── 三分类 ──────────────────────────────────────────────────────────────────

describe('assembleDreamingStatus — 信号三分类', () => {
  const memories = [
    makeMemory({ id: 'mem-grounded', content: '项目使用 React 18 + TypeScript' }),
    makeMemory({ id: 'mem-waiting', content: '等待晋升的短期记忆', priority: 'short_term' }),
    makeMemory({ id: 'mem-promoted', content: '今天刚晋升', promotedAt: null }),
    makeMemory({ id: 'mem-superseded', content: '已被合并', supersededBy: 'mem-grounded' }),
    makeMemory({ id: 'mem-session', content: '会话临时', scope: 'session', scopeOwner: 's-1' }),
    makeMemory({ id: 'mem-devseed', content: '种子', source: 'dev_seed' }),
  ];

  it('已扎根 = 最近执行运行的 Light 候选（groundedCount > 0），结构化过滤 superseded/session/dev_seed', () => {
    const nowMs = local(2026, 8, 28, 12);
    const promotedToday = new Date(nowMs).toISOString();
    const run = makeRun({ signals_json: JSON.stringify(SIGNALS_FULL) });
    const status = assembleDreamingStatus(
      input({
        memories: memories.map((m) =>
          m.id === 'mem-promoted' ? { ...m, promotedAt: promotedToday } : m,
        ),
        stats: [
          stat('mem-grounded', { recall_count: 5, unique_query_count: 3 }),
          stat('mem-waiting', { recall_count: 2, unique_query_count: 1 }),
          stat('mem-promoted'),
          stat('mem-superseded'),
          stat('mem-session'),
          stat('mem-devseed'),
        ],
        latestRun: run,
        latestExecuted: run,
        nowMs,
      }),
    );

    // 已扎根：run 的 light 候选，信号值来自候选（窗口聚合）
    expect(status.grounded.map((e) => e.memoryId)).toEqual(['mem-grounded']);
    expect(status.grounded[0].groundedCount).toBe(3);
    expect(status.grounded[0].groundedCount).toBeGreaterThan(0);

    // 等待中：有召回信号、未晋升的活记忆；superseded / session / dev_seed 不出现
    expect(status.waiting.map((e) => e.memoryId).sort()).toEqual(['mem-grounded', 'mem-waiting']);

    // 今日已提升：promotedAt 落在本地今天
    expect(status.promotedTodayEntries.map((e) => e.memoryId)).toEqual(['mem-promoted']);
    expect(status.promotedToday).toBe(1);

    // IM 待确认队列：deep.needsUserConfirm → 带 runId 的队列条目
    expect(status.confirmQueue).toEqual([
      { runId: 'dream-1', memoryId: 'mem-im', snippet: 'IM 渠道来的线索', score: 0.72 },
    ]);
  });

  it('三阶段状态点：done → success、skipped → skipped、failed → failed', () => {
    const run = makeRun({ signals_json: JSON.stringify(SIGNALS_FULL) });
    const status = assembleDreamingStatus(input({ latestRun: run, latestExecuted: run }));
    const byKey = Object.fromEntries(status.phases.map((p) => [p.key, p]));
    expect(byKey.light.lastStatus).toBe('success');
    expect(byKey.light.lastRunAt).toBe('2026-08-28T03:01:00.000Z');
    expect(byKey.rem.lastStatus).toBe('skipped');
    expect(byKey.deep.lastStatus).toBe('success');
    // 三阶段共享同一排程：下次运行 = 下一个 nightly-3am 时点
    expect(byKey.light.nextRunAtMs).toBe(nextScheduledRunMs(input().nowMs, 'nightly-3am', Date.parse(run.started_at)));
  });

  it('run 在 light 阶段失败 → light 红点，rem/deep 灰显（null）', () => {
    const run = makeRun({ phase: 'light', status: 'failed', signals_json: '{}', error: 'boom' });
    const status = assembleDreamingStatus(input({ latestRun: run, latestExecuted: run }));
    const byKey = Object.fromEntries(status.phases.map((p) => [p.key, p]));
    expect(byKey.light.lastStatus).toBe('failed');
    expect(byKey.rem.lastStatus).toBeNull();
    expect(byKey.deep.lastStatus).toBeNull();
  });
});

describe('assembleDreamingStatus — 空闲 / 暂停态', () => {
  it('从未运行过 → lastRun null、三阶段 lastStatus 全 null（卡片灰显）、队列空', () => {
    const status = assembleDreamingStatus(input());
    expect(status.lastRun).toBeNull();
    expect(status.phases.every((p) => p.lastStatus === null && p.lastRunAt === null)).toBe(true);
    expect(status.grounded).toEqual([]);
    expect(status.waiting).toEqual([]);
    expect(status.confirmQueue).toEqual([]);
    // enabled 时仍有下次排程（引导文案的「到点会运行」）
    expect(status.phases[0].nextRunAtMs).not.toBeNull();
  });

  it('enabled=false → 三阶段 enabled=false、nextRunAtMs=null（「已暂停」态）', () => {
    const run = makeRun({ signals_json: JSON.stringify(SIGNALS_FULL) });
    const status = assembleDreamingStatus(
      input({ settings: { enabled: false, frequency: 'nightly-3am' }, latestRun: run, latestExecuted: run }),
    );
    expect(status.enabled).toBe(false);
    expect(status.phases.every((p) => !p.enabled && p.nextRunAtMs === null)).toBe(true);
  });
});

// ── 下次排程 ────────────────────────────────────────────────────────────────

describe('nextScheduledRunMs — 5 档频率', () => {
  it('nightly-3am：12 点 → 明天 03:00；凌晨 1 点 → 今天 03:00', () => {
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'nightly-3am', null))
      .toBe(local(2026, 8, 29, 3));
    expect(nextScheduledRunMs(local(2026, 8, 28, 1), 'nightly-3am', null))
      .toBe(local(2026, 8, 28, 3));
  });

  it('midnight / twice-daily / weekly-sunday / every-6h', () => {
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'midnight', null))
      .toBe(local(2026, 8, 29, 0));
    // twice-daily：12 点 → 今天 15:00
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'twice-daily', null))
      .toBe(local(2026, 8, 28, 15));
    // weekly-sunday：2026-08-28 是周五 → 2026-08-30（周日）03:00
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'weekly-sunday', null))
      .toBe(local(2026, 8, 30, 3));
    // every-6h：lastRun + 6h；从未跑过 → now
    const lastRun = local(2026, 8, 28, 3);
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'every-6h', lastRun))
      .toBe(lastRun + 6 * 3_600_000);
    expect(nextScheduledRunMs(local(2026, 8, 28, 12), 'every-6h', null))
      .toBe(local(2026, 8, 28, 12));
  });
});

// ── 频率切换落盘 → shouldRun 读到新值 ───────────────────────────────────────

describe('频率设置持久化（FrequencySelect 链路）', () => {
  beforeEach(() => storeMap.clear());

  it('切档位 → 设置落盘，shouldRun 按新频率判定', async () => {
    const s = await loadSettings();
    // FrequencySelect 的落盘路径：loadSettings → 合并 dreaming patch → saveSettings
    const next: DreamingSettings = { enabled: true, frequency: 'every-6h' };
    await saveSettings({ ...s, dreaming: next });

    const reloaded = await loadSettings();
    expect(reloaded.dreaming).toEqual(next);

    // shouldRun 读到新值：every-6h 间隔语义——距上次 2 小时不跑，6 小时跑；
    // 若仍是旧档 nightly-3am，12 点（上次 3 点已跑过今天的点）不会触发
    const nowMs = local(2026, 8, 28, 12);
    expect(shouldRun(nowMs, reloaded.dreaming!, local(2026, 8, 28, 10))).toBe(false);
    expect(shouldRun(nowMs, reloaded.dreaming!, local(2026, 8, 28, 5))).toBe(true);
    expect(shouldRun(nowMs, { enabled: true, frequency: 'nightly-3am' }, local(2026, 8, 28, 3))).toBe(false);
  });

  it('关闭开关 → shouldRun 恒 false', async () => {
    const s = await loadSettings();
    await saveSettings({ ...s, dreaming: { enabled: false, frequency: 'nightly-3am' } });
    const reloaded = await loadSettings();
    expect(reloaded.dreaming?.enabled).toBe(false);
    expect(shouldRun(local(2026, 8, 28, 12), reloaded.dreaming!, null)).toBe(false);
  });
});
