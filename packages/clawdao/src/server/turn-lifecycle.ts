/**
 * `src/server/turn-lifecycle.ts` —— **回合终态必发**（v1.0.34 / plan 081 / W2）。
 *
 * ## ⭐⭐⭐ 为什么需要它（真机取证 2026-11-03）
 *
 * 侧写过去把「回合结束」押在 **SDK 自己发 `agent_end`** 上：
 *
 * ```
 * mapEvent:  t === 'turn_end' || t === 'agent_end' ⇒ status_change{idle | working}
 * ```
 *
 * 而真机 `bus_events` 快照（§0.4）里：
 *
 * | payload.status | 条数 | 来源 |
 * |---|---|---|
 * | `working` | 98 | `turn_end`（每个工具轮一次） |
 * | `idle` | **2** | `agent_end` |
 *
 * ⇒ 前端**唯一**的「回合结束」信号（`ceo-chat-service.ts` 把 `status_change{idle}`
 *   翻成 `{type:'complete'}`）在 100 次里只出现 **2** 次
 * ⇒ **「回合终态」现在不是契约，是运气**（abort / 结算 / 异常退出都走不到 `agent_end`）。
 *
 * ⇒ 修法不是「等 SDK 多发一点」，而是把终态变成**我们自己的生命周期契约**：
 *   每个回合结束（正常 / abort / 结算 / 异常 / 超时）**必定**发一次终态。
 *
 * ## 纯逻辑（无 IO、无副作用）
 *
 * 本模块只**记账**；真正的 publish 由调用方（`pi-runtime.ts`）做。
 * ⇒ 守卫可以直接断言账本，不需要起真会话。
 *
 * ## 配对语义（`message_start` ⇒ `message_end`）
 *
 * ⚠️ vendor 的 `AgentMessage` **没有 id 字段**
 *   （`pi-agent-core/types.d.ts`：`{ type:"message_start"; message: AgentMessage }`）
 *   ⇒ 配对**不能**按 id 做 ⇒ 只能按 **FIFO**（SDK 严格顺序发 start/end）。
 * ⇒ `pendingMessages` 是个 `Set`（插入序 = 先进先出），
 *   `onMessageEnd` 删**最早**的那一个。
 *
 * @module server/turn-lifecycle
 */

/** 回合结束的原因。 */
export type TurnOutcome =
  /** 正常跑完。 */
  | 'completed'
  /** 用户点「停止」/ 回合被中止。 */
  | 'aborted'
  /** 客户端断连等**外部结算**（请求被提前结算）。 */
  | 'settled'
  /** 抛异常 / 回合失败。 */
  | 'error'
  /** 超时。 */
  | 'timeout';

/** 一个回合的记账。 */
export interface TurnRecord {
  /** 会话 key（= bus topic）。 */
  sessionKey: string;
  /** 每会话自增的回合序号（跨会话也全局唯一，便于日志对账）。 */
  turnSeq: number;
  /** 回合开始的墙钟时间（ms）。 */
  startedAt: number;
  /** 还没配对的 `message_start`（值为回合内自增序号，先进先出）。 */
  pendingMessages: Set<string>;
  /** 本回合是否已经发过终态（**幂等闸门**）。 */
  ended: boolean;
  /** 结束原因（结束后才有）。 */
  outcome?: TurnOutcome;
  /** 结束时刻（ms，结束后才有）。 */
  endedAt?: number;
  /** 本回合内 `message_start` 的自增计数（用来造配对用的序号）。 */
  messageSeq: number;
}

/** 回合结束时产出的账本摘要。 */
export interface TurnEndInfo {
  outcome: TurnOutcome;
  turnSeq: number;
  durationMs: number;
  /** 还没配对的 `message_start` 数量。 */
  unpaired: number;
  sessionKey: string;
}

/**
 * 每个会话的**在途回合**（先进先出）。
 *
 * ⚠️ 为什么是数组而不是单个 record：
 *   同一会话可以**并发**收到多个 prompt（第二个请求排队等 SDK）。
 *   若只存「最近一个」，先发起的回合收尾时会把后一个回合的账本关掉。
 * ⇒ 存队列，收尾时**按 record 引用**精确摘除（plan 081 §5 P-3）。
 */
