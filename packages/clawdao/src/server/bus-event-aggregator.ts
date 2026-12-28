/**
 * `bus-event-aggregator.ts` —— v1.0.34 / plan 105 W7
 *
 * ## 病：持久化层被「词级增量」淹没
 *
 * 真机取证（`~/.clawdao/agent-server.db`）：
 *
 * ```
 * SELECT json_extract(event_json,'$.type'), count(*), sum(length(event_json))
 *   FROM bus_events GROUP BY 1 ORDER BY 2 DESC;
 *
 * thinking               | 34997 | 3058702   ← ⭐ 91% 的行
 * unknown                |  1766 | 7276019
 * tool_event             |  1732 | 1371168
 * text                   |  1299 |  101858
 * ```
 *
 * 而 `thinking` 的载荷是**词级**的：
 *
 * ```
 * "Let" / " me" / " understand" / " the" / " two" / " tasks" …
 * ```
 *
 * ⇒ 一个 10 分钟的 CEO 回合能产生 **2000~3000 条** thinking 增量。
 *
 * ## ⭐ 专业的做法：**分层**（业界共识）
 *
 * Claude Code / Pi SDK / OpenCode 的共同做法是**把「传输层」与「存储层」分开**：
 *
 * | 层 | 形态 | 目的 |
 * |---|---|---|
 * | **传输**（SSE / 流式） | **增量**（`thinking_delta`） | 实时显示 ⇒ 必须逐字 |
 * | **存储**（会话 / 落库） | **聚合块**（一个 thinking block） | 恢复 / 重放 ⇒ 只需要终态 |
 *
 * ⭐ 本仓的病正是**把传输层的形态直接灌进了存储层**。
 *
 * ## 本模块做什么（**只动存储层**）
 *
 * 把**落库前**的一段连续增量合并成**一条**聚合事件：
 *
 * ```
 * {type:'thinking', payload:{text:'Let me understand the two tasks:', aggregated:30000}}
 * ```
 *
 * ⚠️ **实时流一个字都不改** ⇒ 用户看到的打字机效果**完全不变**。
 *
 * ## 为什么「合并」是**无损**的
 *
 * ① 文本**逐字保留**（只是拼在一起）⇒ 内容不丢；
 * ② 重放时前端把它当**一次**增量追加 ⇒ 最终文本与实时路径**一致**
 *   （FE 的 `liveThinking.appendThinkingDelta` 是**追加**语义）。
 *
 * ## ⭐ 为什么不会「重复投递」
 *
 * 聚合**只发生在「已经离开内存 buffer 的那一段」**（落库前）
 * ⇒ 同一段文本**要么**在内存里（原始增量），**要么**在 DB 里（聚合块）
 * ⇒ **不可能同时出现两份** ⇒ 断线重连不会重复。
 *
 * ## 打断规则（什么会结束一段聚合）
 *
 * 只有**非增量**事件会打断（`tool_event` / `status_change` / `error` /
 * `complete` / `approval_required` …）⇒ 增量之间是连续的。
 *
 * ⚠️ `text` 与 `thinking` **不互相合并**（它们是两条不同的渲染通道，
 *   合并会让前端把正文当成思考内容）。
 *
 * @module server/bus-event-aggregator
 */

/** 可以被合并的增量类型（各自成一条聚合链）。 */
const AGGREGATABLE_TYPES = new Set(['thinking', 'text']);

/** 聚合后事件上的标记（让消费者知道「这是一条聚合过的增量」）。 */
export const AGGREGATED_MARKER = 'aggregated';

export interface AggregateStats {
  /** 聚合前的条数。 */
  before: number;
  /** 聚合后的条数。 */
  after: number;
  /** 合并掉了几条。 */
  merged: number;
}

export interface AggregateResult {
  /** 聚合后的事件（**顺序不变**）。 */
  events: unknown[];
  /** 统计（用于日志）。 */
  stats: AggregateStats;
}

/** 一条增量事件的文本载荷在哪。 */
function deltaTextOf(event: unknown): string | null {
  const payload = (event as { payload?: { text?: unknown } }).payload;
  if (!payload || typeof payload.text !== 'string') return null;
  return payload.text;
}

/** 事件类型。 */
function typeOf(event: unknown): string {
  const t = (event as { type?: unknown }).type;
  return typeof t === 'string' ? t : '';
}

/**
 * 把一段连续增量合并成聚合事件。
 *
 * ⚠️ **纯函数**（无任何模块级状态）⇒ 可直接喂夹具断言。
 *
 * @param events 一段事件（**顺序敏感**）
 */
export function aggregateBusEvents(events: unknown[]): AggregateResult {
  const out: unknown[] = [];

  // ⭐ 当前聚合链的状态（**局部变量**，不是全局 ⇒ 天然线程/主题安全）。
  let pendingType: string | null = null;
  let pendingText = '';
  let pendingCount = 0;
  let pendingTimestamp: unknown = undefined;

  const flushPending = (): void => {
    if (pendingType === null || pendingCount === 0) return;
    out.push({
      type: pendingType,
      timestamp: pendingTimestamp,
      payload: {
        text: pendingText,
        [AGGREGATED_MARKER]: pendingCount,
      },
    });
    pendingType = null;
    pendingText = '';
    pendingCount = 0;
    pendingTimestamp = undefined;
  };

  for (const event of events) {
    const type = typeOf(event);
    const text = AGGREGATABLE_TYPES.has(type) ? deltaTextOf(event) : null;

    if (text === null) {
      // ⭐ 非增量事件 ⇒ 打断当前聚合链（先落聚合块，再落这条）。
      flushPending();
      out.push(event);
      continue;
    }

    if (pendingType !== null && pendingType !== type) {
      // ⭐ `thinking` 与 `text` **不互相合并**（两条渲染通道）。
      flushPending();
    }
    if (pendingType === null) {
      pendingType = type;
      // 时间戳取**第一条**（保持与原始序列一致）。
      pendingText = text;
      pendingCount = 1;
      pendingTimestamp = (event as { timestamp?: unknown }).timestamp;
    } else {
      pendingText += text;
      pendingCount += 1;
    }
  }
  flushPending();

  return {
    events: out,
    stats: {
      before: events.length,
      after: out.length,
      merged: events.length - out.length,
    },
  };
}
