/**
 * utils/relativeTime.ts —— 相对时间格式化的**唯一实现**（plan 127）
 *
 * ── 为什么提到这里 ──────────────────────────────────────────────────────
 * 仓内原本有两份**逐字同款**的相对时间格式化：
 *   · `features/feedback/format.ts` 的 `formatRelativeTime`
 *   · `services/memory/retrieval.ts` 的 `formatRelative`（私有函数）
 * ⇒ 同一个机制两份实现（违 coding-standards §10 单一机制）。
 *
 * 本文件把**反馈那一份**（有单测、行为已定型）提到中立位置，
 * `features/feedback/format.ts` 改为**再导出** ⇒ 既有调用点一行都不用改。
 * ⚠️ `services/memory/retrieval.ts` 的那份**本轮不动**（属 scope 外），
 *    只在这里单列报告 ⇒ 见 plan 127 §4。
 *
 * ── 行为保持逐字不变（移动，不是重写）──────────────────────────────────
 * ⚠️ `fallback` 默认值是「未响应」—— 那是**反馈**语境（issue 还没人回）的措辞。
 *    其它语境（如通知）请**先判空再渲染**，别把这句话显示出去。
 *
 * @module utils/relativeTime
 */

/** 相对时间格式化的可选参数。 */
export interface RelativeTimeOptions {
  /** 无法解析时的兜底文案（默认「未响应」）。 */
  fallback?: string;
  /**
   * 超过这个天数后**改用绝对日期**（`YYYY-MM-DD`）。
   *
   * ⚠️ 为什么需要它：**LLM 语境**下「3 个月前」不如「2026-03-01」精确
   * （模型不知道「现在」是哪天）⇒ 给提示词用的时间要带绝对日期。
   * 0 = 不启用（一直用相对时间）。
   */
  absoluteAfterDays?: number;
}

/**
 * 「刚刚 / 5 分钟前 / 3 天前」。
 *
 * @param iso 时间戳（ISO 字符串）
 * @param now 当前时间（毫秒；默认 `Date.now()`，便于单测注入）
 * @param options 兜底文案 / 绝对日期阈值
 */
export function formatRelativeTime(
  iso?: string | null,
  now: number = Date.now(),
  options: RelativeTimeOptions = {},
): string {
  const { fallback = '未响应', absoluteAfterDays = 0 } = options;

  if (!iso) return fallback;
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return fallback;
  const diff = now - time;
  if (diff < 0) return '刚刚';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (absoluteAfterDays > 0 && days >= absoluteAfterDays) {
    return new Date(time).toISOString().slice(0, 10);
  }
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}
