/**
 * fix-25-long-turn-token-burn.test.ts — v1.0.33 / fix-25 守卫
 *
 * ## 这个文件钉住什么（2026-10-24 用户实测）
 *
 * 桌面端 CEO 一个「重构 + 修画布 bug」任务跑了 **3h35m / 356 次 assistant
 * 调用 / 369 次工具调用 / 累计 32,557,612 tokens**，用户连打 **6 次「继续」**
 * 每次都空手。取证对象：`~/ClawDao/sessions/ceo/ceo-1792748184382-3.jsonl`。
 *
 * ⭐ **三次死局逐条重放**（`estimate` = SDK 钳 `max_output_tokens` 用的那个数）：
 *
 * | 死局时刻 | estimate | available | max_output_tokens | provider 实收 |
 * |---|---|---|---|---|
 * | 21:09:13 | 126,445 | −2,541 | **16** | prompt 108,712 / output 16 |
 * | 21:31:43 | 129,002 | −5,098 | **16** | prompt 112,978 / output 16 |
 * | 10:44:56 | 131,561 | −7,657 | **16** | prompt 117,248 / output 16 |
 *
 * 六条守卫分别对应六个可判定的环节：
 *
 * | 守卫 | 环节 | 旧代码下必须红 |
 * |---|---|---|
 * | G1 | 折叠边界不许突破预算 | ✅ 红（整回合被保留 ⇒ 100k token） |
 * | G2 | 压缩后必须落进窗口 60% 以内 | ✅ 红 |
 * | G3 | 输出预算下限（headroom ≥ 2048） | ✅ 红（headroom 是负的） |
 * | G4 | 死局必须变成失败（不是沉默） | ✅ 红（证据被 context_edit 抹掉） |
 * | G5 | 回合级步数/时长预算 | ✅ 红（没有这层） |
 * | G6 | 三口径一致（我们的复刻 == SDK 真函数） | — 对齐守卫 |
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// ⭐ G6 用**SDK 的真函数**做对齐（`pi-ai` 的 exports 映射放行 `./utils/*`
// 与 `./api/*`）⇒ 我们的复刻一旦漂移立刻红。
import { estimateContextTokens as sdkEstimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options';
import {
  computeOutputHeadroom,
  estimateSdkContextTokens,
  pickContextForHeadroom,
  sdkEffectiveMaxOutputTokens,
  MIN_OUTPUT_BUDGET_TOKENS,
  SDK_CONTEXT_SAFETY_TOKENS,
} from '../sdk-context-budget';
import { findSafeCompactBoundary, planFold, DEFAULT_KEEP_RECENT_TOKENS } from '../auto-compact';
import {
  extractAssistantFailure,
  extractAssistantFailureFromEvents,
} from '../assistant-failure';
import {
  createTurnBudgetState,
  readTurnBudgetLimits,
  PLAN_TOOL_NAME,
} from '../extensions/turn-budget';

const CTX_WINDOW = 128_000;

/** 读 sidecar 源文件（守卫用）。 */
function readSource(rel: string): string {
  return readFileSync(join(import.meta.dir, '..', rel), 'utf-8');
}
// v1.0.33 / fix-27 —— 静态扫描必须先剥注释（否则命中「注释里的字面量」⇒ 假红）。
import { stripComments } from './helpers/strip-comments';

/* ── 夹具 ─────────────────────────────────────────────────────────── */

/** 一条带 provider 权威用量的 assistant（= SDK 的「陈旧基线」来源）。 */
function assistantWithUsage(totalTokens: number, timestamp: number) {
  return {
    role: 'assistant',
    timestamp,
    stopReason: 'toolUse',
    usage: {
      input: totalTokens - 50,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens,
    },
    content: [{ type: 'text' as const, text: 'ok' }],
  };
}

function userMessage(timestamp: number, chars = 9_000) {
  return {
    role: 'user',
    timestamp,
    content: [{ type: 'text' as const, text: 'x'.repeat(chars) }],
  };
}

