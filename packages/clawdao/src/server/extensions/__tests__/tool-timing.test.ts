/**
 * extensions/__tests__/tool-timing.test.ts — v1.0.39 / plan 190 ④
 * **工具耗时归因**（把「时间花在哪」变成可读的事实）。
 *
 * ## 真机取证（本测试的判据来源）
 *
 * 2026-12-13 解析 `~/ClawDao/sessions/*.jsonl` 的 `durationMs`：
 *
 * | 派工 | 墙钟 | 工具执行占比 | 头号时间黑洞 |
 * |---|---|---|---|
 * | `b66a95b4` | 83.1 min | 89% | powershell **4290s**（两次全量 web 测试） |
 * | `be4b988f` | 105.7 min | 95% | powershell **5430s**（两条被砍的全量测试） |
 *
 * ⇒ 用户当时看到的只是「它跑了 80 多分钟」⇒ **不知道为什么慢**。
 * ⇒ 本 plan 把归因**做进产品**：派工回报里带一段「耗时归因」。
 *
 * ## 覆盖
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | T6-1 | 台账**聚合**正确（次数 / 累计 / 最长），黑洞排在最前 |
 * | T6-2 | 人话小节：含工具名、次数、最长耗时；空 ⇒ 不出小节 |
 * | T6-3 | ⭐ **扩展级埋点真的在工作**（工具名对得上、耗时对得上） |
 * | T6-4 | 接线守卫：台账 ↔ 扩展 ↔ 侧写 ↔ 派工报告，四段都在 |
 * | T6-5 | ⭐ **端到端**：派工回报正文里出现「耗时归因」与黑洞工具名 |
 */
import { describe, expect, test, beforeEach } from 'bun:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

import {
  __resetToolTiming,
  clearToolTiming,
  formatDurationMs,
  formatToolTimingSummary,
  getToolTimingSummary,
  recordToolTiming,
} from '../tool-timing';
import { clearTurnBudgetState } from '../turn-budget';
import { renderDispatchReportText } from '../dispatch-report-text';
import { startAsyncDispatch } from '../dispatch-async';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const EXT_DIR = join(import.meta.dir, '..');

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

/** 挂载回合治理扩展（可注入假时钟 ⇒ 耗时可精确断言）。 */
async function mount(opts?: { now?: () => number }) {
  const { default: turnBudgetExtension } = await import('../turn-budget');
  const handlers = new Map<string, Handler>();
  const fakePi = {
    on: (name: string, h: Handler) => {
      handlers.set(name, h);
    },
  } as unknown as ExtensionAPI;
  turnBudgetExtension(fakePi, {
    limits: { planNudgeInterval: 10, spinThreshold: 50, repeatWindow: 8, repeatThreshold: 6, spinStreakLimit: 3 },
    // 慢调用阈值拉高 ⇒ 避免「慢提示」干扰本文件对**归因**的断言。
    slowToolLimits: { slowCallMs: 10_000_000, budgetMs: 10_000_000, hardBudgetMs: 10_000_000 },
    ...(opts?.now ? { now: opts.now } : {}),
  });
  return { handlers };
}

function ctxOf(sessionId: string): ExtensionContext {
  return { sessionManager: { getSessionId: () => sessionId } } as unknown as ExtensionContext;
}

beforeEach(() => {
  __resetToolTiming();
});

/* ------------------------------------------------------------------ T6-1 */

