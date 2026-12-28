/**
 * services/agent-events.ts — Plan 045 (v1.0.29) per-topic EventSource singleton.
 *
 * v1.0.28 created EventSource per React component: a CEO chat panel
 * mounted an EventSource in its useEffect, dispatched events, and
 * closed it on unmount. The moment the user switched to a different
 * left-nav route the SSE channel died and the in-flight prompt's
 * stream silently went into the void — the user had to reload the
 * page to recover.
 *
 * This module moves the EventSource out of the component lifecycle
 * and into a process-wide registry keyed by topic. Components
 * subscribe/unsubscribe freely; the EventSource lives as long as
 * at least one subscriber cares about the topic.
 *
 * ## Why a singleton
 *
 * A "second EventSource for the same topic" would receive a
 * duplicate copy of every event — Tauri webviews don't dedupe
 * by topic. Multiple CEO chat panels (or one CEO + one Overlay)
 * sharing the same channel is a feature, not a bug; a per-mount
 * EventSource turns that into a 2×, 3×, ... amplification.
 *
 * ## Why we close on last-unsub
 *
 * ⚠️⭐ v1.0.36 / plan 137 —— **旧注释在这里说过一句假话**：
 *   「The server-side bus slot is bounded (`busSubscribe` is a Set)」。
 *   **不成立**：`busSubscribe` 是 `Map<topic, Set<Subscriber>>`
 *   （`packages/clawdao/src/server/ws-bus.ts:80-92`）⇒ Set 只保证
 *   「**同一 topic** 的多个订阅者占一个 map 槽」，**不保证 topic 数有界**
 *   ⇒ 服务端侧的订阅数**没有任何上限**。
 *   ⇒ 「谁负责封顶」的答案在**前端**（本文件）⇒ 见下面的
 *   `MAX_OPEN_SSE_CONNECTIONS`。
 *
 * A long-lived topic with no UI consumer is a leak: the sidecar
 * holds the subscriber, fans out events to it, and the events
 * are GC'd by the sidecar's enqueue. Closing on the last
 * unsubscribe returns the slot to the pool so the bus size
 * doesn't grow with the number of topics ever visited.
 *
 * ## Resume cursor (`since=`)
 *
 * Each topic tracks `lastSeq` — the highest sequence number
 * we've seen. On reconnect (network blip, app restart of the
 * SSE channel) we open the EventSource with `?since=<lastSeq>`
 * and the server replays everything newer. The server's
 * `?since=` support is the v1.0.29 (plan 045) addition; without
 * it the singleton would only forward events from "now" and
 * miss anything published while the SSE was disconnected.
 *
 * v1.0.30 runtime-stability fix — the entry (and thus `lastSeq`) is
 * KEPT after the last unsubscribe, so closing + reopening a topic
 * resumes from the real cursor instead of resetting to 0. Dormant
 * entries are bounded by `MAX_DORMANT_TOPICS` (real LRU eviction).
 *
 * ## Status callbacks
 *
 * `subscribeAgentEvents` accepts an optional `onStatus` to
 * report connection state to the UI. The status is `connecting`
 * on first open, `connected` on the server's `connected`
 * handshake, `reconnecting` after a network error, and
 * `closed` once the last subscriber unsubscribes.
 *
 * ⚠️ plan 108 追记：注释里原先写的「a tab badge in
 * `SessionSidePanel.tsx` needs this」**早已过期** —— 那个面板
 * 从来没接过这个回调（它只读 `agentEvents` slice），
 * 且已于 2026-11-10 整条删除。当前 `onStatus` **没有任何
 * 生产调用方**，只有 `services/__tests__/agent-events.test.ts`
 * 在用 ⇒ 保留 API 但别再拿它当「有 UI 在消费」的证据。
 */

import { getGatewayToken, getGatewayUrl } from './http/gatewayService';
import {
  anchorFloorFor,
  applyHandshakeTail,
  createSubscriberRecord,
  shouldDeliverTo,
  type SubscriberRecord,
} from './agent-events-anchor';
import { recallCursor, rememberCursor, resetCursorCache } from './agent-events-cursor';
// v1.0.29 (plan 045) Day 4 P1 — mirror every dispatched event into
// the global `agentEvents` slice so SessionStatusBadge can render
// the `thinking` 5th state (purple breathing dot) without each
// badge hooking the singleton directly. The slice is the canonical
// "last seen event per topic" store; the singleton is the
// dispatcher.
import { store } from '../store';
import { agentEventsSlice, type DisplayableEventType } from '../store/slices/agentEvents.slice';
// ⭐ v1.0.34 / plan 091 —— SSE → Redux 镜像的**写合并器**。
//   改这个之前是「每个 SSE 帧 dispatch 一次」⇒ 写速率 == token 速率
//   ⇒ React 追不上 ⇒ nestedUpdateCount 只增不减 ⇒ #185（生产崩溃 E3-19yvc1v）。
//   详见 `agent-events-mirror.ts` 的根因链。
import { createMirrorWriter } from './agent-events-mirror';
// ⭐ v1.0.34 / plan 083 W1 · E8 —— 「事件流断流」的判据与采集。
//   判据是纯状态机（在 `telemetry/sseHealth.ts`），这里只负责**喂事件**。
import {
  createSseHealthState,
  isNewSseOutage,
  markSseOutageReported,
  recordSseError,
  recordSseOpen,
  SSE_CLOSED_BROKEN_MS,
  type SseHealthState,
} from './telemetry/sseHealth';
import { reportCrashSignal } from './telemetry/crashSignalReporter';
// ⭐ v1.0.35 / plan 131 —— 崩溃上下文：bus 事件**类型**计数。
import { recordCrashBusEvent } from './telemetry/crashContext';