function toolResultMessage(timestamp: number, chars = 2_000) {
  return {
    role: 'toolResult',
    timestamp,
    toolCallId: 'call-1',
    content: [{ type: 'text' as const, text: 'y'.repeat(chars) }],
  };
}

/** 一个「长回合」夹具：1 条 user + N 组 assistant/toolResult。 */
function longTurnEntries(pairs: number) {
  const entries: Array<{ id: string; role?: string; toolCallId?: string; toolCallIds?: string[] }> = [
    { id: 'u1', role: 'user' },
  ];
  for (let i = 0; i < pairs; i++) {
    entries.push({ id: `a${i}`, role: 'assistant', toolCallIds: [`c${i}`] });
    entries.push({ id: `r${i}`, role: 'toolResult', toolCallId: `c${i}` });
  }
  return entries;
}

/* ── G1：折叠边界不许突破预算 ─────────────────────────────────────── */

describe('G1 — 压缩边界必须守住预算（v1.0.33 / fix-25）', () => {
  test('一个回合里 50 组 toolResult：保留量不许跟着回合一起爆掉', () => {
    const entries = longTurnEntries(50);
    // 每条 4,000 字符 ≈ 1,000 token ⇒ 整段 ≈ 101,000 token
    const charLens = entries.map(() => 4_000);

    const boundary = findSafeCompactBoundary(entries, {
      keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
      entryChars: (_e, i) => charLens[i] ?? 0,
    });
    expect(boundary).toBeGreaterThan(0); // ⭐ 不能是 0（旧行为：整回合保留）

    const keptTokens = Math.ceil(
      charLens.slice(boundary).reduce((a, b) => a + b, 0) / 4,
    );
    // 允许「配对修复」把 owning assistant 一起带进来的一点点余量。
    expect(keptTokens).toBeLessThanOrEqual(DEFAULT_KEEP_RECENT_TOKENS * 1.5);
  });

  test('回退到 user 消息只在「这个回合本身就在预算内」时才允许', () => {
    const entries = longTurnEntries(50);
    const charLens = entries.map(() => 4_000);
    const boundary = findSafeCompactBoundary(entries, {
      keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
      entryChars: (_e, i) => charLens[i] ?? 0,
    });
    // 旧行为：§1b 无条件 return turnStart(=0) ⇒ 保留 101,000 token。
    const keptTokens = Math.ceil(
      charLens.slice(boundary).reduce((a, b) => a + b, 0) / 4,
    );
    expect(keptTokens).toBeLessThan(101_000);
  });
});

/* ── G2：压缩后必须落进窗口 60% 以内 ─────────────────────────────── */

describe('G2 — 压缩结果必须落进目标线（fix-25）', () => {
  test('planFold 的落点必须 ≤ 目标', () => {
    const entries = longTurnEntries(50);
    const charLens = entries.map(() => 4_000);
    const target = Math.floor(CTX_WINDOW * 0.6);

    const plan = planFold(entries, charLens, { targetTokens: target });
    expect(plan).not.toBeNull();
    expect(plan!.tokensAfter).toBeLessThanOrEqual(target);
    expect(plan!.withinTarget).toBe(true);
  });

  test('目标比常规预算还小时，预算阶梯必须能收紧', () => {
    const entries = longTurnEntries(50);
    const charLens = entries.map(() => 4_000);
    const target = 5_000;

    const plan = planFold(entries, charLens, { targetTokens: target });
    expect(plan).not.toBeNull();
    expect(plan!.tokensAfter).toBeLessThanOrEqual(target);
    expect(plan!.budget).toBeLessThan(DEFAULT_KEEP_RECENT_TOKENS);
  });
});

/* ── G3：输出预算下限 ─────────────────────────────────────────────── */

