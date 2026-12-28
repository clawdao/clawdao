/**
 * src/server/extensions/turn-budget.ts — v1.0.33：
 * **回合治理** —— 计划轻推 + 空转（spin）阶梯。
 *
 * ## ⭐⭐ 终止判据：**只有空转**（fix-27 W7，2026-10-25）
 *
 * ### 为什么「步数」与「时长」都不再是终止条件
 *
 * 2026-10-25 用户真机实测（截图）：一个**正常**的长任务跑到 **259 步**
 * （读 129 个文件 / 写 1 个文件 / 跑 118 条命令 / 更新 **11** 次计划），
 * 却被硬闸门腰斩 ⇒「P2-T3 的代码尚未落盘」。
 *
 * 同日用户进一步要求：
 * > 「时长限制也不是一个明智的选择，时长也应该去掉，应该判断真实的结果或原因
 * > （比如空转就是应该拦截）。」
 *
 * ⭐ 取证支持这个判断：
 * · **`/goal` 不是独立执行机制** —— 它只是给**正常回合**挂一个目标
 *   （状态机 + **token** 预算）⇒ 回合本身仍走这套治理 ⇒ 2h 时长闸门
 *   **确实会打断 24 小时级的目标执行**；
 * · 后台任务（下载 / 安装 / 训练）天然耗时长 ⇒ 时长闸门同样会误伤。
 *
 * ⇒ **数字不是「原因」**：步数大、耗时长都可能是**正常**的。
 *
 * ### 现在的全部终止判据
 *
 * | 判据 | 动作 |
 * |---|---|
 * | ⭐ **空转**（连续 `spinThreshold` 步无任何实质进展 **且** 反复执行同一条命令） | 提示 → 拦一次 → 结束**本回合** |
 * | 步数 | ⭐ **无**（不终止、不提示） |
 * | 时长 | ⭐ **无**（不终止、不提示） |
 * | `/goal` 的 token 预算 | goal 自己的状态机（`budget_limited`）⇒ 那是**目标预算**，不是时间 |
 *
 * ⭐ 真正的「挂死」由空转判据兜住：**又慢又在动**（下载 / 训练 / 长命令）
 * 因为「命令在变」⇒ 不判空转 ⇒ 不会被拦。
 *
 * ## 本模块做什么
 *
 * 1. **计划轻推**（fix-25/fix-26）：距上次 `update_plan` 超过 N 步 ⇒ 在**工具结果里**
 *    追加一句提醒（⭐ **不拦**、**不浪费一步** —— 拦截 = 一次全量上下文 LLM 调用 +
 *    一次重试，实测烧掉 30 万 token）。
 * 2. **空转阶梯**（fix-27 W5/W7）：见 `extensions/spin-guard.ts`。
 *
 * ## 跨边界状态按 **SDK sessionId** 索引（fix-27）
 *
 * ⚠️ 本扩展的所有跨边界状态都按 `ctx.sessionManager.getSessionId()` 索引，
 * **不是** ClawDao 的 sessionKey ⇒ 侧写必须用**同一个** id
 * （`beginUserTurnBudget(entry)` ⇒ 扩展侧选 key）⇒ 见 `session-identity.ts`。
 */
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolResultEvent,
  TurnEndEvent,
  TurnStartEvent,
} from '@earendil-works/pi-coding-agent';
import {
  DEFAULT_SPIN_THRESHOLD,
  DEFAULT_REPEAT_WINDOW,
  DEFAULT_REPEAT_THRESHOLD,
  DEFAULT_SPIN_STREAK_LIMIT,
  classifyProgress,
  evaluateSpin,
  extractText,
  hasToolCall,
  toolCallFingerprint,
  type SpinState,
} from './spin-guard';
// ⭐⭐ v1.0.39 / plan 190 ② —— **慢调用守卫**（时间维度，与空转判据**正交**）。
//   真机（2026-12-13）：一条 `grep -rn` 跑满 300s、一次全量 vitest 跑 2110s ——
//   空转守卫**一次都没响**（每条只产生 1 次工具调用 ⇒ 指纹计数 = 1）。
//   ⇒ 这里补的是「按墙钟算」的那一维。
import {
  createSlowToolState,
  evaluateSlowTool,
  readSlowToolLimits,
  takeToolDuration,
  trackToolStart,
  type SlowToolLimits,
  type SlowToolState,
} from './slow-tool-guard';
// ⭐⭐ v1.0.39 / plan 190 ④ —— **工具耗时台账**（把「时间花在哪」变成可读的事实）。
import { recordToolTiming } from './tool-timing';

