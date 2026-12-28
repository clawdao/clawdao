/**
 * src/server/extensions/spin-guard.ts — v1.0.33 / fix-27 W5：
 * **空转（spin）判据库**（常量 + 纯函数 + 状态形状）。
 *
 * ## 为什么单独一个模块
 *
 * ⭐ 2026-10-24 实测：`packages/web/scripts/check-file-length.mjs` 的门禁
 * 扫 `packages/clawdao/src`（soft 500 / hard 800）⇒ 空转判据塞进
 * `turn-budget.ts` 后它涨到 **839 行（硬超）** ⇒ 必须拆。
 * ⇒ 判据（纯函数）独立成模块 ⇒ 两个文件都在阈值内。
 *
 * ## 判据是什么
 *
 * **进展信号**（任一命中即清零「无进展步数」）：
 * 1. `write` / `edit` 工具**成功**（`isError === false`）；
 * 2. `update_plan` 被调用；
 * 3. assistant 产出了**非空自然语言**。
 *
 * **空转判定**（两条**同时**满足）：
 * 1. 连续 `spinThreshold` 步（默认 50）无任何进展信号；
 * 2. 最近 `repeatWindow` 步（默认 8）里同一「工具调用指纹」出现 ≥
 *    `repeatThreshold` 次（默认 6）⇒ 真的在**原地打转**。
 *
 * ⭐ 第 2 条是**关键**：只看第 1 条会误伤「正常的长任务」（它可能连续几十步
 * 在读文件/跑测试，但只要**命令在变**就说明它在推进）——
 * fix-26 已经吃过 60 步腰斩真任务的亏。
 *
 * ## 阶梯动作（⭐ 终止对象 = **回合**，不是会话）
 *
 * | 连续空转回合数 | 动作 |
 * |---|---|
 * | 1 | 在 tool_result 里追加提示（**不拦、不浪费一步**） |
 * | 2 | 拦一次工具调用（模型还有一次机会写结论） |
 * | ≥3 | 结束**本回合**；连续 3 回合 ⇒ 提示用户（**不终止会话**） |
 */

/* ──────────────────────────────────────────────────────────────────────
 * ⭐⭐ v1.0.33 / fix-27 W5 —— **空转（spin）判据**
 * ──────────────────────────────────────────────────────────────────────
 *
 * ## 为什么加这个（用户 2026-10-24 的原话）
 *
 * > 「步数配额和时间限制感觉有点奇葩，既然是为了防止空转，就应该检测空转状态，
 * > 记录空转次数，连续多次终止会话即可，没必要把整个会话限制死了。」
 *
 * ⭐ **方向完全正确**，而 fix-27 已经把「锁死整个会话」的 bug 修掉了
 *   （key 不对齐 ⇒ 回合级预算退化成了会话级永久配额）。
 *
 * ## 但绝对步数**仍然**不是好判据
 *
 * fix-26 已经吃过这个亏：60 步把真任务腰斩 ⇒ 放宽到 200 步。
 * 可 200 步仍然把两件事混为一谈：
 * - **正常的长任务**（177 步 ≈ 15.3M token）—— 不该被砍；
 * - **真空转**（356 步 / 3h35m / 32.5M token / 零结论）—— 必须被砍。
 *
 * ⇒ 判据应当是「**有没有进展**」，不是「走了多少步」。
 *
 * ## 进展信号（任一命中即算「这一步有进展」）
 *
 * 1. `write` / `edit` 工具**成功**（`tool_result.isError === false`）；
 * 2. `update_plan` 被调用（计划推进 —— 进度面板的权威来源）；
 * 3. assistant 产出了**非空自然语言**（不是纯工具调用）。
 *
 * ## 空转信号
 *
 * 连续 `spinThreshold` 步（默认 50）**没有任何进展信号**
 * ⇒ 且最近 `repeatWindow` 步（默认 8）里同一「工具调用指纹」出现 ≥
 *   `repeatThreshold` 次（默认 6）⇒ 判定为**空转**（在原地打转）。
 *
 * ## 阶梯动作（⭐ 终止对象 = **回合**，不是会话）
 *
 * | 连续空转回合数 | 动作 |
 * |---|---|
 * | 1 | 在 tool_result 里追加一句提示（**不拦、不浪费一步** —— fix-26 血泪教训） |
 * | 2 | 拦**一次**工具调用，理由里要求「写阶段性结论」 |
 * | ≥3 | `turn_end` 返回 `{continue:false}` 结束**本回合**，并记下人话原因 |
 *
 * ⭐ **会话级只计数与提示**，**绝不**因为空转而销毁用户上下文。
 *   绝对上限（200 步 / 2h）**保留为兜底**（防 32M token 那种量级）。
 */