describe('T6-1 —— 台账聚合正确（黑洞排最前）', () => {
  test('⭐⭐⭐ 同一工具多次调用 ⇒ 次数 / 累计 / 最长都对', () => {
    recordToolTiming('s1', 'powershell', 1000);
    recordToolTiming('s1', 'powershell', 3000);
    recordToolTiming('s1', 'read', 500);

    const summary = getToolTimingSummary('s1');
    expect(summary).not.toBeNull();
    expect(summary!.totalMs).toBe(4500);
    const pw = summary!.entries.find((e) => e.tool === 'powershell');
    expect(pw?.count).toBe(2);
    expect(pw?.totalMs).toBe(4000);
    expect(pw?.maxMs).toBe(3000);
  });

  test('⭐⭐ 排序：按累计耗时降序（黑洞在前）', () => {
    recordToolTiming('s1', 'read', 100);
    recordToolTiming('s1', 'powershell', 9000);
    const summary = getToolTimingSummary('s1')!;
    expect(summary.entries[0]?.tool).toBe('powershell');
  });

  test('⭐⭐ 拿不到耗时不许充数（`ms <= 0` 不记）', () => {
    recordToolTiming('s1', 'powershell', 0);
    recordToolTiming('s1', 'powershell', -5);
    expect(getToolTimingSummary('s1')).toBeNull();
  });

  test('⭐⭐ 不同 key 互不串账', () => {
    recordToolTiming('s1', 'powershell', 1000);
    recordToolTiming('s2', 'read', 1000);
    expect(getToolTimingSummary('s1')?.totalMs).toBe(1000);
    expect(getToolTimingSummary('s2')?.totalMs).toBe(1000);
    expect(getToolTimingSummary('s3')).toBeNull();
  });

  test('⭐⭐ 清账 ⇒ 归因只讲「这一单」', () => {
    recordToolTiming('s1', 'powershell', 1000);
    clearToolTiming('s1');
    expect(getToolTimingSummary('s1')).toBeNull();
  });
});

/* ------------------------------------------------------------------ T6-2 */

describe('T6-2 —— 人话小节', () => {
  test('⭐⭐⭐ 小节必须说清「哪个工具 / 几次 / 最长多久」', () => {
    recordToolTiming('s1', 'powershell', 2110_000);
    recordToolTiming('s1', 'powershell', 2020_000);
    const text = formatToolTimingSummary(getToolTimingSummary('s1'));
    expect(text).toContain('耗时归因');
    expect(text).toContain('powershell');
    expect(text).toContain('2 次');
    expect(text).toContain('68分50秒'); // 4130s 累计
    expect(text).toContain('35分10秒'); // 最长单次 = 2110s
  });

  test('⭐⭐ 没有归因 ⇒ 不出小节（不许渲染空壳）', () => {
    expect(formatToolTimingSummary(null)).toBe('');
    expect(formatToolTimingSummary({ totalMs: 0, entries: [] })).toBe('');
  });

  test('⭐⭐ 工具多了只列前 5 个，其余折叠（不许把 CEO 上下文撑爆）', () => {
    for (let i = 0; i < 8; i += 1) recordToolTiming('s1', `tool-${i}`, 1000);
    const text = formatToolTimingSummary(getToolTimingSummary('s1'));
    expect(text).toContain('另有 3 种工具');
  });
});

/* ------------------------------------------------------------------ T6-3 */

describe('T6-3 —— ⭐ 扩展级埋点真的在工作', () => {
  test('⭐⭐⭐ tool_call → tool_result ⇒ 台账里出现**对的工具名与耗时**', async () => {
    let clock = 1_000;
    const { handlers } = await mount({ now: () => clock });
    const sid = 'sid-timing-1';
    const ctx = ctxOf(sid);

    await handlers.get('tool_call')!({ toolCallId: 'c1', toolName: 'powershell', input: {} }, ctx);
    clock += 2_110_000; // 真机：一次全量 web 测试 2110s
    await handlers.get('tool_result')!({ toolCallId: 'c1', isError: false, content: [] }, ctx);

    const summary = getToolTimingSummary(sid);
    expect(summary).not.toBeNull();
    expect(summary!.totalMs).toBe(2_110_000);
    // ⭐ 工具名必须来自 `tool_call`（`tool_result` 不带名字 ⇒ 记错了就会变成 unknown）。
    expect(summary!.entries[0]?.tool).toBe('powershell');
    expect(summary!.entries[0]?.count).toBe(1);

    clearTurnBudgetState(sid);
  });

  test('⭐⭐⭐ 并行调用按 id 精确配对（不串号）', async () => {
    let clock = 1_000;
    const { handlers } = await mount({ now: () => clock });
    const sid = 'sid-timing-2';
    const ctx = ctxOf(sid);

    await handlers.get('tool_call')!({ toolCallId: 'a', toolName: 'powershell', input: {} }, ctx);
    await handlers.get('tool_call')!({ toolCallId: 'b', toolName: 'read', input: {} }, ctx);
    clock += 3_000; // a 跑完了（t=4000）
    await handlers.get('tool_result')!({ toolCallId: 'a', isError: false, content: [] }, ctx);
    clock += 7_000; // b 还在跑（t=11000）
    await handlers.get('tool_result')!({ toolCallId: 'b', isError: false, content: [] }, ctx);

    const summary = getToolTimingSummary(sid)!;
    // ⭐ 各自的**墙钟**（不是「从结果到结果」）⇒ a=3s、b=10s（b 从 t=1000 就在跑）。
    expect(summary.entries.find((e) => e.tool === 'powershell')?.totalMs).toBe(3_000);
    expect(summary.entries.find((e) => e.tool === 'read')?.totalMs).toBe(10_000);

    clearTurnBudgetState(sid);
  });
});