/**
 * ⭐ 重新导出空转判据（**保持既有 import 路径不断裂**）。
 *
 * ⚠️ 2026-10-25 实测踩到：重写本文件时把这段 re-export 删了 ⇒
 *   `import { classifyProgress } from '../extensions/turn-budget'` 直接报
 *   「Export named 'classifyProgress' not found」⇒ 既有测试与调用点全断。
 * ⇒ 判据虽然住在 `spin-guard.ts`，**对外仍从本模块导出**（单一入口）。
 */
export {
  DEFAULT_SPIN_THRESHOLD,
  DEFAULT_REPEAT_WINDOW,
  DEFAULT_REPEAT_THRESHOLD,
  DEFAULT_SPIN_STREAK_LIMIT,
  classifyProgress,
  evaluateSpin,
  extractText,
  hasToolCall,
  toolCallFingerprint,
  type SpinState,
};

/** 距上次 `update_plan` 超过多少步，推一次计划更新。 */
export const DEFAULT_PLAN_NUDGE_INTERVAL = 10;

/**
 * ⭐ plan 189 —— **无人值守回合**（派工 / issue）的空转阈值。
 *
 * ## 为什么交互式 50 步、无人值守 10 步
 *
 * 每一步空转 = 一次全量上下文的 LLM 调用。交互式有人盯着（用户可以打断），
 * 多等几步不伤钱；派工 / issue 没有人看，同一个失败命令每多跑一次就是白烧
 * 一次 token（真机：同一 python heredoc 重复 14 次，5h45m 里 350 分钟在空等）。
 *
 * ⭐ 判据**仍然是空转**（同一条命令反复执行 + 无实质进展），不是步数 ——
 *   fix-27 W7 的原则不变；这里只是把「等多久才确认在打转」按场景收紧。
 */
export const DEFAULT_UNATTENDED_SPIN_THRESHOLD = 10;

/** 无人值守空转阈值的 env 覆盖。 */
export const UNATTENDED_SPIN_THRESHOLD_ENV = 'CLAWDAO_UNATTENDED_SPIN_THRESHOLD';

/** 读无人值守空转阈值（非法值回默认；与 `readTurnBudgetLimits` 同一套解析口径）。 */
export function readUnattendedSpinThreshold(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[UNATTENDED_SPIN_THRESHOLD_ENV];
  if (raw === undefined) return DEFAULT_UNATTENDED_SPIN_THRESHOLD;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_UNATTENDED_SPIN_THRESHOLD;
  return Math.floor(parsed);
}

/** 计划的工具名（`extensions/plan.ts` 里注册的那个）。 */
export const PLAN_TOOL_NAME = 'update_plan';

export interface TurnBudgetLimits {
  /** 计划轻推间隔（步）。 */
  planNudgeInterval: number;
  /** ⭐ fix-27 W5：连续多少步无进展才判空转。 */
  spinThreshold: number;
  /** ⭐ fix-27 W5：回看多少步的指纹。 */
  repeatWindow: number;
  /** ⭐ fix-27 W5：同一指纹出现多少次算打转。 */
  repeatThreshold: number;
  /** ⭐ fix-27 W5：连续几个回合空转后提示用户。 */
  spinStreakLimit: number;
}

/**
 * 从环境变量读阈值。
 *
 * ⭐ **步数 / 时长相关变量已移除**（`CLAWDAO_TURN_MAX_STEPS` / `CLAWDAO_TURN_MAX_MS`）
 * ⇒ 它们**不再是终止条件**⇒ 留着只会让人误以为还能配。
 */
