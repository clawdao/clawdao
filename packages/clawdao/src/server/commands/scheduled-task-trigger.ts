/**
 * **定时任务的触发器逻辑** —— plan 076 W3（从 `scheduled-task.ts` 拆出）。
 *
 * ⭐ 单独成文件的原因：这段逻辑（cron 解析 + 下次执行时间计算）**自成一体**，
 *   而且是整个仓里最需要**逐字对齐**的一段逻辑 ⇒ 单独放便于
 *   ① 跨实现差分测试（对拍 Rust 的 `calculate_next_run_from`）、
 *   ② 审阅时一眼看清「时间怎么算的」。
 *
 * ## ⭐ 三段语义（照搬 Rust `commands/scheduled_task.rs`）
 *
 * - `parseField` —— cron 单字段解析（通配 / 单值 / 步长 / 区间 / 列表）
 * - `validateTriggerConfig` —— 触发器配置校验（**中文错误文案逐字照搬**）
 * - `calculateNextRun` —— 下次执行时间
 *   - `once`：本地时间解析，**已过就不排期**
 *   - `interval`：`now + intervalSeconds`
 *   - `cron`：⭐ **按用户本地时区解释** 5 字段 cron，最终转 UTC 存库
 */

import { toRfc3339 } from '../time';

/** Rust `TriggerConfig`（camelCase，字段名带**显式 rename**）。 */
export interface TriggerConfig {
  intervalSeconds?: number | null;
  onceAt?: string | null;
  cronExpression?: string | null;
  promptTemplate?: string | null;
  threshold?: number | null;
  cooldownMs?: number | null;
  maxIntervalMs?: number | null;
  initialIntervalMs?: number | null;
  baseIntervalMs?: number | null;
  minIntervalMs?: number | null;
  loadMultiplier?: number | null;
  smoothing?: number | null;
}

/* --------------------------------------------------- cron 字段解析 */

/**
 * Rust `parse_field` 的逐字镜像。
 *
 * 支持：通配、单值、步长（`步长/N`、`步长/M-N/S`）、区间、列表。
 * @returns 允许的离散值集合（已排序去重）；非法 ⇒ `null`
 */
export function parseField(field: string, min: number, max: number): number[] | null {
  if (field.length === 0) return null;
  const allowed: number[] = [];
  for (const rawPart of field.split(',')) {
    const part = rawPart.trim();
    if (part.length === 0) return null;

    if (part.startsWith('*/')) {
      const rest = part.slice(2);
      const slash = rest.indexOf('/');
      if (slash >= 0) {
        // 步长 + 区间：`步长/M-N/S`
        const range = rest.slice(0, slash);
        const stepStr = rest.slice(slash + 1);
        const step = Number(stepStr);
        if (!Number.isInteger(step) || step === 0) return null;
        const dash = range.indexOf('-');
        if (dash < 0) return null;
        const lo = Number(range.slice(0, dash));
        const hi = Number(range.slice(dash + 1));
        if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
        if (lo > hi) return null;
        for (let v = lo; v <= hi; v += step) allowed.push(v);
        continue;
      }
      // 步长：`步长/N`
      const step = Number(rest);
      if (!Number.isInteger(step) || step === 0) return null;
      for (let v = min; v <= max; v += step) allowed.push(v);
      continue;
    }

    const dash = part.indexOf('-');
    if (dash >= 0) {
      const lo = Number(part.slice(0, dash));
      const hi = Number(part.slice(dash + 1));
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo > hi) return null;
      for (let v = lo; v <= hi; v++) allowed.push(v);
      continue;
    }

    if (part === '*') {
      for (let v = min; v <= max; v++) allowed.push(v);
      continue;
    }

    const v = Number(part);
    if (!Number.isInteger(v)) return null;
    if (v < min || v > max) return null;
    allowed.push(v);
  }
  allowed.sort((a, b) => a - b);
  return [...new Set(allowed)];
}

/* -------------------------------------------------------- 触发器校验 */

/**
 * Rust `validate_trigger_config` 的逐字镜像。
 *
 * @returns `null` = 合法；否则是**错误文案**（照搬 Rust 的中文文案）。
 */