/** A bus event, augmented with the topic and (when known) the
 *  sequence number from the sidecar's bus. The `seq` field is
 *  always present for events from a v1.0.29+ sidecar; absent
 *  for legacy sidecars that don't emit it. Consumers should
 *  treat the field as optional. */
export interface AgentStreamEvent {
  topic: string;
  seq?: number;
  type: string;
  [key: string]: unknown;
}

export type AgentStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

type Subscriber = (event: AgentStreamEvent) => void;
type StatusListener = (status: AgentStreamStatus) => void;

interface TopicEntry {
  /** ⭐ v1.0.36 / plan 137 —— 本条目对应的 topic（队列出队时要用）。 */
  topic: string;
  es: EventSource | null;
  subscribers: Set<SubscriberRecord>;
  statusListeners: Set<StatusListener>;
  /** Highest `seq` we've observed on this topic. -1 = never
   *  received anything yet (so a future reconnect asks for
   *  everything). */
  lastSeq: number;
  /** ⭐ v1.0.39 —— 握手水位线（`connected` 的 `tailSeq`，-1 = 未知）/ 当前连接是否已握手。 */
  tailSeq: number;
  handshaken: boolean;
  /** Last "connected" status we reported, so we don't spam
   *  the UI with redundant status updates. */
  status: AgentStreamStatus;
  /** `true` while we have at least one subscriber. When it
   *  drops to false we close the EventSource but KEEP the entry
   *  (and its `lastSeq` cursor) so a re-subscribe resumes rather
   *  than replaying from scratch. */
  inUse: boolean;
  /** ⭐ v1.0.34 / plan 083 · E8 —— 本 topic 的 SSE 健康状态（断流判据）。 */
  sseHealth: SseHealthState;
  /** ⭐ E8 —— 「关闭 30s 后再判一次」的看门狗定时器。 */
  sseWatchdog: ReturnType<typeof setTimeout> | null;
  /** Last time this entry was subscribed to (Date.now()). Drives
   *  real-LRU eviction of dormant entries — see
   *  `evictDormantTopics`. */
  lastTouchedAt: number;
  /** ⭐ v1.0.36 / plan 137 —— 本条目**是否占着一个连接名额**
   *  （已开 + 在途都算）。名额是**全局**的（见 `MAX_OPEN_SSE_CONNECTIONS`）
   *  ⇒ 这一个字段是「条目 ↔ 全局名额」的绑定关系。 */
  slotHeld: boolean;
  /** ⭐ v1.0.36 / plan 137 —— 本条目**是否在等一个名额**
   *  （预算满 ⇒ 排队，而不是抢占别人）。 */
  pendingOpen: boolean;
  /** ⭐ v1.0.36 / plan 139 —— **上一次「自接管重连」的时刻**。
   *  用来给自接管加最小间隔护栏（见 `SSE_REOPEN_MIN_INTERVAL_MS`），
   *  否则服务端不可达时会变成「关掉→重开→再 error」的**热循环**。 */
  lastReopenAt: number;
  /** ⭐⭐ v1.0.36 / plan 139 —— **正在开连接**的标记。
   *
   *  `openEventSource` 里有一个 `await`（取 token）⇒ 两个调用可能**同时**
   *  通过「`entry.es` 为空」的检查 ⇒ 同一条 topic 开出**两条** EventSource
   *  （后者覆盖 `entry.es` ⇒ 前者变成一条**看不见的活连接**）
   *  ⇒ 名额只记 1 个，实际占 2 条 TCP 连接
   *  ⇒ **突破 plan 137 的连接预算**（预算数的是「名额」，不是「套接字」）。 */
  opening: boolean;
}

