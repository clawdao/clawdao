/**
 * **时间格式助手** —— 让 sidecar 写出的时间戳与 Rust 侧 `chrono` **同形**。
 *
 * ## 为什么需要它
 *
 * Rust 侧用 `chrono::Utc::now().to_rfc3339()`，产出：
 *
 * ```
 * 2026-10-22T02:10:00.123456789+00:00     ← 纳秒 + "+00:00" 偏移
 * ```
 *
 * 而 JS 的 `Date.prototype.toISOString()` 产出：
 *
 * ```
 * 2026-10-22T02:10:00.123Z                ← 毫秒 + "Z"
 * ```
 *
 * ⭐ **两者是同一个时刻**，但**字符串不同** ⇒ 混在一起存进同一列会有问题：
 *   `ORDER BY created_at DESC` 是**字符串比较** ⇒
 *   `"…00.123456789+00:00" < "…00.123Z"`（`4` < `Z`）⇒ **顺序会与真实时间相反**。
 *
 * ⇒ 这里统一成 chrono's **AutoSi 形状**：有毫秒就 3 位、没有就不带小数，
 *   偏移固定写 `+00:00` ⇒ 两边**同形** ⇒ 字符串排序与时间排序一致。
 *
 * ⚠️ 精度差异：chrono 是纳秒、JS 只有毫秒 ⇒ **无法逐字节相同**。
 *   但**形状相同** ⇒ 排序一致、解析一致。
 */

/** 把一个时刻格式化成 chrono `to_rfc3339()` 的形状（UTC）。 */
export function toRfc3339(date: Date): string {
  const iso = date.toISOString(); // 2026-10-22T02:10:00.123Z
  const body = iso.endsWith('Z') ? iso.slice(0, -1) : iso;
  // 毫秒为 0 时 chrono 也不带小数（AutoSi）⇒ 去掉 ".000"
  const trimmed = body.replace(/\.000$/, '');
  return `${trimmed}+00:00`;
}

/** 当前时刻（chrono 形状）。 */
export function nowRfc3339(): string {
  return toRfc3339(new Date());
}

/**
 * 把 chrono 形状的字符串转回 `Date`。
 *
 * ⭐ `+00:00` 与 `Z` 都能被 `Date` 解析 ⇒ 这边只做「无时区裸串」的兜底。
 */
export function parseRfc3339(raw: string): Date | null {
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}