export function validateTriggerConfig(
  triggerType: string,
  config: TriggerConfig,
): string | null {
  switch (triggerType) {
    case 'once': {
      const raw = config.onceAt;
      if (raw === undefined || raw === null) return 'once_at missing';
      if (parseLocalDateTime(raw) === null) {
        return `once_at '${raw}' 无法解析（支持 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DD HH:MM' / RFC3339）`;
      }
      return null;
    }
    case 'interval': {
      const seconds = config.intervalSeconds ?? 3600;
      if (seconds <= 0) return 'interval_seconds 必须 > 0';
      return null;
    }
    case 'cron': {
      const expr = (config.cronExpression ?? '').trim();
      if (expr.length === 0) return 'cron_expression 不能为空';
      const fields = expr.split(/\s+/).filter((f) => f.length > 0);
      if (fields.length !== 5) {
        return `cron 表达式必须是 5 字段（分 时 日 月 周），当前 ${fields.length} 字段：'${expr}'`;
      }
      if (parseField(fields[0], 0, 59) === null) return `分钟字段无效：'${fields[0]}'`;
      if (parseField(fields[1], 0, 23) === null) return `小时字段无效：'${fields[1]}'`;
      if (parseField(fields[2], 1, 31) === null) return `日期字段无效：'${fields[2]}'`;
      if (parseField(fields[3], 1, 12) === null) return `月份字段无效：'${fields[3]}'`;
      if (parseField(fields[4], 0, 6) === null) {
        return `星期字段无效：'${fields[4]}'（ClawDao 只支持数字 0-6 / *,MON-FRI 等英文缩写不支持）`;
      }
      return null;
    }
    default:
      return `不支持的 trigger_type：'${triggerType}'（仅 once / interval / cron）`;
  }
}

/* ------------------------------------------------------ 下次执行时间 */

/**
 * 解析「本地时间」字面量（Rust：`NaiveDateTime::parse_from_str` → `Local`）。
 *
 * 支持 `'YYYY-MM-DD HH:MM:SS'`、`'YYYY-MM-DD HH:MM'`、RFC3339。
 * @returns 本地时刻的 `Date`；解析失败 ⇒ `null`
 */
function parseLocalDateTime(raw: string): Date | null {
  // ① 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DD HH:MM'（**无时区** ⇒ 按本地解析）
  const naive = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (naive) {
    const [, y, mo, d, h, mi, s] = naive;
    const local = new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      Number(s ?? 0),
      0,
    );
    // ⚠️ 本地时间**不存在**（夏令时跳变）⇒ Rust 的 `.single()` 返回 None。
    if (
      local.getFullYear() !== Number(y) ||
      local.getMonth() !== Number(mo) - 1 ||
      local.getDate() !== Number(d) ||
      local.getHours() !== Number(h) ||
      local.getMinutes() !== Number(mi)
    ) {
      return null;
    }
    return local;
  }
  // ② RFC3339
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * ⭐ cron 的下一次执行时刻（**核心算法**）。
 *
 * @param expr     5 字段 cron 表达式
 * @param now      起始时刻
 * @param offsetAt 取某个时刻的**本地时区偏移**（分钟，东为正）
 *                  - 本地时区 ⇒ `(d) => -d.getTimezoneOffset()`
 *                  - UTC（对拍用）⇒ `() => 0`
 */