/**
 * ⭐⭐ v1.0.36 / plan 137 —— **每 origin 的 SSE 连接预算**。
 *
 * ## 为什么必须有
 *
 * 浏览器对**同一 origin** 的并发连接数有上限（HTTP/1.1 典型 **6**，
 * WKWebView / WebView2 同款）⇒ **SSE 长连接与普通 API 请求共用**这批连接
 * ⇒ 一旦 SSE 占满 ⇒ API 请求排队 ⇒ **界面表现为「卡死」且没有任何报错**。
 *
 * ⭐ **实测**（2026-11-20，桌面端已装版 5291）：WebKit 网络进程
 * **6 / 6 全部是 SSE** ⇒ 连接池被 SSE 吃干。
 *
 * ## 为什么是 3
 *
 * 6 条里有**一半**必须留给普通 API 请求（会话列表、聊天、文件元数据……）
 * ⇒ 预算取 3 ⇒ 即便有人再加「每个员工一行都订阅实时输出」的功能，
 * 也**撞不到**连接池上限。
 *
 * ## 撞满时怎么办：**排队，不抢占**
 *
 * 新 topic 在预算满时**排队**（FIFO），**不**关掉别人正在用的连接。
 * ⭐ 之所以敢排队：SSE 协议带 `?since=` 游标 ⇒ **迟到的连接不会丢事件**
 * （连上时从游标重放）⇒ 排队只**延迟**、不丢数据；
 * 而抢占会把「正在跑的回合」打断成**静默 stall**（用户看不出发生了什么）。
 *
 * ## 这是**唯一**的实现位置
 *
 * 「同时打开几条 SSE」是**一个**机制（coding-standards §10 单一机制）
 * ⇒ 只允许**一个**实现位置 ⇒ 就是本文件。
 */
export const MAX_OPEN_SSE_CONNECTIONS = 3;

/**
 * ⭐ v1.0.36 / plan 139 —— **自接管重连的最小间隔**（毫秒）。
 *
 * 浏览器自己重连时用的是**打开时刻的旧 URL**（`since=` 冻结）⇒ 每次重连
 * 都是一次全量重放（实测最重 topic 一次 5.59 MB）⇒ plan 137 的「游标不丢」
 * 在这条路径上仍有洞 ⇒ 由 App **自己接管重连**（用当前游标重建 URL）。
 *
 * ⚠️ 但自接管必须限频：否则服务端不可达时「关掉→重开→再 error」会变成
 * **热循环**。间隔内的错误交还浏览器自带的退避重试。
 *
 * 3 s 的依据：浏览器 `EventSource` 的默认重连间隔也是 ~3 s ⇒ 自接管不会
 * 比浏览器更激进。
 */
export const SSE_REOPEN_MIN_INTERVAL_MS = 3_000;

/**
 * ⭐ v1.0.36 / plan 137 —— 已占用的连接名额数（**已开 + 在途**）。
 *
 * ⚠️ 必须**同步**占用：`openEventSource` 里 `await getGatewayToken()` 之前
 * 先占位 ⇒ 否则两个并发 open 都能通过「预算还有空」的检查 ⇒ 超卖。
 */
let openSlotsUsed = 0;

/**
 * ⭐ v1.0.36 / plan 137 —— 等名额的 topic 队列（FIFO，存 topic 字符串）。
 * 元素是 topic 而不是 entry ⇒ entry 被淘汰后队列项自动失效（`pumpOpenQueue` 会跳过）。
 */
const openQueue: string[] = [];

/**
 * ⭐ v1.0.36 / plan 137 —— **游标缓存**（topic → `lastSeq`）。
 * 实现已抽到 `agent-events-cursor.ts`（单一机制；也为了守住本文件的 800 行门槛）。
 */

/**
 * ⭐ v1.0.36 / plan 137 —— **占用一个连接名额**。
 *
 * ⚠️ **必须同步**：名额是全局的，而 `openEventSource` 里有个
 * `await getGatewayToken()` ⇒ 若在 await 之后再检查，两个并发 open
 * 都会通过「还有空位」的检查 ⇒ 超卖 ⇒ 池又被占满。
 *
 * @returns `false` = 预算已满（调用方应当**排队**，不要抢占）。
 */
function reserveSlot(entry: TopicEntry): boolean {
  if (entry.slotHeld) return true;
  if (openSlotsUsed >= MAX_OPEN_SSE_CONNECTIONS) return false;
  openSlotsUsed += 1;
  entry.slotHeld = true;
  return true;
}

/** 归还一个连接名额（幂等）。 */
function releaseSlot(entry: TopicEntry): void {
  if (!entry.slotHeld) return;
  entry.slotHeld = false;
  if (openSlotsUsed > 0) openSlotsUsed -= 1;
}

/** 把 topic 放进「等名额」队列（FIFO，去重）。 */
function enqueueOpen(topic: string, entry: TopicEntry): void {
  if (entry.pendingOpen) return;
  entry.pendingOpen = true;
  openQueue.push(topic);
}

/** 从「等名额」队列里摘掉某 topic（没人要了 ⇒ 不该占队列位置）。 */
function dequeueOpen(entry: TopicEntry): void {
  if (!entry.pendingOpen) return;
  entry.pendingOpen = false;
  const idx = openQueue.indexOf(entry.topic);
  if (idx >= 0) openQueue.splice(idx, 1);
}

/**
 * ⭐ v1.0.36 / plan 137 —— **名额空出来了 ⇒ 晋升队首**。
 *
 * ⚠️ 跳过的三种条目：① 已被淘汰（`topics` 里没有了）② 已经有连接了
 *   ③ **已经没有订阅者了**（⇒ 没人要这条连接了 ⇒ 直接丢）。
 */
function pumpOpenQueue(): void {
  while (openSlotsUsed < MAX_OPEN_SSE_CONNECTIONS && openQueue.length > 0) {
    const topic = openQueue.shift()!;
    const entry = topics.get(topic);
    if (!entry) continue;
    entry.pendingOpen = false;
    if (entry.es || entry.slotHeld) continue;
    if (entry.subscribers.size === 0) continue;
    void openEventSource(topic, entry);
  }
}

