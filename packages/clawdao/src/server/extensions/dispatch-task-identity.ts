/**
 * dispatch-task-identity.ts —— v1.0.39 / plan 177：**这一单是不是「同一件活」**。
 *
 * ## 为什么必须有它（真机 2026-12-09，用户原话）
 *
 * > 「我持续添加任务和派工，最后只能最后一条完成任务，前面的工作都被终止，
 * >  这是一个非常弱智的处理逻辑。我们前面处理过，为了防止一个任务派工两次
 * >  浪费 token，结果现在它居然**不区分是否一个任务**直接取消前面的派工了。」
 *
 * ### 真机取证（`~/.clawdao/dispatches.jsonl`，2026-12-09，363 单里 4 单被取代）
 *
 * | 旧单（被杀） | 被谁杀 | 同一件活？ |
 * |---|---|---|
 * | 10:08:07「limschain.com 反馈体系全流程排查」 | 10:08:42 同会话「Issue 工作台打通」 | ❌ |
 * | 10:08:42「Issue 工作台打通」 | 10:16:17 另一会话「上一版本遗留问题 plan」 | ❌ |
 * | 10:16:17「上一版本遗留问题 plan」 | 10:31:18 另一会话「CEO 会话派工标注 UI」 | ❌ |
 *
 * ⇒ 取代判据（`dispatch-supersede.ts`）**完全没有「任务身份」这一维**：
 *   只看「同员工 + 同会话/同目录 + 还在跑」⇒ 任何新派工都会顶掉前一单。
 *
 * ## 判据：归一后**逐字相同**（确定性，零误杀）
 *
 * ⚠️ plan 155 实测否决过「文本**相似度**」启发式（同一件活 Jaccard ∈ [0.060, 0.178]，
 *   不同的活 ∈ [0.050, 0.338] ⇒ 区间完全重叠 ⇒ 任何阈值都误杀或漏判）。
 *   ⇒ 这里**不做相似度**，只做**相等**：归一（NFKC + 去全部空白）后取指纹比。
 *
 * ## 归一为什么只做这两件事
 *
 * - `NFKC`：全角/半角、兼容字符统一（中文标点差异不该算两件活）；
 * - 去全部空白：换行 / 缩进 / 空格数量差异不该算两件活。
 * - ⛔ **不**做大小写折叠、**不**做标点剥离：那些会让「不同的活」被判成同一件
 *   ⇒ 误杀代价远大于漏判（漏判还有 CEO 的 `cancel_running_task` 兜底）。
 *
 * ## 判据不可得 ⇒ **不是同一件活**（宁可并行也不误杀）
 *
 * 指纹为空（老快照 / 新单没算）⇒ `isSameTaskFingerprint` 返回 false
 * ⇒ 取代不会发生。这与 plan 145「宁可并行也不误杀」的哲学一致。
 *
 * @module server/extensions/dispatch-task-identity
 */

import { createHash } from 'node:crypto';

/**
 * 归一任务文本：`NFKC` + 去掉**全部**空白。
 *
 * @returns 空串表示「没有可用文本」（判据不可得）。
 */
export function normalizeTaskText(text: string | null | undefined): string {
  if (typeof text !== 'string') return '';
  return text.normalize('NFKC').replace(/\s+/g, '');
}

/**
 * 任务指纹：`sha256(归一文本)` 的前 32 位 hex。
 *
 * @returns 空串表示「没有可用文本」⇒ 判据不可得（调用方必须当作「不是同一件活」）。
 */
export function taskFingerprint(text: string | null | undefined): string {
  const normalized = normalizeTaskText(text);
  if (normalized === '') return '';
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

/**
 * 两个指纹是不是**同一件活**。
 *
 * ⭐ 任一侧为空 ⇒ `false`（判据不可得 ⇒ 不取代）。
 */
export function isSameTaskFingerprint(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return typeof a === 'string' && a !== '' && a === b;
}

/**
 * 派工时用来算指纹的**任务正文**（含补充上下文）。
 *
 * ⚠️ 为什么把 `context` 一起算进去：上下文不同 ⇒ 交付要求不同 ⇒ **是不同的活**
 * ⇒ 不该互相取代（零误杀优先）。
 */
export function dispatchTaskText(task: string, context?: string | null): string {
  const ctx = typeof context === 'string' ? context.trim() : '';
  return ctx ? `${task}\n\n补充上下文：\n${ctx}` : task;
}
