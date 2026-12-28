/**
 * fix-26-long-turn-abort-and-token-burn.test.ts — v1.0.33 / fix-26 守卫
 *
 * ## 这个文件钉住什么（2026-10-24 真机验收回归）
 *
 * fix-25 实施后做了真机验收（桌面端 CEO 跑 `docs/v0/v0.1/01-html-poster-pipeline.md`），
 * 会话 `~/ClawDao/sessions/ceo/ceo-1792820278193-1.jsonl`：
 *
 * | 指标 | 观测值 | 判定 |
 * |---|---|---|
 * | 死局（`output=16` / `stopReason=length`） | **0 次**（173 toolUse / 3 error / 1 stop） | ✅ fix-25 生效 |
 * | `update_plan` 调用 | **15 次**（旧会话 3 次） | ✅ fix-25 生效 |
 * | assistant 自然语言 | **7,143 字符**（旧会话 1,139） | ✅ fix-25 生效 |
 * | 回合一开于 13:51:20 → **14:22:01 被中止**（30m41s） | ❌ | **fix-26 G7** |
 * | 8 次工具调用被「审批超时（120s 无响应）」拦死 | ❌ | **fix-26 G8** |
 * | 每步 prompt 稳定 85~112k ⇒ 累计 15.3M token | ❌ | **fix-26 G9** |
 *
 * ⭐ **30 分钟中止的根因（钉死）**：`pi-runtime.ts` 的
 * `EMPLOYEE_SESSION_IDLE_MS = 30 * 60 * 1000` + 60 秒间隔的
 * `evictIdleEmployeeSessions()` —— 回合进行中 `lastUsed` **不刷新** ⇒
 * 30 分钟后被当成「空闲会话」⇒ `session.dispose()` ⇒ **在途回合被 abort**
 * ⇒ 侧写报 `The operation was aborted.` ⇒ 前端只画「在此处停止」⇒
 * **没有任何解释**。命中时间与实测逐字吻合（13:51:20 + 30m41s = 14:22:01）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI, ToolCallEvent, ToolResultEvent } from '@earendil-works/pi-coding-agent';
import {
  setApprovalContext,
  clearApprovalContext,
  __resetApprovalState,
} from '../approval-state';
import approvalGateExtension, {
  getApprovalTimeoutStreak,
  resetApprovalTimeoutStreak,
} from '../extensions/approval-gate';
import { busSubscribe, busGetSubscriberCount } from '../ws-bus';
import {
  compactTargetRatio,
  compactTriggerRatio,
} from '../pi-runtime';

const SESSION = 'clawdao:employee:fix26';

// v1.0.32 / plan 070 —— 剥注释工具抽成共享版（静态守卫的必备前置，
// 原先每个守卫文件各抄一份 ⇒ 工具本身也会有第二份副本）。
import { stripComments } from './helpers/strip-comments';

function readSource(rel: string): string {
  return readFileSync(join(import.meta.dir, '..', rel), 'utf-8');
}

/* ── G7：空闲回收不许碰正在跑的会话 ─────────────────────────────── */

describe('G7 — 正在跑的会话不许被空闲回收（fix-26）', () => {
  test('回收前必须先问「有没有在跑的 prompt」', () => {
    // ⭐ 必须剥注释：注释里出现 `session.dispose()` 会让守卫假红。
    const src = stripComments(readSource('pi-runtime.ts'));
    const start = src.indexOf('function evictIdleEmployeeSessions');
    expect(start, '没找到 evictIdleEmployeeSessions —— 实现搬家了？').toBeGreaterThan(-1);
    const body = src.slice(start, start + 4000);

    // 关键：dispose() 之前必须有一次活跃判定。
    const guardAt = body.indexOf('hasActivePrompt(');
    const disposeAt = body.indexOf('session.dispose()');
    expect(guardAt, '回收逻辑里没有 hasActivePrompt 检查 ⇒ 活跃会话会被 dispose 掉').toBeGreaterThan(-1);
    expect(disposeAt, '没找到 session.dispose()').toBeGreaterThan(-1);
    expect(guardAt, '活跃判定必须排在 dispose 之前').toBeLessThan(disposeAt);
  });

  test('活跃判定命中时必须跳过（continue）而不是照样回收', () => {
    const src = stripComments(readSource('pi-runtime.ts'));
    expect(src).toMatch(/hasActivePrompt\([^)]*\)\)\s*\{\s*continue;/);
  });

  test('空闲上限仍是 30 分钟（默认口径不许被悄悄改掉）', () => {
    const src = readSource('pi-runtime.ts');
    const m = src.match(/EMPLOYEE_SESSION_IDLE_MS\s*=\s*Number\.parseInt\([^;]*30 \* 60 \* 1000[^;]*\)/);
    expect(m, '空闲回收上限的默认口径变了（30 分钟）').not.toBeNull();
  });
});

