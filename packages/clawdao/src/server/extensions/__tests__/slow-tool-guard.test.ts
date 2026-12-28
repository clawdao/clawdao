/**
 * extensions/__tests__/slow-tool-guard.test.ts — v1.0.39 / plan 190 ②
 * **慢调用守卫**（时间维度，与空转判据正交）。
 *
 * ## 真机取证（本测试的判据来源）
 *
 * 2026-12-13 解析 `~/ClawDao/sessions/*.jsonl` 的 `durationMs`：
 *
 * | 派工 | 墙钟 | 工具执行 | 头号黑洞 |
 * |---|---|---|---|
 * | `b66a95b4` | 83.1 min | 89% | 一次全量 web 测试 **2110s** |
 * | `be4b988f` | 105.7 min | 95% | 两次被砍的全量测试 **1800s + 1700s** |
 * | `d3df86bd` | 7.1 min | 76% | 一条 `grep -rn` **300.3s**（撞超时被砍） |
 *
 * 这些时间黑洞**每一条都只产生 1 次工具调用** ⇒ 空转守卫（同一指纹 ≥6 次）
 * **一次都没响** ⇒ 必须补一维「按墙钟算」的判据。
 *
 * ## 覆盖
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | S-P1 | 单次慢 ⇒ **只提示不拦**（长构建合法） |
 * | S-P2 | 累计超软预算 ⇒ level 1（提示，仍不拦） |
 * | S-P3 | 累计超硬预算 ⇒ level 2（**拦一次**） |
 * | S-P4 | ⭐ **只统计工具耗时，不统计 LLM 推理时间** |
 * | S-P5 | 并行工具按 `toolCallId` **精确配对**（不串号） |
 * | S-P6 | 拦截后 `turn_end` **先给写结论的机会**，再结束**本回合**（不结束会话） |
 */
import { describe, expect, test } from 'bun:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  createSlowToolState,
  evaluateSlowTool,
  formatDurationMs,
  readSlowToolLimits,
  takeToolDuration,
  trackToolStart,
  DEFAULT_SLOW_TOOL_LIMITS,
  type SlowToolLimits,
} from '../slow-tool-guard';
import { clearTurnBudgetState } from '../turn-budget';

const LIMITS: SlowToolLimits = {
  slowCallMs: 1_000,
  budgetMs: 5_000,
  hardBudgetMs: 10_000,
};

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

async function mount(opts?: { slowToolLimits?: SlowToolLimits }) {
  const { default: turnBudgetExtension } = await import('../turn-budget');
  const handlers = new Map<string, Handler>();
  const fakePi = {
    on: (name: string, h: Handler) => {
      handlers.set(name, h);
    },
  } as unknown as ExtensionAPI;
  turnBudgetExtension(fakePi, {
    limits: { planNudgeInterval: 10, spinThreshold: 50, repeatWindow: 8, repeatThreshold: 6, spinStreakLimit: 3 },
    slowToolLimits: opts?.slowToolLimits ?? LIMITS,
  });
  return { handlers };
}

function ctxOf(sessionId: string): ExtensionContext {
  return { sessionManager: { getSessionId: () => sessionId } } as unknown as ExtensionContext;
}

/** 一次工具调用事件（带 `toolCallId`，与 SDK 真实形态一致）。 */
function call(id: string, toolName = 'bash'): unknown {
  return { toolCallId: id, toolName, input: { command: 'echo hi' } };
}

/** 一次工具结果事件。 */
function result(id: string, toolName = 'bash'): unknown {
  return { toolCallId: id, toolName, isError: false, content: [{ type: 'text', text: 'ok' }] };
}

describe('S-P1 — 单次慢：只提示不拦', () => {
  test('⭐ 单次 3s（阈值 1s）⇒ level 0 + 有提示文案，但**没有** reason（不拦）', () => {
    const state = createSlowToolState();
    const verdict = evaluateSlowTool(state, LIMITS, 3_000);
    expect(verdict.triggered).toBe(true);
    expect(verdict.level).toBe(0);
    expect(verdict.hint).toContain('这条命令花了');
    expect(verdict.reason).toBeUndefined();
  });

  test('⭐ 未超时 ⇒ 完全不触发', () => {
    const state = createSlowToolState();
    const verdict = evaluateSlowTool(state, LIMITS, 500);
    expect(verdict.triggered).toBe(false);
    expect(verdict.hint).toBeUndefined();
  });

  test('提示文案必须给出更快的替代做法（模型要知道往哪改）', () => {
    const state = createSlowToolState();
    const verdict = evaluateSlowTool(state, LIMITS, 3_000);
    expect(verdict.hint).toContain('git grep');
  });
});