/* ------------------------------------------------------------------ T6-4 */

describe('T6-4 —— 接线守卫（四段链路都在）', () => {
  test('⭐⭐⭐ 扩展 → 台账：turn-budget 必须调 recordToolTiming', () => {
    const code = readFileSync(join(EXT_DIR, 'turn-budget.ts'), 'utf-8');
    expect(code).toContain('recordToolTiming(');
    // ⭐ 工具名必须在 tool_call 时**先存下来**（tool_result 不带 toolName）。
    expect(code).toContain('toolNames');
  });

  test('⭐⭐⭐ 侧写 → 台账：pi-runtime 必须「开回合清账 + 回合末读账」', () => {
    const code = readFileSync(join(EXT_DIR, '..', 'pi-runtime.ts'), 'utf-8');
    expect(code).toContain('clearToolTiming(');
    expect(code).toContain('getToolTimingSummary(');
  });

  test('⭐⭐⭐ 派工 → 报告：timing 必须进报告并被渲染', () => {
    const asyncCode = readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8');
    expect(asyncCode).toContain('timing');
    const textCode = readFileSync(join(EXT_DIR, 'dispatch-report-text.ts'), 'utf-8');
    expect(textCode).toContain('formatToolTimingSummary');
  });

  test('⭐⭐ 耗时的人话格式**只有一份实现**（不许两处各写一遍）', () => {
    const timingCode = readFileSync(join(EXT_DIR, 'tool-timing.ts'), 'utf-8');
    const slowCode = readFileSync(join(EXT_DIR, 'slow-tool-guard.ts'), 'utf-8');
    expect(timingCode).toContain('export function formatDurationMs');
    // slow-tool-guard 只许 import + re-export，不许再写一份实现。
    expect(slowCode).not.toMatch(/export function formatDurationMs/);
    expect(slowCode).toContain("from './tool-timing'");
  });
});

/* ------------------------------------------------------------------ T6-5 */

describe('T6-5 —— ⭐ 端到端：派工回报里出现「耗时归因」', () => {
  test('⭐⭐⭐ 员工回合带回归因 ⇒ 回报正文里有「耗时归因」与黑洞工具名', async () => {
    const persisted: string[] = [];
    const handle = startAsyncDispatch({
      sessionKey: 'ceo-sess',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      request: { prompt: '干活' },
      deps: {
        promptEmployee: async () => ({
          success: true,
          reply: '干完了',
          timing: {
            totalMs: 4_130_000,
            entries: [
              { tool: 'powershell', count: 2, totalMs: 4_130_000, maxMs: 2_110_000 },
              { tool: 'read', count: 12, totalMs: 3_000, maxMs: 500 },
            ],
          },
        }),
        publish: () => {},
        persist: async (_key, _report, text) => {
          persisted.push(text);
        },
      },
    });
    await handle.done;

    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toContain('耗时归因');
    expect(persisted[0]).toContain('powershell');
    expect(persisted[0]).toContain('干完了');
  });

  test('⭐⭐ 没有归因 ⇒ 回报正文**不出现**归因小节（不许渲染空壳）', () => {
    const text = renderDispatchReportText({
      dispatchId: 'd1',
      sessionKey: 's',
      employeeId: 'e',
      employeeName: 'Lisa',
      ok: true,
      reply: '干完了',
      durationMs: 10,
      at: new Date().toISOString(),
    });
    expect(text).toContain('干完了');
    expect(text).not.toContain('耗时归因');
  });
});
