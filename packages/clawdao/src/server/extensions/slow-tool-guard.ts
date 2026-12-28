/**
 * `extensions/slow-tool-guard.ts` — v1.0.39 / plan 190 ②：
 * **慢调用守卫**（时间维度的判据库：常量 + 纯函数 + 状态形状）。
 *
 * ## ⭐⭐⭐ 为什么必须有一个「时间维度」的守卫（与空转守卫正交）
 *
 * ### 真机取证（2026-12-13）
 *
 * 解析 `~/ClawDao/sessions/*.jsonl` 里 SDK 自带的 `durationMs`：
 *
 * | 派工 | 墙钟 | 工具执行占比 | 头号时间黑洞 |
 * |---|---|---|---|
 * | `b66a95b4` | 83.1 min | 89% | powershell 4290s（含 **2110s** 一次全量 web 测试） |
 * | `be4b988f` | 105.7 min | 95% | powershell 5430s（含 **1800s** + **1700s** 两条被砍的全量测试） |
 * | `6bf38e3d` | 4.4 min | 77% | **63.1s**（首次 `git status`）+ **93.1s**（ssh/push 三连试） |
 * | `d3df86bd` | 7.1 min | 76% | **300.3s**（一条 `grep -rn` 撞超时被砍） |
 *
 * ### 为什么空转守卫一次都没响
 *
 * `spin-guard.ts:238` 要求「最近 8 步里**同一工具调用指纹**出现 ≥ 6 次」。
 * 而上面这些时间黑洞**每一条都只产生 1 次工具调用** ⇒ 指纹计数 = 1 ⇒
 * `stalled = false` ⇒ **永远不告警**。
 *
 * 反过来也漏：真机里模型把同一条全量测试跑了三次，但每次的输出管道不同
 * （`| Select-Object -Last 60` → `| Tee-Object` → `| Select-Object -Last 45`）
 * ⇒ 指纹各不相同 ⇒ 同样逃逸。
 *
 * ⇒ **结论：只要模型还在动，空转守卫一次都不会响。**
 * 本模块补的正是这条**正交**的判据：**按墙钟算，不按步数、不按指纹。**
 *
 * ## ⭐ 三档阶梯（与 `spin-guard` 同构，但判据完全不同）
 *
 * | 判据 | 阈值 | 动作 |
 * |---|---|---|
 * | **单次**工具调用耗时 | ≥ `SLOW_TOOL_MS`（60s） | level 0：tool_result 追加一句「这条命令花了 X 秒，若为全盘扫描请换更快做法」——**只提示，不拦**（长构建合法） |
 * | 本回合**工具执行累计** | ≥ `SLOW_TOOL_BUDGET_MS`（10 min） | level 1：追加「本回合工具已累计 N 分钟，请收敛范围或写阶段性结论」——**不拦** |
 * | 本回合**工具执行累计** | ≥ `SLOW_TOOL_HARD_BUDGET_MS`（20 min） | level 2：**拦一次**工具调用，要求先写阶段性结论 |
 *
 * ## ⚠️ 三条不可让步的约束
 *
 * 1. **只统计「工具执行」耗时，不统计 LLM 推理时间。**
 *    推理慢是模型在思考（深度思考本来就慢，plan 074 的铁律）⇒ 不该被拦。
 *    真机上 `c6cd50c3` 一单 18 分钟里工具只占 23%，其余 836s 全是推理 ——
 *    那**不是**无效工作。
 * 2. **终止对象永远是「回合」，不是「会话」。**
 *    fix-27 W7 的铁律：绝不因为判定而销毁用户上下文。
 * 3. **单次慢永远不拦。**
 *    「一条命令跑了 5 分钟」可能是合法的长构建 ⇒ 只提示，
 *    让模型自己判断「要不要换做法」。
 *
 * @module server/extensions/slow-tool-guard
 */

/**
 * ⭐⭐ v1.0.39 / plan 190 ④ —— 耗时的人话格式**实现住在 `tool-timing.ts`**。
 *
 * 这里 import 进来再 re-export ⇒ 既有的 `from './slow-tool-guard'` 引用不用改，
 * 且**只有一份实现**（单一机制原则）。
 */
import { formatDurationMs } from './tool-timing';

/** 单次工具调用超过多少毫秒算「慢」（**只提示，不拦**）。 */
export const DEFAULT_SLOW_TOOL_MS = 60_000;

/** 本回合工具执行累计超过多少毫秒 ⇒ level 1（提示，不拦）。 */
export const DEFAULT_SLOW_TOOL_BUDGET_MS = 600_000;