/** 连续多少步**无进展**才判定为空转（默认 50）。 */
export const DEFAULT_SPIN_THRESHOLD = 50;

/** 判定「在原地打转」时回看多少步的工具调用指纹。 */
export const DEFAULT_REPEAT_WINDOW = 8;

/** 同一指纹在窗口内出现多少次算「打转」。 */
export const DEFAULT_REPEAT_THRESHOLD = 6;

/** 连续几个回合都空转 ⇒ 提示用户（仍**不**终止会话）。 */
export const DEFAULT_SPIN_STREAK_LIMIT = 3;


/** ⭐ 空转判据的状态（挂在回合预算状态上）。 */
import type { TurnBudgetLimits } from './turn-budget';

export interface SpinState {
  /** 连续**无进展**的步数（任一进展信号命中即清零）。 */
  noProgressSteps: number;
  /** ⭐ 本回合是否已因空转**拦过一次**工具调用（level≥2）。 */
  spinBlocked: boolean;
  /** 最近若干步的工具调用指纹（判断「在原地打转」）。 */
  fingerprints: string[];
  /** 本回合是否已经因为空转提示过（避免每步都刷）。 */
  spinHintIssued: boolean;
  /**
   * ⭐ plan 189 —— 拦一次工具调用之后，是否**已经给过**模型一次写结论的机会。
   * 给过之后它还在调工具 ⇒ 才真正结束本回合（`turn_end` 返回 `{continue:false}`）。
   */
  spinConcludeGranted: boolean;
}

/** 从 message.content（字符串或内容块数组）里抽出纯文本。 */
export function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      const b = block as { type?: unknown; text?: unknown };
      return b?.type === 'text' && typeof b.text === 'string' ? b.text : '';
    })
    .join('');
}

/**
 * 工具调用的**指纹**（toolName + 参数摘要）。
 *
 * ⭐ 用途：识别「**在原地打转**」—— 同一个命令反复执行（fix-25 实测：
 * 356 步里有 206 次 bash，其中大量是同一类命令）⇒ 没有新进展。
 */
export function toolCallFingerprint(toolName: string, input: unknown): string {
  let args = '';
  try {
    args = JSON.stringify(input ?? {}) ?? '';
  } catch {
    args = String(input);
  }
  // ⭐ 参数可能很长 ⇒ 只取前 200 字符（够区分「同一条命令」）。
  return `${toolName}:${args.slice(0, 200)}`;
}

/** 一次进展判定。 */
export type ProgressKind = 'write' | 'edit' | 'plan' | 'assistant-text' | 'none';

/**
 * ⭐ plan 189 —— assistant 消息里**带不带工具调用**。
 *
 * ## 为什么需要它（真机取证：同一条命令重复 14 次没被拦）
 *
 * 旧实现只要 assistant 产出非空文本就清零「无进展步数」。但真机里模型几乎
 * **每一步都带一句旁白**（「让我修复引号问题再试一次」）⇒ 计数永远到不了
 * `spinThreshold` ⇒ 空转判据形同虚设。
 *
 * ⇒ 判据收紧为：**伴随工具调用的旁白不是进展**（它只是叙事，不是产出）。
 *   只有「不带工具调用的纯文本」（复盘 / 阶段性结论 / 汇报）才清零计数。
 *   这正是 fix-27 W5 注释里写的本意 ——「一句『好的』就想续命 ⇒ 那不是进展」，
 *   只是旧实现没有落实这个区分。
 *
 * ⭐ 误伤风险由**指纹判据**兜住：长任务连续几十步在读文件/跑测试也不会被拦，
 *   只要命令在变（`repeatWindow` 内同一指纹 < `repeatThreshold` 就不算空转）。
 */