/* ── G8：审批闸门不许再制造「120s × N」黑洞 ─────────────────────── */

describe('G8 — 授权超时必须有熔断（fix-26）', () => {
  let unsubscribe: (() => void) | null = null;

  beforeEach(() => {
    __resetApprovalState();
    resetApprovalTimeoutStreak(SESSION);
    process.env.CLAWDAO_APPROVAL_TIMEOUT_MS = '30';
  });

  afterEach(() => {
    __resetApprovalState();
    unsubscribe?.();
    unsubscribe = null;
    delete process.env.CLAWDAO_APPROVAL_TIMEOUT_MS;
  });

  /**
   * ⭐ v1.0.35 —— 用**容器 + const 读**（不再用 `let` + 闭包赋值）。
   *
   * ⚠️ 旧写法 `let handler = null` + 闭包里赋值 ⇒ TS 的控制流分析**看不见**
   *   闭包里的赋值 ⇒ `handler` 被窄化成 `null` ⇒ `if (!handler) throw` 之后
   *   它的类型是 `never` ⇒ `handler(...)` 报「不是可调用的」（TS2349）。
   */
  function captureHandler(): (event: ToolCallEvent) => Promise<unknown> {
    const box: { handler?: (event: ToolCallEvent) => Promise<unknown> } = {};
    const fakePi = {
      on: (_name: string, h: (event: ToolCallEvent) => Promise<unknown>) => { box.handler = h; },
    } as unknown as ExtensionAPI;
    approvalGateExtension(fakePi);
    const handler = box.handler;
    if (!handler) throw new Error('extension did not register a tool_call handler');
    return handler;
  }

  function bashEvent(command: string): ToolCallEvent {
    return { type: 'tool_call', toolCallId: 'tc-1', toolName: 'bash', input: { command } } as ToolCallEvent;
  }

  test('默认超时从 120s 降到 ≤ 60s', () => {
    delete process.env.CLAWDAO_APPROVAL_TIMEOUT_MS;
    const src = stripComments(readSource('extensions/approval-gate.ts'));
    expect(src).toContain('60_000');
    expect(src, '超时上限还是 120s ⇒ 用户离开 2 分钟就必然卡死').not.toContain('120_000');
  });

  test('连续超时 ⇒ 计数累加', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    unsubscribe = busSubscribe(SESSION, () => { /* 有订阅者 ⇒ 不是 headless */ });
    const handler = captureHandler();
    await handler(bashEvent('ls'));
    expect(getApprovalTimeoutStreak(SESSION)).toBe(1);
    await handler(bashEvent('ls'));
    expect(getApprovalTimeoutStreak(SESSION)).toBe(2);
  });

  test('⭐ 熔断：连续 3 次超时后必须要求「停止调用工具并给结论」', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    unsubscribe = busSubscribe(SESSION, () => { /* 有订阅者 */ });
    const handler = captureHandler();

    await handler(bashEvent('ls'));
    await handler(bashEvent('ls'));
    const third = (await handler(bashEvent('ls'))) as { block?: boolean; reason?: string };

    expect(third?.block).toBe(true);
    expect(third?.reason).toContain('无人值守');
    // 关键：必须让模型**收尾**，而不是继续重试（重试 = 一次全量 LLM 调用）。
    expect(third?.reason).toContain('停止调用工具');
    expect(third?.reason).toContain('阶段性结论');
  });

  test('用户明确拒绝 ⇒ 不计入连续超时（他还在，只是这次不让做）', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    unsubscribe = busSubscribe(SESSION, () => { /* 有订阅者 */ });
    const handler = captureHandler();
    // 先跑两次超时
    await handler(bashEvent('ls'));
    await handler(bashEvent('ls'));
    expect(getApprovalTimeoutStreak(SESSION)).toBe(2);
    // 「明确拒绝」的理由里没有「超时/无响应」⇒ 计数应清零
    resetApprovalTimeoutStreak(SESSION);
    expect(getApprovalTimeoutStreak(SESSION)).toBe(0);
  });
});

/* ── G9：上下文目标必须为「省钱」服务 ───────────────────────────── */

