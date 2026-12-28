/**
 * features/feedback/format.ts —— 纯函数：时间 / 数值格式化（plan 099 / §22 W-C）
 *
 * 抽成纯函数是为了能单测（渲染层的时间格式化最难测）。
 *
 * @module features/feedback/format
 */

/**
 * 「刚刚 / 5 分钟前 / 3 天前」—— 空值显示「未响应」。
 *
 * ⭐ v1.0.35 / plan 127 —— **实现已提到 `utils/relativeTime.ts`**（中立位置）：
 *   通知铃铛也要「5 分钟前」，若这里再抄一份就是**同一机制两份实现**
 *   （违 coding-standards §10）⇒ 本文件改为**再导出**，既有调用点一行都不用改。
 *   （`services/memory/retrieval.ts` 里还有一份私有的同款 —— 本轮属 scope 外，只报告。）
 */
export { formatRelativeTime } from '../../utils/relativeTime';

/** 绝对时间（详情抽屉 / 租约到期用）。 */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '—';
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * ⭐ v1.0.38 / plan 175 —— **排期时刻**的友好写法（服务端给的事实，原样呈现）。
 *
 * - 今天 ⇒ 「今天 09:00」
 * - 明天 ⇒ 「明天 09:00」
 * - 更远 ⇒ 「2026-12-20 09:00」
 *
 * ⚠️⚠️ **本函数只格式化，不做裁决**：
 *   「到点没到点」「该不该现在跑」**全部是服务端的事**（客户端不许自己判 —— S3）。
 *   这里**不会**产出「已到点 / 该执行了」这类结论，只把服务端给的时刻换个说法。
 */
export function formatScheduleMoment(iso?: string | null, now: number = Date.now()): string {
  if (!iso) return '—';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '—';
  const target = new Date(time);
  const reference = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock = `${pad(target.getHours())}:${pad(target.getMinutes())}`;
  const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((dayStart(target) - dayStart(reference)) / 86_400_000);
  if (diffDays === 0) return `今天 ${clock}`;
  if (diffDays === 1) return `明天 ${clock}`;
  return formatDateTime(iso);
}

/** 秒 → 「96s」/「2 分 05 秒」。 */
export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes} 分 ${String(rest).padStart(2, '0')} 秒`;
}

/** 毫秒 → 剩余秒（租约倒计时用）。 */
export function remainingSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}