export function readTurnBudgetLimits(
  env: Record<string, string | undefined> = process.env,
): TurnBudgetLimits {
  const num = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.floor(parsed);
  };
  return {
    planNudgeInterval: num(env.CLAWDAO_PLAN_NUDGE_INTERVAL, DEFAULT_PLAN_NUDGE_INTERVAL),
    spinThreshold: num(env.CLAWDAO_SPIN_THRESHOLD, DEFAULT_SPIN_THRESHOLD),
    repeatWindow: num(env.CLAWDAO_SPIN_REPEAT_WINDOW, DEFAULT_REPEAT_WINDOW),
    repeatThreshold: num(env.CLAWDAO_SPIN_REPEAT_THRESHOLD, DEFAULT_REPEAT_THRESHOLD),
    spinStreakLimit: num(env.CLAWDAO_SPIN_STREAK_LIMIT, DEFAULT_SPIN_STREAK_LIMIT),
  };
}

export interface TurnBudgetState extends SpinState, SlowToolState {
  /** 本回合开始的墙钟（ms）。 */
  startedAt: number;
  /** 已完成的 LLM 步数。 */
  steps: number;
  /** 本回合的工具调用次数。 */
  toolCalls: number;
  /**
   * ⭐⭐ v1.0.39 / plan 190 —— **每个在途工具调用的起始时刻**（按 `toolCallId` 配对）。
   *
   * ⚠️ **为什么必须按 id 配对，不能按先后顺序猜**：
   *   Pi 的 `executeToolCallsParallel` 会**并发**执行多个工具 ⇒
   *   连续的 `tool_call` 事件之后才会来一串 `tool_result` ⇒
   *   按「最近一次 tool_call」配对会把耗时算到错误的工具头上。
   */
  toolStartedAt: Map<string, number>;
  /**
   * ⭐⭐ v1.0.39 / plan 190 ④ —— **每个在途工具调用的工具名**（按 `toolCallId` 配对）。
   *
   * ⚠️ **为什么必须单独记一份名字**：
   *   SDK 的 `ToolResultEvent` **不带 `toolName`**（只有 `toolCallId`）
   *   ⇒ 耗时归因（「时间花在哪个工具上」）必须**在 `tool_call` 时先把名字存下来**。
   */
  toolNames: Map<string, string>;
  /** 上次 `update_plan` 时的步数。 */
  lastPlanStep: number;
  /** 计划提醒是否已经推过一次。 */
  planNudgeIssued: boolean;
  /**
   * ⭐ plan 189 —— 本回合是否**无人值守**（派工 / issue）。
   * `true` ⇒ 用紧空转阈值（`DEFAULT_UNATTENDED_SPIN_THRESHOLD`）。
   */
  unattended: boolean;
}

export function createTurnBudgetState(now: number, unattended = false): TurnBudgetState {
  return {
    startedAt: now,
    steps: 0,
    toolCalls: 0,
    toolStartedAt: new Map<string, number>(),
    toolNames: new Map<string, string>(),
    lastPlanStep: 0,
    planNudgeIssued: false,
    unattended,
    noProgressSteps: 0,
    spinBlocked: false,
    fingerprints: [],
    spinHintIssued: false,
    spinConcludeGranted: false,
    ...createSlowToolState(),
  };
}

/* ──────────────────────────────────────────────────────────────────────
 * ⭐ 空转的跨回合状态（连续空转回合数 / 收尾记录）
 * ────────────────────────────────────────────────────────────────────── */

/** 连续空转的**回合数**（跨回合，模块级）⇒ 阶梯动作的依据。 */
const spinStreaks = new Map<string, number>();

/**
 * ⭐ fix-27 W5 —— **空转收尾**的记录。
 *
 * ⚠️ 与「预算硬收尾」**不是一回事**（那个机制已在 W7 移除）：
 * 这里是「本回合因**空转**收尾」⇒ 用户该知道的是
 * 「它在原地打转，已让它停下换个思路」⇒ **不是**「已达上限」。
 */
const lastSpinStop = new Map<string, { at: number; reason: string; streak: number }>();

/** 读连续空转回合数。 */
export function getSpinStreak(sessionId: string): number {
  return spinStreaks.get(sessionId) ?? 0;
}

/** 读「本回合因空转收尾」的原因（按 sessionId）。 */
export function getLastTurnSpinStop(
  sessionId: string,
): { at: number; reason: string; streak: number } | null {
  return lastSpinStop.get(sessionId) ?? null;
}