const topics = new Map<string, TopicEntry>();

/**
 * ⭐ v1.0.34 / plan 091 —— SSE → Redux 的**写合并器**（模块级单例）。
 *
 *   它把「每个 token 一帧」的 SSE 流压成「≤ 10 次/秒/topic」的 store 写，
 *   这是 2026-11-05 生产崩溃（E3-19yvc1v / React #185）的根因修复。
 *   详见 `agent-events-mirror.ts` 顶部的根因链。
 */
const mirrorWriter = createMirrorWriter({
  dispatch: (record) => {
    store.dispatch(agentEventsSlice.actions.record(record));
  },
});

/** Lazily build (or re-use) the topic entry. We don't open
 *  the EventSource here — that waits for the first subscriber
 *  so a query for a never-used topic doesn't burn a server
 *  bus slot. */
function getOrCreateEntry(topic: string): TopicEntry {
  let entry = topics.get(topic);
  if (entry) return entry;
  entry = {
    topic,
    es: null,
    subscribers: new Set(),
    statusListeners: new Set(),
    // ⭐ v1.0.36 / plan 137 —— 从**游标缓存**播种（不是 -1）
    //   ⇒ 条目被 LRU 淘汰过再重建，也**不会**退回 `since=0` 全量重放。
    lastSeq: recallCursor(topic),
    tailSeq: -1, // v1.0.39 握手水位线（连上后由 `connected` 帧填）
    handshaken: false,
    status: 'closed',
    inUse: false,
    sseHealth: createSseHealthState(),
    sseWatchdog: null,
    lastTouchedAt: Date.now(),
    slotHeld: false,
    pendingOpen: false,
    lastReopenAt: 0,
    opening: false,
  };
  topics.set(topic, entry);
  return entry;
}

function setStatus(entry: TopicEntry, status: AgentStreamStatus): void {
  if (entry.status === status) return;
  entry.status = status;
  for (const fn of entry.statusListeners) {
    try { fn(status); } catch (err) {
      console.error('[agent-events] status listener threw:', err);
    }
  }
}