const turns = new Map<string, TurnRecord[]>();

/** 全局回合序号（跨会话唯一，便于日志对账）。 */
let globalTurnSeq = 0;

/** 开启一个回合。 */
export function beginTurn(sessionKey: string): TurnRecord {
  globalTurnSeq += 1;
  const record: TurnRecord = {
    sessionKey,
    turnSeq: globalTurnSeq,
    startedAt: Date.now(),
    pendingMessages: new Set<string>(),
    ended: false,
    messageSeq: 0,
  };
  const list = turns.get(sessionKey);
  if (list) list.push(record);
  else turns.set(sessionKey, [record]);
  return record;
}

/**
 * 当前会话**最早的在途回合**。
 *
 * ⇒ 事件归属用「最早未结束的那个」：SDK 的模型轮次是**严格顺序**的
 *   （排队 follow-up 也要等前一轮跑完）⇒ 先进先出就是正确归属。
 */
export function activeTurn(sessionKey: string): TurnRecord | undefined {
  const list = turns.get(sessionKey);
  if (!list) return undefined;
  return list.find((r) => !r.ended);
}

/** 记一次 `message_start`（还没配对）。 */
export function onMessageStart(sessionKey: string, id?: string): void {
  const record = activeTurn(sessionKey);
  if (!record) return;
  record.messageSeq += 1;
  record.pendingMessages.add(id ?? `m${record.messageSeq}`);
}

/**
 * 记一次 `message_end`（配对掉最早的那个 start）。
 *
 * @param id 传了且确实在册 ⇒ 精确配对；否则按 FIFO 配对
 *           （vendor 的 `AgentMessage` 没有 id ⇒ 通常走 FIFO）。
 */
export function onMessageEnd(sessionKey: string, id?: string): void {
  const record = activeTurn(sessionKey);
  if (!record) return;
  if (id && record.pendingMessages.has(id)) {
    record.pendingMessages.delete(id);
    return;
  }
  const oldest = record.pendingMessages.values().next();
  if (!oldest.done) record.pendingMessages.delete(oldest.value);
}

/**
 * 结束一个回合（**幂等**）。
 *
 * @returns 账本摘要；**已经结束过 ⇒ 返回 `null`**（不重复发终态）。
 */
export function endTurn(record: TurnRecord, outcome: TurnOutcome): TurnEndInfo | null {
  if (record.ended) return null;
  record.ended = true;
  record.outcome = outcome;
  record.endedAt = Date.now();

  const list = turns.get(record.sessionKey);
  if (list) {
    const idx = list.indexOf(record);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) turns.delete(record.sessionKey);
  }

  return {
    outcome,
    turnSeq: record.turnSeq,
    durationMs: record.endedAt - record.startedAt,
    unpaired: record.pendingMessages.size,
    sessionKey: record.sessionKey,
  };
}

/**
 * 回合终态要发的**两条**事件（顺序固定）。
 *
 * ⭐ 为什么是「复用 `status_change{idle}` + 新增 `session.turn_end`」两条：
 *   ① `status_change{idle}` —— **既有**事件类型 ⇒ 前端
 *      `ceo-chat-service.ts` 已有分支 ⇒ **零改动**就能收敛；
 *   ② `session.turn_end` —— 给「为什么结束」一个**可读原因**
 *      （前端 / CLI / plan 083 的崩溃采集都要用）。
 *
 * ⚠️ 两条**必须一起发或都不发**（不允许「发了 idle 没发 turn_end」）
 *   ⇒ 由调用方在**同一次 publish 调用**里串行发出。
 */
export function buildTurnEndEvents(info: TurnEndInfo): Array<{ type: string; timestamp: string; payload: unknown }> {
  const timestamp = new Date().toISOString();
  return [
    { type: 'status_change', timestamp, payload: { status: 'idle' } },
    {
      type: 'session.turn_end',
      timestamp,
      payload: {
        outcome: info.outcome,
        turnSeq: info.turnSeq,
        durationMs: info.durationMs,
        unpaired: info.unpaired,
        sessionKey: info.sessionKey,
      },
    },
  ];
}

/** 测试 seam：清空全部记账。 */
export function __resetTurnLifecycle(): void {
  turns.clear();
  globalTurnSeq = 0;
}