/** 清掉空转记录。 */
export function clearTurnSpinStop(sessionId: string): void {
  lastSpinStop.delete(sessionId);
}

/**
 * ⭐ 侧写视角读「本回合因空转收尾」的原因（按 session 身份）。
 *
 * 侧写（`pi-runtime.ts`）用它把人话提示翻译给用户。
 */
export function readLastTurnSpinStop(
  session: TurnBudgetSessionRef,
): { at: number; reason: string; streak: number } | null {
  return getLastTurnSpinStop(resolveSessionBudgetKey(session));
}

/* ──────────────────────────────────────────────────────────────────────
 * key 管理（⭐ fix-27：两侧必须同源）
 * ────────────────────────────────────────────────────────────────────── */

/** 回合状态（按 **SDK sessionId** 索引 ⇒ 模块级 ⇒ 需与侧写同源）。 */
const states = new Map<string, TurnBudgetState>();

/**
 * ⭐ 本扩展使用的**唯一** key 来源。
 *
 * 侧写侧必须用 `entry.sessionId`（= 同一个 `SessionManager` 的
 * `getSessionId()`）⇒ 两侧逐字相等。
 */
export function resolveTurnBudgetKey(ctx: ExtensionContext): string {
  return ctx.sessionManager?.getSessionId?.() ?? 'default';
}

/**
 * ⭐ **会话被销毁时清掉它的状态**（会话生命周期与预算生命周期必须对齐）。
 *
 * 不清的话，重开同一会话文件时（SDK 沿用 header 的 `id` ⇒ **同一个 sessionId**）
 * 会**继承上一世的计数**。
 */
export function clearTurnBudgetState(sessionId: string): void {
  states.delete(sessionId);
  clearTurnSpinStop(sessionId);
  spinStreaks.delete(sessionId);
}

/**
 * ⭐ **用户回合开始**时重置状态。
 *
 * ⭐ **必须由侧写来调**：SDK 的 `agent_start` 分不清「用户新的一轮」与
 * 「压缩后的内部 continue」⇒ 扩展自己重置会把计数在每次压缩后清零。
 *
 * ⭐ plan 189 —— `unattended: true` ⇒ 本回合用无人值守紧阈值（派工 / issue）。
 */
export function resetTurnBudget(
  sessionId: string,
  nowMs: number = Date.now(),
  unattended = false,
): void {
  states.set(sessionId, createTurnBudgetState(nowMs, unattended));
}

/** 侧写交给扩展的 session 身份。 */
export interface TurnBudgetSessionRef {
  /** ClawDao 自己的 sessionKey（如 `clawdao:ceo:ceo-1792840261794-1`）。 */
  key?: string | null;
  /** ⭐ SDK 的 sessionId（= `manager.getSessionId()`）—— **正确来源**。 */
  sessionId?: string | null;
}

/**
 * ⭐ 决定用哪个 key（**唯一决策点**）。
 *
 * 优先 `sessionId`（与扩展内部同源）；缺失时回退 `key` **并打警告**
 * （静默回退 = 下一次 fix-27）。
 */
export function resolveSessionBudgetKey(session: TurnBudgetSessionRef): string {
  if (session.sessionId) return session.sessionId;
  const fallback = session.key ?? 'default';
  console.warn(
    `[turn-budget] session 缺少 sessionId ⇒ 回退到 "${fallback}"。` +
      `⚠️ 它与扩展内部的 key（SDK sessionId）不是同一个 ⇒ 状态会分裂。`,
  );
  return fallback;
}

/**
 * ⭐ **用户回合开始**时重置（侧写唯一入口）。
 *
 * 返回实际使用的 key ⇒ 调用方（测试 / 日志）可以核对。
 *
 * ⭐ plan 189 —— `opts.unattended: true` ⇒ 无人值守回合（派工带任务级
 *   `sessionId` / issue 模式）⇒ 空转判据用紧阈值。判据本身不变（仍是空转，
 *   不是步数），变的只是「等多久才确认在打转」。
 */