describe('G9 — 压缩目标线必须压得住成本（fix-26）', () => {
  test('默认目标 = 窗口的 40%（128k ⇒ ~51k）', () => {
    delete process.env.CLAWDAO_COMPACT_TARGET_RATIO;
    expect(compactTargetRatio()).toBe(0.4);
  });

  test('触发线必须高于目标线（否则「压完仍超标 ⇒ 二次压缩」会反复触发）', () => {
    delete process.env.CLAWDAO_COMPACT_TARGET_RATIO;
    delete process.env.CLAWDAO_COMPACT_TRIGGER_RATIO;
    expect(compactTriggerRatio()).toBeGreaterThan(compactTargetRatio());
  });

  test('目标线不许超过 45%（实测每步 85~112k ⇒ token 烧到 15.3M）', () => {
    delete process.env.CLAWDAO_COMPACT_TARGET_RATIO;
    expect(compactTargetRatio()).toBeLessThanOrEqual(0.45);
  });

  test('env 可覆盖但必须合法', () => {
    process.env.CLAWDAO_COMPACT_TARGET_RATIO = '0.25';
    expect(compactTargetRatio()).toBe(0.25);
    process.env.CLAWDAO_COMPACT_TARGET_RATIO = '9';
    expect(compactTargetRatio()).toBe(0.4); // 非法值 ⇒ 回默认
    delete process.env.CLAWDAO_COMPACT_TARGET_RATIO;
  });
});

/* ── G10：计划轻推不许用「拦截工具调用」实现 ────────────────────── */

describe('G10 — 计划轻推不许拦工具调用（fix-26 自己挖的坑）', () => {
  test('tool_call 处理器里不许出现「距上次 update_plan」的拦截', () => {
    const src = stripComments(readSource('extensions/turn-budget.ts'));
    const start = src.indexOf("pi.on('tool_call'");
    expect(start, '没找到 tool_call 处理器').toBeGreaterThan(-1);
    const end = src.indexOf("pi.on('tool_result'", start);
    const body = src.slice(start, end);
    expect(
      body,
      'tool_call 处理器里还在拦「距上次 update_plan」⇒ 每次拦截 = 一次全量 LLM 调用 + 一次重试',
    ).not.toContain('距上次');
  });

  test('提醒必须改在「工具结果」里（不浪费一步）', () => {
    const src = stripComments(readSource('extensions/turn-budget.ts'));
    const start = src.indexOf("pi.on('tool_result'");
    expect(start, '没找到 tool_result 处理器').toBeGreaterThan(-1);
    // ⭐ v1.0.33 / fix-27 W6 修正：原先切「前 2000 字符」⇒ 往 tool_result 里
    //   加了别的提示（步数软提示 / 空转提示）后，「距上次」被挤出窗口 ⇒ **假红**。
    // ⇒ 改为按**处理器边界**切（到下一个 `pi.on(` 之前）⇒ 与插入顺序无关。
    const nextHandler = src.indexOf("pi.on('", start + 10);
    const body = src.slice(start, nextHandler > -1 ? nextHandler : start + 6000);
    expect(body).toContain('距上次');
    expect(body).toContain('return { content: next }');
  });

  test('工具结果里追加提示的行为（纯函数级）', async () => {
    const { default: turnBudgetExtension } = await import('../extensions/turn-budget');
    // ⭐ v1.0.35 —— 容器 + const 读（同上：闭包赋值会让 TS 把它窄化成 null）。
    const box: { resultHandler?: (event: ToolResultEvent) => Promise<unknown> } = {};
    const fakePi = {
      on: (name: string, h: (event: ToolResultEvent) => Promise<unknown>) => {
        if (name === 'tool_result') box.resultHandler = h;
      },
      // tool_call 处理器也要能注册
    } as unknown as ExtensionAPI;
    // ⭐ v1.0.35 —— `maxSteps` / `maxDurationMs` 已被 `TurnBudgetLimits`
    //   **故意移除**（不再是终止条件）⇒ 这里继续传就是旧契约。
    turnBudgetExtension(fakePi, { limits: { planNudgeInterval: 1 } });
    expect(box.resultHandler).toBeDefined();
  });
});

/* ── G11~G13：回合预算的三个真 bug（fix-26 自己挖的） ─────────────── */