export function hasToolCall(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((block) => (block as { type?: unknown } | null)?.type === 'toolCall');
}

/**
 * 判定这一步**有没有进展**。
 *
 * - `write` / `edit` ⇒ **成功**才算（有失败就不算）；
 * - `update_plan` ⇒ **成功**才算（⭐ fix-32 W1）；
 * - assistant 产出了非空自然语言 ⇒ 算。
 *
 * ⭐ fix-32 W1 —— `update_plan` **失败**（工具结果 `isError === true`）时
 * **不算进展**。
 *
 * 为什么：侧写此前把「被拒的 update_plan」也算成进展 ⇒
 * ① 空转判据永远不触发（模型可以一直重规划、一直不落地）；且
 * ② 计划轻推的计时器被失败调用重置 ⇒ 模型永远收不到「请更新计划」的提醒。
 * ⇒ 长回合就能一直跑、计划一直不推进（2026-10-25 用户实测：
 * 「很久也没有完成一步」）。
 */
export function classifyProgress(args: {
  toolName?: string;
  isError?: boolean;
  assistantText?: string;
}): ProgressKind {
  const name = args.toolName ?? '';
  if (name === 'update_plan') return args.isError === true ? 'none' : 'plan';
  if (name === 'write' || name === 'edit') {
    return args.isError === false ? (name === 'write' ? 'write' : 'edit') : 'none';
  }
  const text = (args.assistantText ?? '').trim();
  if (text.length > 0) return 'assistant-text';
  return 'none';
}

/** 空转判定的结论。 */
export interface SpinVerdict {
  /** 是否判定为空转。 */
  stalled: boolean;
  /** 阶梯等级：1 提示 / 2 拦一次 / 3 结束本回合。 */
  level: 0 | 1 | 2 | 3;
  /** 给模型看的人话理由。 */
  reason?: string;
}

/**
 * ⭐ 空转判定（纯函数）。
 *
 * 条件（两条**同时**满足才算空转）：
 * 1. 连续 `spinThreshold` 步**无任何进展信号**；
 * 2. 最近 `repeatWindow` 步里，同一工具调用指纹出现 ≥ `repeatThreshold` 次
 *    （⇒ 真的在**原地打转**，而不是「在慢慢做一件大事」）。
 *
 * ⚠️ 第 2 条是**关键**：只看第 1 条会误伤「正常的长任务」——
 *   长任务可能连续几十步都在读文件/跑测试（没有 write/edit），
 *   但只要**命令在变**，就说明它在推进。
 */
export function evaluateSpin(
  state: Pick<SpinState, 'noProgressSteps' | 'fingerprints'>,
  limits: Pick<
    TurnBudgetLimits,
    'spinThreshold' | 'repeatWindow' | 'repeatThreshold' | 'spinStreakLimit'
  >,
  /** ⭐ 连续空转的**回合数**（跨回合，由调用方传入 ⇒ 本函数保持纯函数）。 */
  spinStreak = 0,
): SpinVerdict {
  if (state.noProgressSteps < limits.spinThreshold) return { stalled: false, level: 0 };

  const window = state.fingerprints.slice(-limits.repeatWindow);
  const counts = new Map<string, number>();
  for (const f of window) counts.set(f, (counts.get(f) ?? 0) + 1);
  let maxRepeat = 0;
  for (const n of counts.values()) maxRepeat = Math.max(maxRepeat, n);
  if (maxRepeat < limits.repeatThreshold) return { stalled: false, level: 0 };

  const level = Math.min(3, spinStreak + 1) as 1 | 2 | 3;
  return {
    stalled: true,
    level,
    reason:
      `检测到**空转**：连续 ${state.noProgressSteps} 步没有任何实质进展` +
      `（写入 / 计划更新 / 自然语言输出），且最近 ${window.length} 步里同一条命令` +
      `重复了 ${maxRepeat} 次。` +
      (level === 1
        ? '请停止重复执行同一条命令：先说明当前卡在哪一步，或改用别的思路。'
        : '请立即停止调用工具：先用一句话说明已完成什么、还差什么、卡在哪一步。'),
  };
}