function cronNext(
  expr: string,
  now: Date,
  offsetAt: (d: Date) => number,
): string | null {
  const fields = expr.split(/\s+/).filter((f) => f.length > 0);
  if (fields.length !== 5) return null;
  const minuteVals = parseField(fields[0], 0, 59);
  const hourVals = parseField(fields[1], 0, 23);
  const domVals = parseField(fields[2], 1, 31);
  const monthVals = parseField(fields[3], 1, 12);
  const dowVals = parseField(fields[4], 0, 6);
  if (!minuteVals || !hourVals || !domVals || !monthVals || !dowVals) return null;

  const domWild = fields[2] === '*';
  const dowWild = fields[4] === '*';

  /** 把「墙钟时刻」⇒ 真实时刻（按给定时区偏移换算）。 */
  const build = (
    y: number,
    mo: number,
    d: number,
    h: number,
    mi: number,
  ): Date | null => {
    const wallMs = Date.UTC(y, mo - 1, d, h, mi, 0, 0);
    // 迭代两次收敛 DST 边界（Rust 的 `Local.with_ymd_and_hms` 会解析夏令时）。
    let guess = new Date(wallMs - offsetAt(new Date(wallMs)) * 60000);
    const refined = new Date(wallMs - offsetAt(guess) * 60000);
    if (refined.getTime() !== guess.getTime()) guess = refined;
    // ⚠️ 换算回去的墙钟与请求的不一致 ⇒ 该本地时刻**不存在**（夏令时跳变）
    //   ⇒ Rust 的 `.single()` 返回 None ⇒ 这里也返回 None。
    const back = new Date(guess.getTime() + offsetAt(guess) * 60000);
    if (
      back.getUTCFullYear() !== y ||
      back.getUTCMonth() + 1 !== mo ||
      back.getUTCDate() !== d ||
      back.getUTCHours() !== h ||
      back.getUTCMinutes() !== mi
    ) {
      return null;
    }
    return guess;
  };

  /** 取「墙钟」字段（按给定偏移换算成 UTC 字段来读）。 */
  const wall = (instant: Date) => {
    const shifted = new Date(instant.getTime() + offsetAt(instant) * 60000);
    return {
      y: shifted.getUTCFullYear(),
      mo: shifted.getUTCMonth() + 1,
      d: shifted.getUTCDate(),
      h: shifted.getUTCHours(),
      mi: shifted.getUTCMinutes(),
      weekday: shifted.getUTCDay(), // 0 = 周日
    };
  };

  // 从「now + 1 分钟」开始（保证严格 > now），秒/纳秒截断
  const start = new Date(now.getTime() + 60000);
  let candidate = new Date(
    Date.UTC(
      start.getUTCFullYear(),
      start.getUTCMonth(),
      start.getUTCDate(),
      start.getUTCHours(),
      start.getUTCMinutes(),
      0,
      0,
    ),
  );
  const end = now.getTime() + 4 * 365 * 24 * 3600 * 1000;

  let guard = 0;
  while (candidate.getTime() < end) {
    // ⭐ 步数上限（Rust 没有，但 Rust 的循环每次都推进 ⇒ 也会收敛；
    //   这里加个上限避免表达式病态时死循环）。
    if (++guard > 500000) return null;

    const w = wall(candidate);

    // 1. 月份
    const targetMonth = monthVals.find((v) => v >= w.mo) ?? monthVals[0];
    if (targetMonth !== w.mo) {
      const y = targetMonth < w.mo ? w.y + 1 : w.y;
      const next = build(y, targetMonth, 1, 0, 0);
      if (!next) return null;
      candidate = next;
      continue;
    }

    // 2. 日 / 周
    const domOk = domVals.includes(w.d);
    const dowOk = dowVals.includes(w.weekday);
    const dayMatch = domWild && dowWild ? true : domWild ? dowOk : dowWild ? domOk : domOk || dowOk;
    if (!dayMatch) {
      const tomorrow = new Date(
        Date.UTC(w.y, w.mo - 1, w.d + 1, 0, 0, 0, 0),
      );
      const next = build(
        tomorrow.getUTCFullYear(),
        tomorrow.getUTCMonth() + 1,
        tomorrow.getUTCDate(),
        0,
        0,
      );
      if (!next) return null;
      candidate = next;
      continue;
    }

    // 3. 小时
    const targetHour = hourVals.find((v) => v >= w.h) ?? hourVals[0];
    if (targetHour !== w.h) {
      let y = w.y;
      let mo = w.mo;
      let d = w.d;
      if (targetHour < w.h) {
        const tomorrow = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1, 0, 0, 0, 0));
        y = tomorrow.getUTCFullYear();
        mo = tomorrow.getUTCMonth() + 1;
        d = tomorrow.getUTCDate();
      }
      const next = build(y, mo, d, targetHour, 0);
      if (!next) return null;
      candidate = next;
      continue;
    }

    // 4. 分钟
    const targetMinute = minuteVals.find((v) => v >= w.mi) ?? minuteVals[0];
    if (targetMinute !== w.mi) {
      let y = w.y;
      let mo = w.mo;
      let d = w.d;
      let h = w.h;
      if (targetMinute < w.mi) {
        const later = hourVals.find((v) => v > w.h);
        if (later !== undefined) {
          h = later;
        } else {
          const tomorrow = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1, 0, 0, 0, 0));
          y = tomorrow.getUTCFullYear();
          mo = tomorrow.getUTCMonth() + 1;
          d = tomorrow.getUTCDate();
          h = hourVals[0];
        }
      }
      const next = build(y, mo, d, h, targetMinute);
      if (!next) return null;
      candidate = next;
      continue;
    }

    // 全部匹配
    if (candidate.getTime() > now.getTime()) {
      return toRfc3339(candidate);
    }
    candidate = new Date(candidate.getTime() + 60000);
  }
  return null;
}

/** ⭐ `calculate_next_run_from`（**UTC 口径**，供跨实现差分测试用）。 */
export function calculateNextRunFrom(expr: string, nowUtc: Date): string | null {
  return cronNext(expr.trim(), nowUtc, () => 0);
}

/**
 * Rust `calculate_next_run` 的逐字镜像（**本地时区**口径 = 生产语义）。
 *
 * @returns 下次执行的 UTC 时间（chrono 形状）；不该再排期 ⇒ `null`
 */
export function calculateNextRun(
  triggerType: string,
  config: TriggerConfig,
  now: Date = new Date(),
): string | null {
  switch (triggerType) {
    case 'once': {
      const raw = config.onceAt;
      if (raw === undefined || raw === null) return null;
      const dtLocal = parseLocalDateTime(raw);
      if (!dtLocal) return null;
      if (dtLocal.getTime() <= now.getTime()) return null;
      return toRfc3339(dtLocal);
    }
    case 'interval': {
      const seconds = config.intervalSeconds ?? 3600;
      if (seconds <= 0) return null;
      const offset = -now.getTimezoneOffset();
      const wall = new Date(now.getTime() + offset * 60000 + seconds * 1000);
      const real = new Date(wall.getTime() - offset * 60000);
      return toRfc3339(real);
    }
    case 'cron': {
      const expr = (config.cronExpression ?? '').trim();
      if (expr.length === 0) return null;
      return cronNext(expr, now, (d) => -d.getTimezoneOffset());
    }
    default:
      return null;
  }
}