async function openEventSource(topic: string, entry: TopicEntry): Promise<void> {
  // ⭐⭐ v1.0.36 / plan 139 —— **同一时刻只允许一条「开连接」在飞**。
  //
  //   为什么：`openEventSource` 里有一个 `await`（取 gateway token）⇒ 在
  //   这个窗口里 `entry.es` **仍然是 null** ⇒ 两个调用能**同时**通过
  //   「`entry.es` 为空 ⇒ 需要开」的检查 ⇒ 同一条 topic 开出**两条**
  //   EventSource ⇒ 后者覆盖 `entry.es` ⇒ 前者变成一条**看不见的活连接**
  //   （既不会被 `closeEventSource` 关掉，也不再计入任何统计）。
  //
  //   ⭐ 后果：**名额只记 1 个，实际占 2 条 TCP 连接** ⇒ 突破 plan 137 的
  //   连接预算 ⇒ 这正是「6 条 topic 就占满 webview 连接池」的一个真实来源
  //   （预算数的是名额，池里躺的是套接字）。
  //
  //   ⇒ 用一个**同步**标志位把「开连接」这件事本身做成互斥。
  if (entry.es || entry.opening) return;
  entry.opening = true;
  try {
    // ⭐⭐ v1.0.36 / plan 137 —— **预算闸**。
    //   名额满 ⇒ **排队**（不抢占别人正在用的连接）⇒ 迟到的连接靠
    //   `?since=` 游标补齐 ⇒ 只延迟、不丢事件。
    if (!reserveSlot(entry)) {
      enqueueOpen(topic, entry);
      return;
    }
    try {
      const gatewayUrl = getGatewayUrl();
      // v1.0.25-pi Stage 2 — token rides on the query string because
      // EventSource can't send Authorization headers. Fetched lazily
      // because a fresh token may have been generated by the sidecar
      // since the last call (e.g. after a `gateway_restart`).
      const token = await getGatewayToken();
      // ⚠️ await 期间可能已经被关掉了（最后一个订阅者离开 ⇒ 名额已归还）
      //   ⇒ 这时**不能再开连接**，否则会多占一个名额。
      if (!entry.slotHeld) return;
      const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : '';
      // lastSeq = -1 means "ask for everything" — encoded as since=0
      // because the server's `?since=` parser rejects negative integers.
      const sinceQuery = `&since=${entry.lastSeq < 0 ? 0 : entry.lastSeq}`;
      const url = `${gatewayUrl}/api/sse/${encodeURIComponent(topic)}?${tokenQuery.slice(1)}${sinceQuery}`;
      setStatus(entry, 'connecting');
      const es = new EventSource(url);
      entry.es = es;
      // ⭐ v1.0.39 —— 新连接还没握手 ⇒ 水位线要等它的 `connected` 帧。
      entry.handshaken = false;

      es.onopen = () => {
        // The server's `connected` handshake is what really means
        // "ready", but onopen is also useful for clearing the
        // reconnecting state when the previous attempt failed
        // before the handshake.
        // ⭐ v1.0.34 / plan 083 · E8 —— 连上了 ⇒ 复位断流判据
        //   （`lastBroken` 一并复位 ⇒ 恢复后再断流还会再报一次）。
        entry.sseHealth = recordSseOpen(entry.sseHealth);
        setStatus(entry, 'connected');
      };

      es.onmessage = (msgEvent) => {
        let data: AgentStreamEvent;
        try {
          data = JSON.parse(msgEvent.data) as AgentStreamEvent;
        } catch (err) {
          console.error('[agent-events] non-JSON frame on', topic, err);
          return;
        }
        if (data.type === 'connected') {
          // Sidecar confirmed the channel; safe to flip to `connected`.
          entry.handshaken = true;
          // ⭐ v1.0.39 —— 握手水位线：本轮订阅者只接 `seq > tailSeq` 的帧。
          applyHandshakeTail(entry, data, 'tailSeq');
          setStatus(entry, 'connected');
          return;
        }
        if (data.type === 'replay-complete') {
          // Replay finished; live events will arrive from now on.
          // Update lastSeq so the next reconnect doesn't replay the
          // same gap twice.
          if (typeof data.since === 'number' && data.since > entry.lastSeq) {
            entry.lastSeq = data.since;
            // ⭐ v1.0.36 / plan 137 —— 游标也要写进**独立缓存**
            //   ⇒ 条目被淘汰后重建仍能续上。
            rememberCursor(topic, entry.lastSeq);
          }
          // 老 sidecar 的 `connected` 没有 `tailSeq` ⇒ 用 `since` 兜底钉水位线。
          applyHandshakeTail(entry, data, 'since');
          return;
        }
        const seq = typeof data.seq === 'number' ? data.seq : null;
        if (seq !== null) {
          if (seq <= entry.lastSeq) {
            // ⭐ v1.0.39 —— **幂等**：同一个 seq 只投一次。
            //   重连边界上「DB 重放 + ring 尾巴」与实时扇出可能重叠 ⇒ 旧实现
            //   会把同一帧再投一遍 ⇒ 占位气泡里正文整段重复。
            return;
          }
          entry.lastSeq = seq;
          // ⭐ v1.0.36 / plan 137 —— 同上：游标独立留痕。
          rememberCursor(topic, entry.lastSeq);
        }
        // Tag every event with its topic so subscribers can dispatch
        // by topic without remembering which subscribe() they used.
        const event: AgentStreamEvent = { ...data, topic };
        // v1.0.29 (plan 045) Day 4 P1 — mirror the event into the
        // global `agentEvents` slice. The slice powers the
        // SessionStatusBadge `thinking` 5th state (purple breathing
        // dot when the most recent event for this session was a
        // thinking chunk).
        //
        // ⭐ v1.0.34 / plan 091 —— **不再逐帧 dispatch**。
        //   旧写法是「每帧写一次 store」，而 sidecar 的 SSE 是**每个 token 一帧**
        //   ⇒ 写速率 == token 速率 ⇒ `record` 每次换一个新对象 ⇒ 每个徽章每帧重渲染
        //   ⇒ React 追不上 ⇒ 每次提交后仍有 SyncLane 待办 ⇒ React 的
        //   `nestedUpdateCount` 只增不减 ⇒ 连续 51 次 ⇒ **#185**（生产崩溃 E3-19yvc1v）。
        //   现在交给 `agent-events-mirror` 合并：
        //     · `'other'`（token 增量帧）根本不进 store；
        //     · `'complete'` / `'error'`（终态）**立即写**（徽章要马上看到结果）；
        //     · 其余按 100ms 窗口合并，每 topic 每窗口一条。
        //   ⚠️ 顺序不变：仍然**先镜像、再 fan-out**，终态事件依旧是同步写出的，
        //   所以「订阅者读到的切片不会比自己刚收到的事件更旧」这条不变。
        const displayableType = displayableTypeOf(event.type);
        // ⭐ v1.0.35 / plan 131 —— 崩溃报告的「出错前发生了什么」：
        //   记一条 bus 事件的**类型**（**只记 type**：不带 payload、不带 topic
        //   —— topic 里含 sessionKey，那是身份信息）。
        //   ⭐ 单一机制：这里是 bus 事件进前端的**唯一**分发点 ⇒ 只接一次。
        recordCrashBusEvent(event.type);
        mirrorWriter.record({
          topic,
          type: displayableType,
          seq: event.seq ?? entry.lastSeq,
        });
        for (const rec of entry.subscribers) {
          // ⭐ 水位线：重放的**历史**不投给「只看本轮」的订阅者（见 agent-events-anchor.ts）。
          if (!shouldDeliverTo(rec, seq)) continue;
          try { rec.fn(event); } catch (err) {
            console.error('[agent-events] subscriber threw on', topic, err);
          }
        }
      };

      es.onerror = () => {
        // ⭐⭐ v1.0.36 / plan 139 —— **过期连接的错误直接忽略**。
        //
        //   自接管重连（见下）会「关掉旧连接 → 新建一条」⇒ 旧连接**排队中**的
        //   error 事件仍可能在之后到达 ⇒ 若不忽略，它会走「关闭」分支
        //   ⇒ 把**新连接**的 `entry.es` 置空（新连接变成看不见的活连接）
        //   ⇒ 并**再开一条** ⇒ 同一条 topic 两条 TCP 连接 ⇒ 突破连接预算。
        //
        //   判据：`entry.es !== es` ⇒ 「这个 error 属于一条已经被换掉的连接」
        //   ⇒ 与当前连接无关 ⇒ 不处理。
        if (entry.es !== es) return;
        // EventSource auto-reconnects on network errors, but the
        // readyState tells us whether it's "trying to reconnect" or
        // "closed for good" (we only close the latter manually).
        if (es.readyState === EventSource.CLOSED) {
          setStatus(entry, 'closed');
          entry.es = null;
          // ⭐ v1.0.34 / plan 083 · E8 —— 判据 ①「关闭持续 > 30s」：
          //   先记下关闭时刻，30s 后再看是不是一直没连回来。
          entry.sseHealth = recordSseError(entry.sseHealth, Date.now(), true);
          scheduleSseWatchdog(entry);
          // If we still have subscribers (e.g. a new one arrived
          // between the error and the close), re-open. Otherwise
          // the entry stays dormant until subscribeAgentEvents is
          // called again.
          // ⚠️ 名额**不还**（`entry.slotHeld` 仍为 true）⇒ 重连不占新名额。
          if (entry.subscribers.size > 0) {
            void openEventSource(topic, entry);
          } else {
            // 没人要了 ⇒ 名额还回去，腾给排队的人。
            releaseSlot(entry);
            pumpOpenQueue();
          }
        } else {
          setStatus(entry, 'reconnecting');
          // ⭐ v1.0.34 / plan 083 · E8 —— 判据 ②「10 分钟内重连 ≥ 5 次」。
          entry.sseHealth = recordSseError(entry.sseHealth, Date.now(), false);
          reportSseOutageIfAny(entry);
          // ⭐⭐ v1.0.36 / plan 139 —— **自接管自动重连**（否则每次重连都是全量重放）。
          //
          // ## 问题
          //
          // `readyState !== CLOSED` = 浏览器**即将自己重连**。而浏览器重连时
          // **复用打开时的那个 URL** ⇒ URL 上的 `since=` 是**打开时刻的旧游标**
          // （首次打开时常常就是 `since=0`）⇒ 每次自动重连都从 0 全量重放。
          // ⭐ 实测：最重的一条 topic 一次全量重放 = **5.59 MB / 2463 帧**。
          //
          // ## 处置
          //
          // 自己接管：关掉旧连接，用**当前游标**重建 URL（`openEventSource` 本来
          // 就用 `entry.lastSeq` 拼 `since=`）⇒ 重连只补「断线期间」的增量。
          // 名额语义不变（`entry.slotHeld` 仍为 true ⇒ `reserveSlot` 直接复用）。
          //
          // ⚠️ **必须有最小间隔护栏**：否则服务端不可达时会变成
          // 「关掉→重开→再 error」的**热循环**。间隔内不接管 ⇒ 交还浏览器自带的
          // 退避重试（那条路径不会放大流量，因为它用的是陈旧 URL……但服务端本来
          // 就不可达 ⇒ 重放也发不出来 ⇒ 这段时间没有流量代价）。
          const now = Date.now();
          if (entry.lastSeq >= 0 && now - entry.lastReopenAt >= SSE_REOPEN_MIN_INTERVAL_MS) {
            entry.lastReopenAt = now;
            try { es.close(); } catch { /* best effort */ }
            entry.es = null;
            void openEventSource(topic, entry);
          }
        }
      };
    } catch (err) {
      // ⭐ v1.0.36 / plan 137 —— 开连接失败 ⇒ **还名额**（否则名额被占死，
      //   排队的人永远等不到）⇒ 并把它从队列里摘掉。
      releaseSlot(entry);
      dequeueOpen(entry);
      console.error('[agent-events] open failed for', topic, err);
      setStatus(entry, 'reconnecting');
    }
  } finally {
    // ⭐ v1.0.36 / plan 139 —— 「开连接中」标志**必须在这里**释放，
    //   而且必须与「开连接工作完成」在**同一个微任务**里完成。
    //   ⚠️ 若把它挪到 `openEventSource` 的**调用方**去清（例如多包一层
    //   `await` 包装），标志会晚一个微任务才复位 ⇒ 「退订后**立刻**
    //   重新订阅同一条 topic」会被误判成「正在开连接」而被拦掉
    //   ⇒ 那条 topic 再也开不出连接。（本次真踩到了：多包一层函数时
    //   `agent-events.test.ts` 的「重订阅」用例直接红。）
    entry.opening = false;
  }
}