describe('G3 — 输出预算不许塌到 16（fix-25 的核心）', () => {
  test('复现真实死局：estimate 的基线是「上一轮」的权威用量', () => {
    // 2026-10-23 21:31 的真实头寸：base=123,888（上一条健康 assistant）
    // + trailing=2,557（user 消息）⇒ available 为负 ⇒ max_output_tokens=16。
    const messages = [
      assistantWithUsage(123_888, 1),
      userMessage(2, 9_000),
    ];
    const est = estimateSdkContextTokens(messages);
    expect(est.mode).toBe('usage-base');
    expect(est.usageTokens).toBe(123_888);
    expect(computeOutputHeadroom(CTX_WINDOW, est)).toBeLessThan(0);
    // ⭐ 16 = provider 侧的地板（`OPENAI_RESPONSES_MIN_OUTPUT_TOKENS`）。
    expect(sdkEffectiveMaxOutputTokens(CTX_WINDOW, est, 16_384)).toBe(16);
  });

  test('按 headroom 裁剪后必须有输出空间（旧代码只看 prompt 大小 ⇒ 裁了也白裁）', () => {
    const messages = [
      userMessage(1, 4_000),
      assistantWithUsage(123_888, 2), // ← 陈旧基线（上一轮的权威用量）
      toolResultMessage(3, 2_000),
      userMessage(4, 9_000), // ← 当前回合
    ];

    // 旧逻辑：prompt 估算只有 ~3,750 token ⇒ 远低于预算 ⇒ **一点都不裁**
    // ⇒ 基线仍是 123,888 ⇒ headroom 仍是负的。
    const before = estimateSdkContextTokens(messages);
    expect(computeOutputHeadroom(CTX_WINDOW, before)).toBeLessThan(0);

    // 新逻辑：按 headroom 选裁剪点 ⇒ 把带陈旧用量的老回合丢掉。
    const picked = pickContextForHeadroom(messages, CTX_WINDOW, MIN_OUTPUT_BUDGET_TOKENS);
    expect(picked.messages).not.toBe(messages);
    expect(picked.headroom).toBeGreaterThanOrEqual(MIN_OUTPUT_BUDGET_TOKENS);
    expect(computeOutputHeadroom(CTX_WINDOW, picked.estimate)).toBeGreaterThanOrEqual(
      MIN_OUTPUT_BUDGET_TOKENS,
    );
  });

  test('headroom 充足时不该动消息', () => {
    const messages = [userMessage(1, 1_000), assistantWithUsage(8_000, 2)];
    const picked = pickContextForHeadroom(messages, CTX_WINDOW, MIN_OUTPUT_BUDGET_TOKENS);
    expect(picked.messages).toBe(messages);
    expect(picked.droppedGroups).toBe(0);
  });
});

/* ── G4：死局必须变成失败（不是沉默） ─────────────────────────────── */

describe('G4 — 死局不能沉默（fix-25）', () => {
  test('从事件流里能识别「16 token 空转」', () => {
    // 真实数据（2026-10-23 21:31:43）：
    // {stopReason:'length', usage:{input:112792, output:16, reasoning:16, totalTokens:112994}}
    const events = [
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'length',
          usage: { output: 16, reasoning: 16, totalTokens: 112_994 },
        },
      },
    ];
    const failure = extractAssistantFailureFromEvents(events, CTX_WINDOW);
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('truncated');
    expect(failure!.cause).toBe('context');
    expect(failure!.message).toContain('上下文');
  });

  test('SDK 自己的恢复失败 ⇒ 直接报出死因', () => {
    const events = [
      {
        type: 'compaction_end',
        errorMessage:
          'Truncated response recovery failed after one compact-and-retry attempt.',
      },
    ];
    const failure = extractAssistantFailureFromEvents(events, CTX_WINDOW);
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('error');
    expect(failure!.message).toContain('compact-and-retry');
  });

  test('⭐ 旧路径必须漏报（这正是「打继续却空手」的根因）', () => {
    // SDK 的 `context_edit {replacement:null}` 把截断的 assistant 整个移出
    // `session.messages` ⇒ 只剩上一条**健康** assistant。
    const projectedMessages = [assistantWithUsage(123_888, 1)];
    expect(extractAssistantFailure(projectedMessages, CTX_WINDOW)).toBeNull();

    // 而事件流里证据还在 ⇒ 能判出来。
    const events = [
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'length',
          usage: { output: 16, totalTokens: 112_994 },
        },
      },
    ];
    expect(extractAssistantFailureFromEvents(events, CTX_WINDOW)).not.toBeNull();
  });
});