export function beginUserTurnBudget(
  session: TurnBudgetSessionRef,
  nowMs: number = Date.now(),
  opts: { unattended?: boolean } = {},
): string {
  const key = resolveSessionBudgetKey(session);
  resetTurnBudget(key, nowMs, opts.unattended === true);
  // ⭐ 新回合 ⇒ 清掉上一回合的「空转」记录（否则下一次失败会被误标）。
  clearTurnSpinStop(key);
  return key;
}

/* ──────────────────────────────────────────────────────────────────────
 * 扩展接线
 * ────────────────────────────────────────────────────────────────────── */

export interface TurnBudgetExtensionOptions {
  limits?: Partial<TurnBudgetLimits>;
  /** ⭐ plan 189 —— 无人值守回合的空转阈值（测试注入用；默认读 env / `DEFAULT_UNATTENDED_SPIN_THRESHOLD`）。 */
  unattendedSpinThreshold?: number;
  /** ⭐⭐ plan 190 ② —— 慢调用守卫的阈值（测试注入用；默认读 env）。 */
  slowToolLimits?: SlowToolLimits;
  now?: () => number;
}

export default function turnBudgetExtension(
  pi: ExtensionAPI,
  options: TurnBudgetExtensionOptions = {},
) {
  const limits: TurnBudgetLimits = {
    ...readTurnBudgetLimits(),
    ...options.limits,
  };
  const now = options.now ?? (() => Date.now());

  // ⭐ plan 189 —— 无人值守回合用紧阈值；判据形状完全一致（只是 spinThreshold 更小）。
  const unattendedLimits: TurnBudgetLimits = {
    ...limits,
    spinThreshold: options.unattendedSpinThreshold ?? readUnattendedSpinThreshold(),
  };
  const limitsFor = (state: TurnBudgetState): TurnBudgetLimits =>
    state.unattended ? unattendedLimits : limits;

  // ⭐⭐ v1.0.39 / plan 190 ② —— 慢调用守卫的阈值（独立于空转阈值）。
  //
  // ⚠️ **不按 unattended 分档**：慢不是「无人值守才有的问题」——
  //   交互式回合里一条 300 秒的命令同样是在浪费用户的时间。
  //   ⇒ 阈值与场景无关（可 env 覆盖）。
  const slowLimits: SlowToolLimits = options.slowToolLimits ?? readSlowToolLimits();

  const stateFor = (ctx: ExtensionContext): TurnBudgetState => {
    const key = resolveTurnBudgetKey(ctx);
    let state = states.get(key);
    if (!state) {
      state = createTurnBudgetState(now());
      states.set(key, state);
    }
    return state;
  };

  // ── 回合开始 ────────────────────────────────────────────────────────
  pi.on('turn_start', async (_event: TurnStartEvent, ctx: ExtensionContext) => {
    const state = stateFor(ctx);
    state.steps += 1;
    // ⭐ fix-27 W5：每步 +1「无进展步数」⇒ 出现任何进展信号即清零。
    state.noProgressSteps += 1;
  });

  // ── 工具调用 ⇒ ⭐ 空转闸门（**唯一**的拦截点）────────────────────
  pi.on('tool_call', async (event: ToolCallEvent, ctx: ExtensionContext) => {
    const state = stateFor(ctx);
    state.toolCalls += 1;

    // ⭐⭐ v1.0.39 / plan 190 ② —— 记录本次调用的**起始时刻**（按 toolCallId 配对）。
    //
    // ⚠️ SDK 的 `ToolResultEvent` **不带 durationMs**
    //   （`node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts:985-1001`）
    //   ⇒ 只能自己按 id 配对计时。
    const toolCallId = (event as { toolCallId?: string }).toolCallId;
    trackToolStart(state.toolStartedAt, toolCallId, now());
    // ⭐⭐ v1.0.39 / plan 190 ④ —— **先把工具名存下来**（`tool_result` 不带名字）。
    if (toolCallId) {
      state.toolNames.set(toolCallId, (event as { toolName?: string }).toolName ?? 'unknown');
    }

    // 记录本次工具调用的指纹（判断「在原地打转」）。
    const fingerprint = toolCallFingerprint(
      (event as { toolName?: string }).toolName ?? 'unknown',
      (event as { input?: unknown }).input,
    );
    state.fingerprints.push(fingerprint);
    if (state.fingerprints.length > limits.repeatWindow * 4) {
      state.fingerprints.splice(0, state.fingerprints.length - limits.repeatWindow * 4);
    }

    // ⭐⭐ v1.0.39 / plan 190 ② —— **慢调用守卫的拦截点**（与空转**正交**）。
    //
    // ⚠️ 只有「累计超硬预算」才拦（level 2）。
    //   单次慢（level 0）与累计超软预算（level 1）都**只在 tool_result 里提示**，
    //   不拦 —— 长构建合法，不能因为「一条命令慢」就打断。
    //
    // ⚠️ 这里判的是**已经完成**的调用累计（`state.slowToolMs`）⇒
    //   「本回合已经烧掉 20 分钟工具时间了，别再加了」——语义与空转拦截一致。
    const slow = evaluateSlowTool(state, slowLimits, 0);
    if (slow.level >= 2) {
      state.slowBlocked = true;
      state.slowBudgetHintIssued = true;
      return {
        block: true,
        reason: slow.reason ?? '',
      };
    }

    const key = resolveTurnBudgetKey(ctx);
    const spin = evaluateSpin(state, limitsFor(state), getSpinStreak(key));
    if (!spin.stalled) return;

    // ── 空转：阶梯动作（⭐ 终止对象是**回合**，不是会话）────────
    if (spin.level >= 2) {
      // 拦一次工具调用 ⇒ 模型拿到 toolResult ⇒ 还有一次机会写结论。
      // （⭐ plan 189：`spinHintIssued` 改在**这里**置位 —— 旧实现在 level 1
      //   也置位 ⇒ tool_result 的提示分支（要求 !spinHintIssued）永远进不去
      //   ⇒ level 1 形同虚设，模型从「没提示」直接跳到「被拦」。）
      state.spinHintIssued = true;
      state.spinBlocked = true;
      const streak = getSpinStreak(key) + 1;
      return {
        block: true,
        reason:
          `${spin.reason ?? ''}\n（已连续 ${streak} 个回合在原地打转）` +
          `请立刻停止调用工具，先给出阶段性结论。`,
      };
    }
    // level 1：⭐ plan 189 —— 这里**不**置位 `spinHintIssued`（留给 tool_result
    // 的提示分支），并开一个新空转回合（清掉上一轮的「结论机会」标记）。
    state.spinConcludeGranted = false;
    return;
  });

  // ── 工具结果 ⇒ 进展判定 + 空转提示 + 计划轻推 ─────────────────────
  pi.on('tool_result', async (event: ToolResultEvent, ctx: ExtensionContext) => {
    const state = stateFor(ctx);

    // ── ⭐ plan 190 ②：慢调用计时（按 toolCallId 配对）──────────────
    const toolCallId = (event as { toolCallId?: string })?.toolCallId;
    const lastCallMs = takeToolDuration(state.toolStartedAt, toolCallId, now());
    if (lastCallMs > 0) {
      state.slowToolMs += lastCallMs;
      state.slowToolCalls += 1;
      // ── ⭐⭐ v1.0.39 / plan 190 ④：耗时归因**记账**（只记工具执行，不记推理）──
      //
      // ⚠️ 这里与慢调用守卫**读同一份计时**（`takeToolDuration` 已经把起点取走了）
      //   ⇒ 两边算的是**同一段墙钟** ⇒ 归因数字与守卫判定永远一致（不会各说各话）。
      const toolName = toolCallId ? state.toolNames.get(toolCallId) : undefined;
      recordToolTiming(
        resolveTurnBudgetKey(ctx),
        toolName ?? (event as { toolName?: string })?.toolName ?? 'unknown',
        lastCallMs,
      );
    }
    if (toolCallId) state.toolNames.delete(toolCallId);

    /** 待追加的提示（每条自带**去重标记**，避免同一个文本块被重复追加）。 */
    const hints: Array<{ marker: string; text: string }> = [];

    // ── ⭐ fix-27 W5：进展信号判定 ────────────────────────────
    const progress = classifyProgress({
      toolName: (event as { toolName?: string })?.toolName,
      isError: (event as { isError?: boolean })?.isError,
    });
    if (progress !== 'none') {
      // ⭐ 有进展 ⇒ 无进展计数清零（这一步不是空转）。
      state.noProgressSteps = 0;
    }

    // ── ⭐ 空转提示（level 1）：在工具结果里追加一句，**不拦** ──
    // ⭐ plan 189：阈值按无人值守 / 交互式区分（判据形状一致）。
    const spin = evaluateSpin(state, limitsFor(state), getSpinStreak(resolveTurnBudgetKey(ctx)));
    if (spin.stalled && spin.level === 1 && !state.spinHintIssued) {
      state.spinHintIssued = true;
      hints.push({
        marker: '[提示] 检测到**空转**',
        text:
          `\n\n[提示] 检测到**空转**：连续 ${state.noProgressSteps} 步没有实质进展` +
          `（写入 / 计划更新 / 自然语言输出），且最近 ${limits.repeatWindow} 步里` +
          `同一条命令重复了多次。请停止重复执行同一条命令：先说明当前卡在哪一步，` +
          `或改用别的思路。`,
      });
    }

    // ── ⭐⭐ plan 190 ②：慢调用提示（**只提示，不拦**）──────────────
    //
    // ⚠️ level 0（单次慢）与 level 1（累计超软预算）都**不拦** ——
    //   长构建合法；只有 level 2（累计超硬预算）才在 `tool_call` 里拦。
    const slow = evaluateSlowTool(state, slowLimits, lastCallMs);
    if (slow.hint) {
      if (slow.level === 0) {
        if (!state.slowSingleHintIssued) {
          state.slowSingleHintIssued = true;
          hints.push({ marker: '[提示] 这条命令花了', text: slow.hint });
        }
      } else if (!state.slowBudgetHintIssued) {
        state.slowBudgetHintIssued = true;
        hints.push({ marker: '[提示] 本回合工具执行已累计', text: slow.hint });
      }
    }

    // ── 计划轻推（⭐ 只在**工具结果**里追加，不拦、不浪费一步）────
    //
    // ⭐ fix-32 W1 —— **只有成功的 update_plan 才重置轻推计时器**。
    //
    // 修复前：只要工具名是 update_plan（**不管成功还是失败**）就
    // `lastPlanStep = steps` ⇒ 模型每次「调了但被拒」都把计时器清零
    // ⇒ 「距上次 update_plan 已过去 N 步，请更新计划」的提醒**永远不会触发**
    // ⇒ 计划永远不推进（2026-10-25 实测：弹窗一直 0/7）。
    if (event?.toolName === PLAN_TOOL_NAME && (event as { isError?: boolean })?.isError !== true) {
      state.lastPlanStep = state.steps;
      state.planNudgeIssued = false;
    } else {
      const since = state.steps - state.lastPlanStep;
      if (!state.planNudgeIssued && since >= limits.planNudgeInterval) {
        state.planNudgeIssued = true;
        hints.push({
          marker: '[提示] 距上次',
          text:
            `\n\n[提示] 距上次 ${PLAN_TOOL_NAME} 已过去 ${since} 步。` +
            `请在下一步先调用 ${PLAN_TOOL_NAME} 更新计划状态（已完成 / 进行中 / 待办），再继续推进。`,
        });
      }
    }

    if (hints.length === 0) return;
    const content = Array.isArray(event?.content) ? event.content : [];
    let changed = false;
    const next = content.map((block) => {
      if (!block || (block as { type?: unknown }).type !== 'text') return block;
      const text = (block as { text?: string }).text ?? '';
      const fresh = hints.filter((h) => !text.includes(h.marker));
      if (fresh.length === 0) return block;
      changed = true;
      return { ...block, text: `${text}${fresh.map((h) => h.text).join('')}` };
    });
    if (!changed) return;
    return { content: next };
  });

  // ── ⭐ fix-27 W5：assistant 的自然语言输出 = 进展信号 ──────────
  //
  // ⭐ 为什么要它：模型如果每步只写一句「好的」就想续命 ⇒ 那不是进展。
  //   但**一段实质的说明**（复盘、结论、计划）就是进展 ⇒ 清零。
  pi.on(
    'message_end',
    async (event: { message?: { role?: string; content?: unknown } }, ctx: ExtensionContext) => {
      const state = stateFor(ctx);
      const message = event?.message;
      if (!message) return;
      if (message.role && message.role !== 'assistant') return;
      const text = extractText(message.content);
      // ⭐ plan 189 —— **伴随工具调用的旁白不是进展**（模型每步都带一句
      //   「再试一次」⇒ 旧实现计数永远清零 ⇒ 同一条命令重复 14 次没被拦）。
      //   只有「不带工具调用的纯文本」（复盘 / 结论 / 汇报）才清零。
      if (text.trim().length > 0 && !hasToolCall(message.content)) {
        state.noProgressSteps = 0;
      }
    },
  );

  // ── 回合结束 ⇒ ⭐ 空转收尾（**本回合**的终止权唯一来源）──────
  pi.on('turn_end', async (_event: TurnEndEvent, ctx: ExtensionContext) => {
    const state = stateFor(ctx);
    const turnKey = resolveTurnBudgetKey(ctx);

    // · 本回合判定过空转 ⇒ 连续空转回合数 +1；否则清零（有进展就不算空转）。
    // · 连续空转达到 `spinStreakLimit`（默认 3）⇒ **提示用户**
    //   （lastSpinStop ⇒ 侧写翻译成人话）⇒ ⚠️ **绝不终止会话**：
    //   用户的上下文不能因为「它在打转」而丢掉。
    // · level≥2（已拦过工具）⇒ ⭐ plan 189：**先给一次写结论的机会** ——
    //   不结束本回合，让模型看到拦截理由后用一句自然语言收尾；
    //   它若还在调工具 ⇒ 下一回合的 `turn_end` 才返回 `{continue:false}`。
    if (state.spinHintIssued) {
      const streak = getSpinStreak(turnKey) + 1;
      spinStreaks.set(turnKey, streak);
      const reason =
        `检测到**空转**：连续 ${streak} 个回合在原地打转` +
        `（没有实质进展：写入 / 计划更新 / 自然语言输出，且反复执行同一条命令）。` +
        `本回合已停止。`;
      if (streak >= limits.spinStreakLimit) {
        lastSpinStop.set(turnKey, { at: Date.now(), reason, streak });
        console.warn(
          `[turn-budget] spin detected for ${turnKey}: streak=${streak} ` +
            `(noProgress=${state.noProgressSteps}, tools=${state.toolCalls})`,
        );
      }
      if (state.spinBlocked) {
        state.spinHintIssued = false;
        state.spinBlocked = false;
        if (!state.spinConcludeGranted) {
          // ⭐ plan 189 —— 给一次写结论的机会（拦截理由已随 toolResult 带回）。
          state.spinConcludeGranted = true;
          return;
        }
        // 已经给过机会还在调工具 ⇒ 结束本回合（不结束会话）。
        state.spinConcludeGranted = false;
        return { continue: false };
      }
    } else {
      spinStreaks.set(turnKey, 0);
    }
    // ⭐ 回合结束 ⇒ **本回合的空转判定作废**。
    //   （正常路径下侧写会在用户回合开始时 resetTurnBudget；但这里也清一次，
    //     避免「没有 reset 的路径」把上一回合的判定带进下一回合。）
    state.spinHintIssued = false;
    state.spinBlocked = false;

    // ⭐⭐ plan 190 ② —— **慢调用守卫的回合收尾**（与空转**并列**的第二条收尾路径）。
    //
    // ⚠️ 终止对象仍然是**本回合**（fix-27 W7 的铁律：绝不销毁用户上下文）。
    // ⚠️ 与空转一样：**先给一次写结论的机会** —— 模型看到拦截理由后用一句
    //   自然语言收尾；它若还在调工具 ⇒ 才结束本回合。
    if (state.slowBlocked) {
      state.slowBlocked = false;
      if (!state.slowConcludeGranted) {
        state.slowConcludeGranted = true;
        return; // 给一次写结论的机会
      }
      state.slowConcludeGranted = false;
      return { continue: false }; // 结束本回合（**不结束会话**）
    }

    // ⭐ fix-27 W7：预算耗尽型硬收尾已**移除** ⇒ 本回合的终止权**只**来自空转 / 慢调用。
  });
}