describe('S-P2 — 累计超软预算：提示，仍不拦', () => {
  test('⭐ 累计 6s（软预算 5s）⇒ level 1，有提示、无 reason', () => {
    const state = { ...createSlowToolState(), slowToolMs: 6_000, slowToolCalls: 3 };
    const verdict = evaluateSlowTool(state, LIMITS, 1_000);
    expect(verdict.level).toBe(1);
    expect(verdict.hint).toContain('已累计');
    expect(verdict.reason).toBeUndefined();
  });
});

describe('S-P3 — 累计超硬预算：拦一次', () => {
  test('⭐ 累计 12s（硬预算 10s）⇒ level 2 + reason（拦的理由）', () => {
    const state = { ...createSlowToolState(), slowToolMs: 12_000, slowToolCalls: 5 };
    const verdict = evaluateSlowTool(state, LIMITS, 1_000);
    expect(verdict.level).toBe(2);
    expect(verdict.reason).toContain('已完成什么');
  });

  test('⭐ 硬预算优先于软预算（不返回 level 1）', () => {
    const state = { ...createSlowToolState(), slowToolMs: 99_000 };
    expect(evaluateSlowTool(state, LIMITS, 0).level).toBe(2);
  });
});

describe('S-P4 — 只统计工具耗时，不统计 LLM 推理', () => {
  test('⭐ 判据只看 `slowToolMs`（工具累计），推理时间不进这个字段', () => {
    const state = createSlowToolState();
    // 「模型想了 5 分钟」不会体现在 slowToolMs 上 ⇒ 不该触发。
    expect(evaluateSlowTool(state, LIMITS, 0).triggered).toBe(false);
    expect(state.slowToolMs).toBe(0);
  });

  test('默认阈值与 env 口径', () => {
    expect(DEFAULT_SLOW_TOOL_LIMITS.slowCallMs).toBe(60_000);
    expect(DEFAULT_SLOW_TOOL_LIMITS.budgetMs).toBe(600_000);
    expect(DEFAULT_SLOW_TOOL_LIMITS.hardBudgetMs).toBe(1_200_000);
    expect(readSlowToolLimits({ CLAWDAO_SLOW_TOOL_MS: '0' } as Record<string, string>).slowCallMs)
      .toBe(DEFAULT_SLOW_TOOL_LIMITS.slowCallMs);
    expect(readSlowToolLimits({ CLAWDAO_SLOW_TOOL_MS: '5000' } as Record<string, string>).slowCallMs).toBe(5_000);
  });
});

describe('S-P5 — 并行工具按 toolCallId 精确配对', () => {
  test('⭐ 两个并行调用 ⇒ 各自的耗时不能串号', () => {
    const tracker = new Map<string, number>();
    trackToolStart(tracker, 'tc-a', 1_000);
    trackToolStart(tracker, 'tc-b', 2_000);
    // tc-b 先返回（耗时 500ms）
    expect(takeToolDuration(tracker, 'tc-b', 2_500)).toBe(500);
    // tc-a 后返回（耗时 3000ms）
    expect(takeToolDuration(tracker, 'tc-a', 4_000)).toBe(3_000);
    expect(tracker.size).toBe(0);
  });

  test('未知 id ⇒ 0（宁可不计也不误计）', () => {
    const tracker = new Map<string, number>();
    trackToolStart(tracker, 'tc-a', 1_000);
    expect(takeToolDuration(tracker, 'tc-zzz', 9_000)).toBe(0);
  });

  test('无 id 且在途恰好一条 ⇒ 兜底归属（单工具场景）', () => {
    const tracker = new Map<string, number>();
    trackToolStart(tracker, 'tc-a', 1_000);
    expect(takeToolDuration(tracker, undefined, 3_000)).toBe(2_000);
  });

  test('无 id 且在途多条 ⇒ 不归属（并发时无法确定）', () => {
    const tracker = new Map<string, number>();
    trackToolStart(tracker, 'tc-a', 1_000);
    trackToolStart(tracker, 'tc-b', 2_000);
    expect(takeToolDuration(tracker, undefined, 9_000)).toBe(0);
  });
});