/**
 * ⭐ v1.0.34 / plan 083 · E8 —— 「关闭 30s 后再判一次」的看门狗。
 *
 * ⚠️ 判据 ① 需要**时间流逝**才能成立 ⇒ 纯判据函数做不到 ⇒ 这里排一个定时器。
 *   若 30s 内重连成功，`onopen` 已把 `closedAt` 清空 ⇒ 这里判定为「没断」。
 */
function scheduleSseWatchdog(entry: TopicEntry): void {
  if (entry.sseWatchdog) clearTimeout(entry.sseWatchdog);
  entry.sseWatchdog = setTimeout(() => {
    entry.sseWatchdog = null;
    reportSseOutageIfAny(entry);
  }, SSE_CLOSED_BROKEN_MS + 1_000);
}

/**
 * ⭐ v1.0.34 / plan 083 · E8 —— 断流判定 + 采集。
 *
 * ⚠️ **边沿触发**（`isNewSseOutage`）⇒ 一次断流只报一次
 *   （否则 30s 看门狗 + 每次重连都会重复落盘 ⇒ 审计文件被淹没）。
 */
function reportSseOutageIfAny(entry: TopicEntry): void {
  const now = Date.now();
  const verdict = isNewSseOutage(entry.sseHealth, now);
  if (!verdict.broken) return;
  entry.sseHealth = markSseOutageReported(entry.sseHealth, now);
  const message = verdict.reason === 'closed-too-long'
    ? `事件流已断开 ${Math.round(verdict.closedForMs / 1000)} 秒仍未恢复`
    : `10 分钟内事件流重连 ${verdict.reconnectsInWindow} 次`;
  void reportCrashSignal('E8', {
    name: 'SseStreamBroken',
    message,
    stack: '',
  });
}

