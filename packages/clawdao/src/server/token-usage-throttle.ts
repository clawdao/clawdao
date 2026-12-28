/**
 * `src/server/token-usage-throttle.ts` —— **token 用量事件的节流**（v1.0.33 / fix-43）。
 *
 * ## ⭐⭐⭐ 为什么需要它（真机取证 2026-10-29）
 *
 * `bus_events` 表被单个 topic 吃光预算，根因之一是**事件量本身太大**。
 * 真机统计（Lisa 员工会话 20 分钟的事件构成）：
 *
 * ```
 * session.token_usage   7602   ← ⭐ 占 50%
 * thinking              4330
 * text                  3209
 * unknown                115
 * tool_event              69
 * status_change           22
 * session.compacted        5
 * error                    4
 * ─────────────────────────────
 * 合计                 15324
 * ```
 *
 * `session.token_usage` 是**每个 SDK 事件**都发一条（原始事件里带着累计 usage）
 * ⇒ 6.3 条/秒 ⇒ 光它一个就把一个 topic 撑到 30000 行。
 *
 * ## 为什么节流**不丢信息**
 *
 * 前端消费方（`tokenUsageBridge` → `setUsage({ contextTokens })`）和 CLI
 * （`stats.usage = usage`）用的都是**绝对值**（provider 报的累计 token）
 * ⇒ 中间那些「每几百毫秒重复一次同一个累计值」的事件**没有任何信息量**
 * ⇒ 只保留节流窗口内的**最后一条** ⇒ 展示值完全一致。
 *
 * ⚠️ 这也是本模块**只**节流 `session.token_usage`、不碰其它事件类型的原因：
 * `thinking` / `text` / `tool_event` 是**增量**，节流它们会丢内容。
 *
 * @module server/token-usage-throttle
 */

/** 一条用量快照（与服务端 publish 的字段一一对应）。 */
export interface TokenUsageSnapshot {
  input: number;
  output: number;
  total: number;
}

/** 默认节流窗口：1 秒。 */
export const DEFAULT_TOKEN_USAGE_THROTTLE_MS = 1000;

/**
 * 节流窗口（运行时可调）。
 *
 * ⚠️ 只在**测试**里调到很小 ⇒ 生产默认不变。
 */
export function tokenUsageThrottleMs(): number {
  const raw = process.env.CLAWDAO_TOKEN_USAGE_THROTTLE_MS;
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TOKEN_USAGE_THROTTLE_MS;
}

/** 一个会话的节流状态。 */
export interface ThrottleEntry {
  /** 上一次**真正发出**的时刻。 */
  lastSentAt: number;
  /** 待发的最新快照（窗口内的后来者覆盖先来者）。 */
  pending?: TokenUsageSnapshot;
  /** 已排定的发送定时器。 */
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * ⭐ 纯函数：这一步该怎么走。
 *
 * - `send-now`：距上次发送已超过窗口 ⇒ 立刻发；
 * - `defer`：窗口内 ⇒ 记下 pending，稍后发（**后来者覆盖先来者**）；
 * - `no-op`：窗口内且**已经有** pending ⇒ 只需覆盖 pending，不必再排定时器。
 */
export function decideTokenUsagePublish(opts: {
  entry: ThrottleEntry | undefined;
  now: number;
  intervalMs: number;
}): 'send-now' | 'defer' | 'no-op' {
  if (opts.intervalMs <= 0) return 'send-now';
  if (!opts.entry) return 'send-now';
  const elapsed = opts.now - opts.entry.lastSentAt;
  if (elapsed >= opts.intervalMs) return 'send-now';
  if (opts.entry.pending) return 'no-op';
  return 'defer';
}

/** 节流器（可注入 `now` / `send` ⇒ 单测可秒级复现）。 */
export interface TokenUsageThrottle {
  /** 提交一条用量快照（可能立即发，也可能被节流）。 */
  publish(sessionKey: string, snapshot: TokenUsageSnapshot): void;
  /** 丢弃某会话的节流状态（会话结束 / 回收时调用）。 */
  dispose(sessionKey: string): void;
  /** 测试 seam：清空全部状态 + 取消定时器。 */
  reset(): void;
}

/** 节流器的可选项。 */
export interface TokenUsageThrottleOptions {
  /** 窗口（毫秒）。 */
  intervalMs?: number;
  /** 时钟（测试可注入）。 */
  now?: () => number;
  /** 真正发送。 */
  send: (sessionKey: string, snapshot: TokenUsageSnapshot) => void;
}

/**
 * 造一个节流器。
 *
 * ⭐ **trailing edge**：窗口内的快照不丢，只是**延后**到窗口末尾发出去
 * ⇒ 最后一条用量**一定会**送达（不会停在 pending 里丢失）。
 */
export function createTokenUsageThrottle(opts: TokenUsageThrottleOptions): TokenUsageThrottle {
  const intervalMs = opts.intervalMs ?? tokenUsageThrottleMs();
  const now = opts.now ?? (() => Date.now());
  const entries = new Map<string, ThrottleEntry>();

  const flush = (sessionKey: string): void => {
    const entry = entries.get(sessionKey);
    if (!entry) return;
    const snapshot = entry.pending;
    if (!snapshot) return;
    entry.pending = undefined;
    entry.lastSentAt = now();
    opts.send(sessionKey, snapshot);
  };

  return {
    publish(sessionKey: string, snapshot: TokenUsageSnapshot): void {
      let entry = entries.get(sessionKey);
      if (!entry) {
        entry = { lastSentAt: 0 };
        entries.set(sessionKey, entry);
      }
      const decision = decideTokenUsagePublish({
        entry,
        now: now(),
        intervalMs,
      });
      if (decision === 'send-now') {
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
        }
        entry.pending = undefined;
        entry.lastSentAt = now();
        opts.send(sessionKey, snapshot);
        return;
      }
      // ⭐ 后来者覆盖先来者（绝对值 ⇒ 只有最新的有意义）。
      entry.pending = snapshot;
      if (decision === 'defer' && !entry.timer) {
        const waitMs = Math.max(1, intervalMs - (now() - entry.lastSentAt));
        entry.timer = setTimeout(() => {
          entry!.timer = undefined;
          flush(sessionKey);
        }, waitMs);
        if (typeof entry.timer.unref === 'function') entry.timer.unref();
      }
    },
    dispose(sessionKey: string): void {
      const entry = entries.get(sessionKey);
      if (entry?.timer) clearTimeout(entry.timer);
      entries.delete(sessionKey);
    },
    reset(): void {
      for (const entry of entries.values()) {
        if (entry.timer) clearTimeout(entry.timer);
      }
      entries.clear();
    },
  };
}