describe('S-P6 — 扩展级接线：提示 / 拦截 / 回合收尾', () => {
  test('⭐ 单次慢 ⇒ tool_result 里出现提示（且不拦这次调用）', async () => {
    const { handlers } = await mount({
      slowToolLimits: { slowCallMs: 1, budgetMs: 1_000_000, hardBudgetMs: 2_000_000 },
    });
    const ctx = ctxOf('s-slow-1');
    clearTurnBudgetState('s-slow-1');
    await handlers.get('tool_call')!(call('tc-1'), ctx);
    await new Promise((r) => setTimeout(r, 20));
    const res = await handlers.get('tool_result')!(result('tc-1'), ctx);
    expect(JSON.stringify(res)).toContain('这条命令花了');
  });

  test('⭐ 累计超硬预算 ⇒ 下一次 tool_call 被拦（带理由）', async () => {
    const { handlers } = await mount({
      slowToolLimits: { slowCallMs: 1, budgetMs: 5, hardBudgetMs: 10 },
    });
    const ctx = ctxOf('s-slow-2');
    clearTurnBudgetState('s-slow-2');
    // 累计 30ms 的工具耗时（每次 30ms）
    for (let i = 0; i < 3; i++) {
      await handlers.get('tool_call')!(call(`tc-${i}`), ctx);
      await new Promise((r) => setTimeout(r, 12));
      await handlers.get('tool_result')!(result(`tc-${i}`), ctx);
    }
    const blocked = await handlers.get('tool_call')!(call('tc-final'), ctx);
    expect(JSON.stringify(blocked)).toContain('block');
    expect(JSON.stringify(blocked)).toContain('已完成什么');
  });

  test('⭐ 拦截后 turn_end 先给写结论的机会，再结束**本回合**（不结束会话）', async () => {
    const { handlers } = await mount({
      slowToolLimits: { slowCallMs: 1, budgetMs: 5, hardBudgetMs: 10 },
    });
    const ctx = ctxOf('s-slow-3');
    clearTurnBudgetState('s-slow-3');
    for (let i = 0; i < 3; i++) {
      await handlers.get('tool_call')!(call(`tc-${i}`), ctx);
      await new Promise((r) => setTimeout(r, 12));
      await handlers.get('tool_result')!(result(`tc-${i}`), ctx);
    }
    await handlers.get('tool_call')!(call('tc-final'), ctx); // 被拦
    // 第一次 turn_end ⇒ 给结论机会（undefined = 不结束）
    const first = await handlers.get('turn_end')!({}, ctx);
    expect(first).toBeUndefined();
    // ⭐ 模型**又调了一次工具** ⇒ 重新被拦（与空转守卫同一套「结论机会」机制）
    const blockedAgain = await handlers.get('tool_call')!(call('tc-final-2'), ctx);
    expect(JSON.stringify(blockedAgain)).toContain('block');
    // 第二次 turn_end ⇒ 结束**本回合**（不结束会话）
    const second = await handlers.get('turn_end')!({}, ctx);
    expect(JSON.stringify(second)).toContain('continue');
  });

  test('⭐ 模型只写结论、不再调工具 ⇒ 回合**正常结束**（不被强行掐断）', async () => {
    const { handlers } = await mount({
      slowToolLimits: { slowCallMs: 1, budgetMs: 5, hardBudgetMs: 10 },
    });
    const ctx = ctxOf('s-slow-4');
    clearTurnBudgetState('s-slow-4');
    for (let i = 0; i < 3; i++) {
      await handlers.get('tool_call')!(call(`tc-${i}`), ctx);
      await new Promise((r) => setTimeout(r, 12));
      await handlers.get('tool_result')!(result(`tc-${i}`), ctx);
    }
    await handlers.get('tool_call')!(call('tc-final'), ctx); // 被拦
    const first = await handlers.get('turn_end')!({}, ctx);
    expect(first).toBeUndefined();
    // 模型这次**没有**再调工具 ⇒ 回合正常收尾（不返回 continue:false）
    const second = await handlers.get('turn_end')!({}, ctx);
    expect(second).toBeUndefined();
  });
});

describe('formatDurationMs — 人话耗时', () => {
  test('ms / s / 分 三档', () => {
    expect(formatDurationMs(500)).toBe('500ms');
    expect(formatDurationMs(3_000)).toBe('3s');
    expect(formatDurationMs(65_000)).toBe('1分5秒');
  });
});