function closeEventSource(entry: TopicEntry): void {
  if (entry.es) {
    try { entry.es.close(); } catch { /* best effort */ }
    entry.es = null;
  }
  // ⭐⭐ v1.0.36 / plan 137 —— **还名额 + 腾位置给排队的人**。
  //   名额是全局预算 ⇒ 少开一条 ⇒ 队首就能连上 ⇒ 不会「预算满 ⇒ 后面全堵死」。
  const hadSlot = entry.slotHeld;
  releaseSlot(entry);
  dequeueOpen(entry);
  if (hadSlot) pumpOpenQueue();
  // ⭐ v1.0.34 / plan 083 · E8 —— 主动关闭时**取消看门狗**
  //   （主动关闭不是「断流」，不该在 30s 后报一条 E8）。
  if (entry.sseWatchdog) {
    clearTimeout(entry.sseWatchdog);
    entry.sseWatchdog = null;
  }
  setStatus(entry, 'closed');
}

/**
 * Cap on dormant (closed, subscriber-less) topic entries kept so a
 * re-subscribe can resume from its `lastSeq`. Beyond this the
 * least-recently-touched dormant entries are evicted — and their
 * `agentEvents` slice entry forgotten — so a pathological "open N
 * topics" script still can't grow the Map without bound.
 *
 * v1.0.30 runtime-stability fix. The pre-fix code deleted the whole
 * entry on last-unsub, which reset `lastSeq` to -1 and forced the next
 * reconnect to `?since=0` — a full replay every time the user switched
 * away and back. That replay was a primary driver of the runaway
 * agent-server RSS. Keeping a bounded LRU preserves the memory bound
 * WITHOUT sacrificing the resume cursor.
 *
 * ⭐⭐ v1.0.36 / plan 137 —— **游标已经不住在条目里了**（住在
 * `cursorCache`，见上）⇒ 这里 `topics.delete(topic)` **不再丢游标**
 * ⇒ 淘汰后重建条目依然从 `since=<lastSeq>` 续上
 * ⇒ **不再**出现「淘汰 ⇒ 重订阅 ⇒ 全量重放（上限 8 MB/次）」的放大链。
 */
const MAX_DORMANT_TOPICS = 64;

function evictDormantTopics(): void {
  const dormant = [...topics.entries()].filter(([, e]) => !e.inUse);
  if (dormant.length <= MAX_DORMANT_TOPICS) return;
  dormant.sort((a, b) => a[1].lastTouchedAt - b[1].lastTouchedAt);
  const excess = dormant.length - MAX_DORMANT_TOPICS;
  for (let i = 0; i < excess; i++) {
    const [topic] = dormant[i]!;
    topics.delete(topic);
    // Keep the slice in lock-step so it doesn't hold entries the
    // singleton has dropped. Best-effort: the store may not be
    // initialised in unit tests.
    // ⭐ plan 091 —— 合并器里可能还压着这个 topic 的缓冲 ⇒ 先丢掉，
    //   否则定时器到点会把一条「已被忘掉」的条目又写回 store。
    mirrorWriter.drop(topic);
    try {
      store.dispatch(agentEventsSlice.actions.forget({ topic }));
    } catch {
      /* store not ready — nothing to reconcile */
    }
  }
}

/**
 * Subscribe to every event published on `topic`. The returned
 * unsubscribe function removes the callback. Multiple components
 * can subscribe to the same topic and each receives every event.
 *
 * The function is synchronous (the EventSource opens in the
 * background) so a `useEffect` can call it on mount without
 * needing a `useEffect` to fire on resolve.
 */