/* ── G5：回合级预算 ──────────────────────────────────────────────── */

describe('G5 — 回合级步数/时长预算（fix-25 W3）', () => {
  const limits = readTurnBudgetLimits({});

  test('⭐⭐ v1.0.33 / fix-27 W7：默认**不再有**步数/时长阈值（终止判据只剩空转）', () => {
    // 2026-10-24 用户反馈：「工具步数上限」把长任务腰斩，而任务并没有干完
    // （模型自己写了「尚未落盘的东西」清单）⇒ 阈值放宽。
    // 放宽的底气来自 fix-26：每步上下文从 ~88k 压到 ~50k。
    // ⭐ v1.0.33 / fix-27 W7 —— **步数与时长不再是终止条件** ⇒
    //   连阈值本身都不存在了（不是调大，是移除）。
    expect(
      (limits as unknown as Record<string, unknown>).maxSteps,
      '步数阈值仍存在 ⇒ 可能又被当终止条件用（fix-27 W7 已移除）',
    ).toBeUndefined();
    expect(
      (limits as unknown as Record<string, unknown>).maxDurationMs,
      '时长阈值仍存在 ⇒ 可能又被当终止条件用（fix-27 W7 已移除）',
    ).toBeUndefined();
  });

  // ⭐⭐ v1.0.33 / fix-27 W7 —— **契约变更**：步数与时长**都不再是终止条件**。
  //
  // 2026-10-25 用户实测（真机截图）：259 步的**正常**长任务（读 129 文件 /
  // 跑 118 命令 / 更新 **11** 次计划）被「200 步上限」腰斩 ⇒
  // 「P2-T3 的代码尚未落盘」。⇒ 步数/时长与「空转」无关（空转判据在
  // spin-guard.ts）⇒ 用户要求：**「时长也应该去掉，应该判断真实的结果或原因」**。
  //
  // ⇒ 终止判据**只剩空转**；步数/时长的阈值**连存在都不存在了**。
  test('步数与时长 ⇒ **不再是终止条件**（源码里不许再有 exhausted 分支）', async () => {
    const src = stripComments(readSource('extensions/turn-budget.ts'));
    expect(
      src,
      '回合治理里还在判步数/时长 ⇒ 会再次腰斩长任务（2026-10-25 实测 259 步被砍）',
    ).not.toContain('evaluateTurnBudget');
    expect(src, '步数/时长阈值必须已移除（不是调大）').not.toContain('DEFAULT_MAX_TURN_STEPS');
    expect(src, '步数/时长阈值必须已移除（不是调大）').not.toContain('DEFAULT_MAX_TURN_MS');
    expect(
      src,
      '只允许空转判据作为终止条件（spin-guard.ts）',
    ).toContain('evaluateSpin');
  });

  test('⭐ 时长超限 ⇒ **也不再耗尽**（24 小时的 /goal 与后台训练不能被打断）', () => {
    const state = createTurnBudgetState(0);
    // ⭐ 2026-10-25 用户要求：「时长也应该去掉，应该判断真实的结果或原因」。
    //   ⇒ 时长**不再**是终止条件（真·空转由 spin-guard.ts 负责）。
    const verdict = (state as unknown as { exhausted?: boolean }).exhausted;
    expect(
      verdict,
      '回合状态里不该再有「exhausted」⇒ 时长/步数都不是终止条件了',
    ).toBeUndefined();
  });


  test('⭐ 回合状态里不再有「exhausted」⇒ 步数/时长都不是终止条件', () => {
    const state = createTurnBudgetState(0);
    state.steps = 5;
    expect(
      (state as unknown as Record<string, unknown>).exhausted,
      '回合状态里不该再有 exhausted（预算终止机制已在 fix-27 W7 移除）',
    ).toBeUndefined();
  });

  test('⭐ 步数/时长的 env **不再被读取**（它们不再是终止条件）', () => {
    const custom = readTurnBudgetLimits({
      CLAWDAO_TURN_MAX_STEPS: '12',
      CLAWDAO_TURN_MAX_MS: '60000',
    });
    expect(
      (custom as unknown as Record<string, unknown>).maxSteps,
      'CLAWDAO_TURN_MAX_STEPS 不该再被读取（留着会让人误以为还能配终止阈值）',
    ).toBeUndefined();
    expect((custom as unknown as Record<string, unknown>).maxDurationMs).toBeUndefined();

    // ⭐ 空转阈值仍可配（这才是真正的终止判据）。
    const spin = readTurnBudgetLimits({ CLAWDAO_SPIN_THRESHOLD: '12' });
    expect(spin.spinThreshold).toBe(12);
    // 非法值 ⇒ 用默认（不许因为 env 写错就关掉护栏）
    const bad = readTurnBudgetLimits({ CLAWDAO_SPIN_THRESHOLD: 'abc' });
    expect(bad.spinThreshold).toBeGreaterThan(0);
  });
});