/** 本回合工具执行累计超过多少毫秒 ⇒ level 2（拦一次）。 */
export const DEFAULT_SLOW_TOOL_HARD_BUDGET_MS = 1_200_000;

/** env 覆盖：单次慢阈值。 */
export const SLOW_TOOL_MS_ENV = 'CLAWDAO_SLOW_TOOL_MS';
/** env 覆盖：软预算。 */
export const SLOW_TOOL_BUDGET_MS_ENV = 'CLAWDAO_SLOW_TOOL_BUDGET_MS';
/** env 覆盖：硬预算。 */
export const SLOW_TOOL_HARD_BUDGET_MS_ENV = 'CLAWDAO_SLOW_TOOL_HARD_BUDGET_MS';

/** 慢调用守卫的阈值。 */
export interface SlowToolLimits {
  /** 单次工具调用超过多少毫秒算「慢」（只提示）。 */
  slowCallMs: number;
  /** 本回合工具执行累计超过多少毫秒 ⇒ level 1。 */
  budgetMs: number;
  /** 本回合工具执行累计超过多少毫秒 ⇒ level 2。 */
  hardBudgetMs: number;
}

/** 默认阈值。 */
export const DEFAULT_SLOW_TOOL_LIMITS: SlowToolLimits = {
  slowCallMs: DEFAULT_SLOW_TOOL_MS,
  budgetMs: DEFAULT_SLOW_TOOL_BUDGET_MS,
  hardBudgetMs: DEFAULT_SLOW_TOOL_HARD_BUDGET_MS,
};

/**
 * 读阈值（非法值回默认；`0` ⇒ 关闭该档）。
 *
 * ⚠️ `0` 的语义与 shell 预算一致：**显式关闭，不静默降级**。
 */
export function readSlowToolLimits(env: Record<string, string | undefined> = process.env): SlowToolLimits {
  const num = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.floor(parsed);
  };
  return {
    slowCallMs: num(env[SLOW_TOOL_MS_ENV], DEFAULT_SLOW_TOOL_MS),
    budgetMs: num(env[SLOW_TOOL_BUDGET_MS_ENV], DEFAULT_SLOW_TOOL_BUDGET_MS),
    hardBudgetMs: num(env[SLOW_TOOL_HARD_BUDGET_MS_ENV], DEFAULT_SLOW_TOOL_HARD_BUDGET_MS),
  };
}

/** 慢调用守卫的状态（挂在回合预算状态上，与 `SpinState` **并列**）。 */
export interface SlowToolState {
  /** 本回合**工具执行**累计毫秒（⚠️ 不含 LLM 推理时间）。 */
  slowToolMs: number;
  /** 本回合工具调用次数。 */
  slowToolCalls: number;
  /** 是否已就「单次慢」给过提示（避免每步都刷）。 */
  slowSingleHintIssued: boolean;
  /** 是否已就「累计超预算」给过提示。 */
  slowBudgetHintIssued: boolean;
  /** 是否已因慢调用**拦过一次**工具调用。 */
  slowBlocked: boolean;
  /** 拦过一次之后，是否**已经给过**模型一次写结论的机会。 */
  slowConcludeGranted: boolean;
}

/** 造一份初始状态。 */
export function createSlowToolState(): SlowToolState {
  return {
    slowToolMs: 0,
    slowToolCalls: 0,
    slowSingleHintIssued: false,
    slowBudgetHintIssued: false,
    slowBlocked: false,
    slowConcludeGranted: false,
  };
}

/** 慢调用判定结论。 */
export interface SlowToolVerdict {
  /** 是否命中任一档。 */
  triggered: boolean;
  /** 阶梯：0 = 只有单次慢提示 / 1 = 累计超软预算 / 2 = 累计超硬预算。 */
  level: 0 | 1 | 2;
  /** 要追加到 tool_result 的提示（没有则不追加）。 */
  hint?: string;
  /** 给模型看的人话理由（拦的时候用）。 */
  reason?: string;
}

/**
 * 把毫秒说成人话（秒 / 分）。
 *
 * ⭐⭐ v1.0.39 / plan 190 ④ —— **实现搬到了 `tool-timing.ts`**（耗时台账模块），
 *   本模块 import + re-export ⇒ **既有两处引用不用改**，且只有一份实现
 *   （单一机制原则：同一句人话不许写两遍）。
 */
export { formatDurationMs };

/* ── 工具耗时配对计时（⚠️ SDK 不给 durationMs，只能自己测）───────────── */