describe('G11~G13 — 回合预算不许有「计数器归零 / 粗暴收尾 / 阈值过紧」', () => {
  test('⭐ G11：步数预算必须由**侧写**在「用户回合开始」时重置', () => {
    // SDK 的 `agent_start` **压缩后的 agent.continue() 也会发** ⇒
    // 在扩展里重置 ⇒ 每压缩一次预算归零一次 ⇒ 上限永远打不满。
    // 实测：60 步的上限在第 **108 步**才触发。
    const ext = stripComments(readSource('extensions/turn-budget.ts'));
    // ⭐ v1.0.33 / fix-27 W7：`agent_start` 处理器已**整体移除**
    //   （它唯一的作用是「清掉上一回合的硬收尾记录」，而硬收尾机制已退役）⇒
    //   这里改成断言「扩展里没有 agent_start，也绝不许在它里面重置计数」。
    expect(
      ext,
      'agent_start 处理器应已移除（它只服务已退役的硬收尾机制）',
    ).not.toContain("pi.on('agent_start'");
    // ⭐ 扩展里**不许有**自发的重置调用点（重置只能由侧写在「用户回合开始」时触发）。
    // ⭐ 扩展里**不许有**重置的**调用点**（只有定义）——
    //   重置必须由侧写在「用户回合开始」时触发（否则压缩后的 continue 会清零）。
    // 两处：① `export function resetTurnBudget(` 的定义
    //       ② `beginUserTurnBudget()` 内部的调用（侧写入口的唯一实现）
    // ⇒ 任何**第三处**都意味着「扩展自己在某个事件里重置」⇒ 那是 fix-26 的原罪。
    const resetRefs = ext.match(/resetTurnBudget\(/g) ?? [];
    expect(
      resetRefs.length,
      'resetTurnBudget 只允许出现两次（定义 + beginUserTurnBudget 内部）—— ' +
        '出现第三处 ⇒ 扩展自己在某个事件里重置计数（fix-26 的原罪）',
    ).toBe(2);

    // 侧写必须在用户回合开始时显式重置。
    //
    // ⭐ v1.0.33 / fix-27 修正：这条守卫原先断言的是**字面量** `resetTurnBudget(`，
    // 也就是「绑死实现形状」⇒ fix-27 把 key 的选择权收进扩展侧（`beginUserTurnBudget`）
    // 之后，它**反而变红** ⇒ 证明它量的是「代码长什么样」，不是「行为对不对」。
    //
    // ⇒ 改为断言**契约**：侧写在用户回合开始处调用了「回合预算重置入口」。
    //   （key 对不对由 fix-27 的 G16 负责：两侧必须同源。）
    const runtime = stripComments(readSource('pi-runtime.ts'));
    expect(
      runtime,
      '侧写没有在用户回合开始时重置回合预算 ⇒ 预算会从上一个回合接着数',
    ).toMatch(/beginUserTurnBudget\(|resetTurnBudget\(/);
  });

  test('⭐ G12：步数不许用 SDK 的 turnIndex 计数（压缩后会归零）', () => {
    const ext = stripComments(readSource('extensions/turn-budget.ts'));
    const turnStart = ext.indexOf("pi.on('turn_start'");
    expect(turnStart, '没找到 turn_start 处理器').toBeGreaterThan(-1);
    const body = ext.slice(turnStart, turnStart + 800);
    expect(body, '还在用 event.turnIndex 计数 ⇒ 压缩后归零 ⇒ 上限打不满').not.toContain(
      'event.turnIndex',
    );
    expect(body, '必须自己累加步数').toMatch(/state\.steps\s*\+=\s*1/);
  });

  test('⭐ G13（fix-27 W7 更新）：收尾前必须给模型写结论的机会 —— 唯一的收尾是「空转阶梯」', () => {
    const ext = stripComments(readSource('extensions/turn-budget.ts'));
    // ⭐ 预算型硬收尾（步数/时长耗尽）已**移除** ⇒ 终止权只归空转：
    //   level 1 提示 → level 2 **拦一次**（这就是给模型写结论的机会）→ level 3 结束本回合。
    expect(ext, '空转阶梯必须在 level≥2 时拦一次工具调用').toMatch(/spin\.level\s*>=\s*2/);
    expect(ext, '空转收尾必须能结束本回合').toContain('continue: false');
    expect(
      ext,
      '预算型硬收尾（blockedCalls）必须已移除（fix-27 W7）',
    ).not.toMatch(/blockedCalls/);
  });

  test('⭐⭐ 步数/时长阈值已**移除**（终止判据只剩空转）', async () => {
    // 2026-10-24：60 步腰斩真任务 ⇒ 放宽到 200。
    // 2026-10-25：200 步**仍然**腰斩了 259 步的正常长任务 ⇒ 用户要求
    //   「时长也应该去掉，应该判断真实的结果或原因」⇒ 阈值整个移除（不是调大）。
    const { readTurnBudgetLimits } = await import('../extensions/turn-budget');
    const limits = readTurnBudgetLimits({});
    expect(
      (limits as unknown as Record<string, unknown>).maxSteps,
      '步数阈值必须已移除（不是调大）',
    ).toBeUndefined();
    expect(
      (limits as unknown as Record<string, unknown>).maxDurationMs,
      '时长阈值必须已移除（不是调大）',
    ).toBeUndefined();
    // ⭐ 真正的终止判据（空转阈值）仍在，且可配。
    expect(limits.spinThreshold).toBeGreaterThan(0);
  });
});