/* ── G6：三口径一致（我们的复刻 == SDK 的真函数） ─────────────────── */

describe('G6 — 口径必须与 SDK 对齐（fix-25）', () => {
  const cases: Array<{ name: string; messages: unknown[] }> = [
    {
      name: 'usage-base（有 provider 权威用量）',
      messages: [
        userMessage(1, 4_000),
        assistantWithUsage(60_000, 2),
        toolResultMessage(3, 2_000),
        userMessage(4, 9_000),
      ],
    },
    {
      name: 'usage-base（带 thinking 块的 assistant）',
      messages: [
        {
          role: 'assistant',
          timestamp: 2,
          stopReason: 'toolUse',
          usage: { input: 1_000, output: 20, cacheRead: 30_000, cacheWrite: 0, totalTokens: 31_020 },
          content: [
            { type: 'thinking', thinking: 'z'.repeat(3_000) },
            { type: 'toolCall', name: 'bash', arguments: { command: 'ls -la' } },
          ],
        },
        userMessage(3, 1_200),
      ],
    },
    {
      name: 'fallback-sum（没有可用基线）',
      messages: [
        { role: 'assistant', timestamp: 1, stopReason: 'error', usage: { totalTokens: 0 }, content: [] },
        userMessage(2, 5_000),
      ],
    },
    {
      name: 'system 消息（sections 文本）',
      messages: [
        {
          role: 'system',
          timestamp: 0,
          content: '',
          sections: { preamble: 'p'.repeat(2_000), instructions: 'i'.repeat(500) },
        },
        userMessage(1, 3_000),
      ],
    },
  ];

  for (const c of cases) {
    test(`estimate 与 SDK 真函数一致：${c.name}`, () => {
      const ours = estimateSdkContextTokens(c.messages);
      const theirs = sdkEstimateContextTokens(c.messages as never);
      expect(ours.tokens).toBe(theirs.tokens);
      expect(ours.mode).toBe(
        theirs.lastUsageIndex !== null ? 'usage-base' : 'fallback-sum',
      );
    });
  }

  test('headroom 与 SDK 的 clamp 口径一致', () => {
    const messages = [
      assistantWithUsage(123_888, 1),
      userMessage(2, 9_000),
    ];
    const est = estimateSdkContextTokens(messages);
    const model = { contextWindow: CTX_WINDOW, maxTokens: 16_384 };
    const sdkClamped = clampMaxTokensToContext(model as never, messages as never, 16_384);
    const ours = Math.max(1, Math.min(16_384, computeOutputHeadroom(CTX_WINDOW, est)));
    expect(ours).toBe(sdkClamped);
    // ⭐ 这个夹具就是真实死局：clamp 塌到 1 ⇒ provider 侧兜底到 16。
    expect(sdkClamped).toBe(1);
    expect(SDK_CONTEXT_SAFETY_TOKENS).toBe(4096);
  });
});