/**
 * 记录一次工具调用的**起始时刻**（按 `toolCallId`）。
 *
 * ⚠️ 为什么必须按 id 配对：Pi 的 `executeToolCallsParallel` 会**并发**执行多个工具
 * ⇒ 连续的 `tool_call` 之后才来一串 `tool_result` ⇒ 按「最近一次 tool_call」
 * 配对会把耗时算到错误的工具头上。
 *
 * @param tracker 在途调用的起始时刻表
 * @param toolCallId SDK 给的调用 id（缺失时按「无 id」处理）
 * @param at 起始时刻（毫秒）
 */
export function trackToolStart(
  tracker: Map<string, number>,
  toolCallId: string | undefined,
  at: number,
): void {
  if (typeof toolCallId === 'string' && toolCallId) tracker.set(toolCallId, at);
}

/**
 * 取一次工具调用的**耗时**（毫秒），并从在途表里摘掉它。
 *
 * ## 配对规则
 *
 * 1. 有 id 且表里有 ⇒ 取它（**精确配对**）；
 * 2. 有 id 但表里没有 ⇒ 0（调用发生在本扩展注册之前，或已被摘走）；
 * 3. **没有 id** ⇒ 表里**恰好只有一条**在途 ⇒ 用它（兜底单工具场景）；
 *    否则 0（多工具并发时无法归属 ⇒ **宁可不计也不误计**）。
 *
 * @returns 耗时毫秒；无法归属时返回 0
 */
export function takeToolDuration(
  tracker: Map<string, number>,
  toolCallId: string | undefined,
  now: number,
): number {
  if (typeof toolCallId === 'string' && toolCallId) {
    const startedAt = tracker.get(toolCallId);
    if (startedAt === undefined) return 0;
    tracker.delete(toolCallId);
    return Math.max(0, now - startedAt);
  }
  // 无 id ⇒ 只有在途恰好一条时才敢归属。
  if (tracker.size !== 1) return 0;
  const [onlyId] = [...tracker.entries()];
  const startedAt = onlyId[1];
  tracker.delete(onlyId[0]);
  return Math.max(0, now - startedAt);
}

/**
 * ⭐ **慢调用判定**（纯函数）。
 *
 * ## 判据顺序（为什么是这个顺序）
 *
 * 1. **先看累计**：累计超硬预算 ⇒ level 2（这是最该拦的）；
 * 2. 再看累计是否超软预算 ⇒ level 1；
 * 3. 最后看**单次**是否慢 ⇒ level 0（只提示）。
 *
 * ⇒ 单次慢**永远不会**导致 level ≥ 1 ⇒ 长构建不会被误伤。
 *
 * @param state 本回合累计状态
 * @param limits 阈值
 * @param lastCallMs 最近一次工具调用的耗时（毫秒；没有则传 0）
 */
export function evaluateSlowTool(
  state: Pick<SlowToolState, 'slowToolMs' | 'slowToolCalls'>,
  limits: SlowToolLimits,
  lastCallMs = 0,
): SlowToolVerdict {
  if (state.slowToolMs >= limits.hardBudgetMs) {
    return {
      triggered: true,
      level: 2,
      reason:
        `检测到**本回合工具执行已累计 ${formatDurationMs(state.slowToolMs)}**` +
        `（${state.slowToolCalls} 次调用，硬预算 ${formatDurationMs(limits.hardBudgetMs)}）。` +
        `请停止继续堆工具调用：先用一句话说明**已完成什么、还差什么、卡在哪一步**。`,
    };
  }
  if (state.slowToolMs >= limits.budgetMs) {
    return {
      triggered: true,
      level: 1,
      hint:
        `\n\n[提示] 本回合工具执行已累计 ${formatDurationMs(state.slowToolMs)}` +
        `（${state.slowToolCalls} 次调用）。` +
        `请收敛范围：优先只跑**受影响的**测试 / 用 \`git grep\` 代替 \`grep -rn\` / \`git ls-files\` 代替 \`find .\`，` +
        `并用一句话说明当前进展与下一步。`,
      // ⚠️ level 1 **没有** reason ——「reason 存在」=「会拦」。
      //   level 1 只提示、不拦 ⇒ 不给拦的理由（否则调用方会误以为该拦）。
    };
  }
  if (lastCallMs >= limits.slowCallMs) {
    return {
      triggered: true,
      level: 0,
      hint:
        `\n\n[提示] 这条命令花了 ${formatDurationMs(lastCallMs)}。` +
        `若它是全盘扫描（\`grep -rn\` / \`find .\` / \`Get-ChildItem -Recurse\`），` +
        `请改用 \`git grep -n\` / \`git ls-files\`（快两个数量级）；` +
        `若它是全量测试，请只跑受影响的测试文件。`,
    };
  }
  return { triggered: false, level: 0 };
}
