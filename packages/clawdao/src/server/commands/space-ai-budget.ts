/**
 * commands/space-ai-budget.ts —— L4 AI 整理的**触发方式 + 输入预算**（plan 166 §4.29）。
 *
 * ## 为什么单独一个文件（2026-12-08）
 *
 * `space-ai-organize.ts` 被本次「两段式整理」推过了 **800 行硬阈值**
 * （CI `check-file-length.mjs` 硬阻断）⇒ 按职责把「预算常量 + 选档函数」抽出来。
 * 这里只有**纯数据与纯函数**，不碰 DB / 文件系统 / 模型。
 *
 * ## 单一机制
 *
 * - 触发方式白名单 `SPACE_AI_TRIGGERS` 只有这一份（`spaceAiRunBegin` 校验用）；
 * - 输入预算的唯一真值是 `budgetForTrigger` / `shallowBudget`
 *   （脚本路径与整理员路径都读它，前端 `spaceAiOrganize.ts` 只做透传）。
 *
 * ⚠️ 对外 import 面不变：`space-ai-organize.ts` 用 `export * from './space-ai-budget'`
 * 继续转出这些名字（既有调用方 / 测试都从那里 import）。
 *
 * @module server/commands/space-ai-budget
 */

import {
  SPACE_AI_SHALLOW_MAX_FILES,
  SPACE_AI_SHALLOW_MAX_HEADINGS,
  SPACE_AI_SHALLOW_MAX_LINKS,
  SPACE_AI_SHALLOW_MAX_TAGS,
  SPACE_AI_SHALLOW_SUMMARY_CHARS,
} from './space-ai-candidates';

/* ───────────────────────────── 触发方式 ───────────────────────────── */

export const SPACE_AI_TRIGGERS = ['manual', 'weekly', 'monthly', 'deep'] as const;
export type SpaceAiTrigger = (typeof SPACE_AI_TRIGGERS)[number];

/**
 * ⭐ **L3 深度整理 = L4 的 `deep` 触发**（plan 166 W2-3）。
 *
 * 不加表、不加第二条管线：同一套提案白名单 / 校验 / 逐条确认，只是
 * **输入预算更宽** + **另一份 skill**（`space-ai-deep.skill.md`）。
 * ⚠️ **永不自动触发** —— `space_ai_due` 只对 `weekly` / `monthly` 放行，
 * cron 不可能发出 `deep`；只有用户点「深度整理」才会。
 */
export function isDeepTrigger(trigger: SpaceAiTrigger): boolean {
  return trigger === 'deep';
}

/* ───────────────────────────── 输入预算 ───────────────────────────── */

/** 单次送进模型的候选文件上限（超出 ⇒ 排队到下次，如实计入 `skippedCount`）。 */
export const SPACE_AI_MAX_FILES = 120;
/** 每个文件的短摘要长度上限（**不灌全文**）。 */
export const SPACE_AI_SUMMARY_CHARS = 160;
export const SPACE_AI_MAX_HEADINGS = 5;
export const SPACE_AI_MAX_LINKS = 8;
export const SPACE_AI_MAX_TAGS = 8;

/** L3 深度整理的输入预算（**只**在 `trigger === 'deep'` 时生效）。 */
export const SPACE_AI_DEEP_MAX_FILES = 300;
export const SPACE_AI_DEEP_SUMMARY_CHARS = 400;
export const SPACE_AI_DEEP_MAX_HEADINGS = 12;
export const SPACE_AI_DEEP_MAX_LINKS = 20;
export const SPACE_AI_DEEP_MAX_TAGS = 12;
export const SPACE_AI_DEEP_MAX_OUTPUT_TOKENS = 8000;

/** 建议给模型的输出上限（token）。 */
export const SPACE_AI_MAX_OUTPUT_TOKENS = 4000;

/** 一次运行的输入预算（按 trigger 选档 —— 唯一真值，脚本也读它）。 */
export interface SpaceAiBudget {
  mode: 'standard' | 'deep';
  maxFiles: number;
  summaryChars: number;
  maxHeadings: number;
  maxLinks: number;
  maxTags: number;
  maxOutputTokens: number;
}

export function budgetForTrigger(trigger: SpaceAiTrigger): SpaceAiBudget {
  if (isDeepTrigger(trigger)) {
    return {
      mode: 'deep',
      maxFiles: SPACE_AI_DEEP_MAX_FILES,
      summaryChars: SPACE_AI_DEEP_SUMMARY_CHARS,
      maxHeadings: SPACE_AI_DEEP_MAX_HEADINGS,
      maxLinks: SPACE_AI_DEEP_MAX_LINKS,
      maxTags: SPACE_AI_DEEP_MAX_TAGS,
      maxOutputTokens: SPACE_AI_DEEP_MAX_OUTPUT_TOKENS,
    };
  }
  return {
    mode: 'standard',
    maxFiles: SPACE_AI_MAX_FILES,
    summaryChars: SPACE_AI_SUMMARY_CHARS,
    maxHeadings: SPACE_AI_MAX_HEADINGS,
    maxLinks: SPACE_AI_MAX_LINKS,
    maxTags: SPACE_AI_MAX_TAGS,
    maxOutputTokens: SPACE_AI_MAX_OUTPUT_TOKENS,
  };
}

/**
 * ⭐ v1.0.38 —— **浅处理预算**（整理员路径用；用户 2026-12-08 拍板）。
 *
 * 与标准/deep 档的差别只有一条，但它就是省 token 的杠杆：**不灌摘要**
 * （`summaryChars: 0` ⇒ 不读盘、不送模型），覆盖面反而从 120/300 提到 800。
 * 需要内容时由整理员在深处理阶段用 `space_read` **按需**读（带硬预算）。
 */
export function shallowBudget(trigger: SpaceAiTrigger): SpaceAiBudget {
  const base = budgetForTrigger(trigger);
  return {
    mode: base.mode,
    maxFiles: SPACE_AI_SHALLOW_MAX_FILES,
    summaryChars: SPACE_AI_SHALLOW_SUMMARY_CHARS,
    maxHeadings: SPACE_AI_SHALLOW_MAX_HEADINGS,
    maxLinks: SPACE_AI_SHALLOW_MAX_LINKS,
    maxTags: SPACE_AI_SHALLOW_MAX_TAGS,
    maxOutputTokens: base.maxOutputTokens,
  };
}