export function subscribeAgentEvents(
  topic: string,
  fn: Subscriber,
  options?: { onStatus?: StatusListener; anchorToNow?: boolean },
): () => void {
  const entry = getOrCreateEntry(topic);
  const record = createSubscriberRecord(
    fn,
    options?.anchorToNow === true,
    // ⭐ v1.0.39 —— 「只看本轮」的水位线：只有当前连接已握手才敢当场钉死。
    anchorFloorFor({
      connected: entry.es !== null && entry.handshaken,
      lastSeq: entry.lastSeq,
      tailSeq: entry.tailSeq,
    }),
  );
  entry.subscribers.add(record);
  if (options?.onStatus) entry.statusListeners.add(options.onStatus);
  entry.inUse = true;
  entry.lastTouchedAt = Date.now();
  // Open the EventSource if it isn't already. Awaiting here
  // would block the caller; the connection is fire-and-forget
  // and `onStatus` will tell the UI when it's ready.
  const needsOpen = !entry.es;
  if (needsOpen) {
    // Fire 'connecting' synchronously so a freshly-mounted
    // component can show "loading" before the EventSource
    // constructor's onopen fires. `setStatus` dedupes, so if
    // openEventSource later sets the same status, the listener
    // isn't called twice.
    setStatus(entry, 'connecting');
    void openEventSource(topic, entry);
  } else {
    // EventSource was already open — pass the current status
    // through so the new listener doesn't sit in stale state
    // (e.g. a second panel subscribing while the first is
    // already connected should immediately see 'connected',
    // not wait for the next reconnect).
    options?.onStatus?.(entry.status);
  }
  return () => {
    entry.subscribers.delete(record);
    if (options?.onStatus) entry.statusListeners.delete(options.onStatus);
    if (entry.subscribers.size === 0) {
      // No more consumers — release the server-side bus slot by
      // closing the EventSource, but KEEP the entry so its `lastSeq`
      // cursor survives a re-subscribe. Deleting the entry here (the
      // pre-fix behavior) reset the cursor to -1 and made every
      // reconnect replay the entire topic from `?since=0` — the
      // replay storm behind the runaway sidecar RSS. Unbounded growth
      // is prevented by `evictDormantTopics()` instead.
      entry.inUse = false;
      entry.lastTouchedAt = Date.now();
      // ⭐ v1.0.36 / plan 137 —— `closeEventSource` 会**还名额**并
      //   **腾位置给排队的人** ⇒ 「最后一个订阅者离开」= 「一条连接空出来」。
      closeEventSource(entry);
      evictDormantTopics();
    }
  };
}

/** Test-only: drop every topic's state and close all EventSources.
 *  Production code never needs this; it's used by the singleton
 *  unit tests to start each case from a clean slate. */
export function _resetAgentEventsForTests(): void {
  // ⚠️ 先清队列 ⇒ 否则 `closeEventSource` 里的 `pumpOpenQueue()` 会
  //   在重置过程中**真的开连接**（测试里的假连接会被凭空造出来）。
  openQueue.length = 0;
  for (const entry of topics.values()) {
    closeEventSource(entry);
  }
  topics.clear();
  // ⭐ v1.0.36 / plan 137 —— 游标缓存与名额计数也要复位
  //   （否则下一条用例会继承上一条的 `since=` 游标 / 名额占用）。
  resetCursorCache();
  openSlotsUsed = 0;
  // ⭐ plan 091 —— 合并器的缓冲/定时器也要清（否则下一条用例会收到上一条残留）。
  mirrorWriter.dispose();
}

/** Test-only: peek at the current entry for `topic` without
 *  opening an EventSource. Lets tests assert `lastSeq` after
 *  publishing a frame. */
export function _peekAgentEventsForTests(topic: string): { lastSeq: number; status: AgentStreamStatus; subscriberCount: number } | null {
  const entry = topics.get(topic);
  if (!entry) return null;
  return { lastSeq: entry.lastSeq, status: entry.status, subscriberCount: entry.subscribers.size };
}

/**
 * Classify an event's `type` into the badge's displayable
 * categories. Anything we don't recognise collapses to 'other'.
 *
 * Centralising the mapping here means the agent-events dispatch
 * and the SessionStatusBadge rendering agree on the same
 * vocabulary — adding a new displayable type is a single line
 * here, not a string-compare scattered across the codebase.
 *
 * ⭐ v1.0.34 / plan 091 —— `'other'` 现在**不会进 store**了。
 *   旧注释写的是「still recorded in the slice, but the badge doesn't read it」
 *   —— 而「记录了但没人读」正是写放大的来源：token 增量帧（`'other'`）
 *   占了 SSE 的绝大多数 ⇒ 每帧一次 store 写 ⇒ #185。
 *   现在由 `agent-events-mirror` 在**合并层**丢弃 `'other'`
 *   （reducer 仍然支持 `'other'`，语义没变，只是不再被无意义地灌进去）。
 */
function displayableTypeOf(type: string | undefined): DisplayableEventType | 'other' {
  if (!type) return 'other';
  if (type === 'thinking' || type === 'complete' || type === 'error' || type === 'tool_call') {
    return type;
  }
  return 'other';
}
