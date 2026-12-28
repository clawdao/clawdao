/**
 * services/agent-events-anchor.ts —— v1.0.39
 *
 * 「**一轮新指令只渲染本轮新增的事件**」这条不变量的判定逻辑（纯函数）。
 *
 * ## 为什么需要它
 *
 * 用户报：「员工页面，当我直接发送指令的时候，它怎么重复输出上面的信息」。
 *
 * 根因链：页面冷启动 ⇒ `agent-events` 里该 topic 的游标是 `-1`（无从得知）
 * ⇒ SSE 请求 `?since=0` ⇒ 服务端**全量重放**该 topic 的历史（里面就有
 * **上一轮**的流式 `text` delta）⇒ 那些 delta 走同一条 fan-out 被**新回合**
 * 的占位气泡订阅者收到 ⇒ `SessionPanel` 的 `textBuffer += txt` 把上一轮的
 * 正文又打了一遍。
 *
 * ## 判据（不是「前端过滤重复文本」这种治标）
 *
 * ① **水位线 `floor`**：订阅者只收 `seq > floor` 的帧。
 *    `floor` 取自服务端 `connected` 握手里的 `tailSeq`
 *    （= 连上那一刻本 topic 已经发布到哪）⇒ 历史重放整团丢掉，
 *    而**同一回合**断线重连补回来的缺口（seq > floor）照收。
 * ② **幂等**：同一个 `seq` 只投一次（`entry.lastSeq` 单调不回退，
 *    见 `agent-events.ts` 的 `seq <= entry.lastSeq ⇒ return`）。
 *
 * ⚠️ 单一机制（coding-standards §10）：水位线判定只有这一个实现位置；
 *    `agent-events.ts` 只负责调用它。抽出来同时也是为了让
 *    `agent-events.ts` 守住 800 行硬门槛（门禁 `check-file-length.mjs`）。
 */

import type { AgentStreamEvent } from './agent-events';

type Subscriber = (event: AgentStreamEvent) => void;

/** 一个订阅者 + 它的水位线。 */
export interface SubscriberRecord {
  fn: Subscriber;
  /** 只投递「订阅之后发布」的事件（跳过历史重放）。 */
  anchorToNow: boolean;
  /** 水位线：`seq <= floor` 的帧一律不投。-1 = 还没钉住。 */
  floor: number;
}

/** 建一条订阅者记录。`floor` 由 `anchorFloorFor` 给出（不知道 ⇒ -1）。 */
export function createSubscriberRecord(
  fn: Subscriber,
  anchorToNow: boolean,
  floor: number,
): SubscriberRecord {
  return { fn, anchorToNow, floor: anchorToNow ? floor : -1 };
}

/**
 * `anchorToNow` 订阅者的初始水位线。
 *
 * 只有**当前这条连接已经握手完成**时才敢用本地状态钉死（此时 `lastSeq` 已经
 * 覆盖了所有已见过的帧 ⇒ 任何 `<=` 它的帧都是「这一轮之前」的）；
 * 连接没建 / 正在重连 ⇒ `-1`（= 等**这一次**连接的 `connected` 握手），
 * 否则会拿上一条连接的旧水位线把重放帧放进来。
 */
export function anchorFloorFor(entry: {
  connected: boolean;
  lastSeq: number;
  tailSeq: number;
}): number {
  if (!entry.connected) return -1;
  const floor = Math.max(entry.lastSeq, entry.tailSeq);
  return floor >= 0 ? floor : -1;
}

/** 把水位线钉给还在等握手的 `anchorToNow` 订阅者（幂等）。 */
export function pinAnchoredFloors(records: Iterable<SubscriberRecord>, tail: number): void {
  if (!Number.isFinite(tail) || tail < 0) return;
  for (const rec of records) {
    if (rec.anchorToNow && rec.floor < 0) rec.floor = tail;
  }
}

/**
 * 握手帧带来的水位线：`connected` 的 `tailSeq`（新 sidecar）/ `replay-complete`
 * 的 `since`（老 sidecar 的兜底）。取最大值 ⇒ 单调不回退。
 */
export function applyHandshakeTail(
  entry: { tailSeq: number; subscribers: Iterable<SubscriberRecord> },
  data: Record<string, unknown>,
  field: 'tailSeq' | 'since',
): void {
  const raw = data[field];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return;
  entry.tailSeq = Math.max(entry.tailSeq, raw);
  pinAnchoredFloors(entry.subscribers, raw);
}

/**
 * 这一帧该不该投给这个订阅者？
 *
 * - 不锚定 / 没有 `seq` 的帧（握手帧、老 sidecar）⇒ 照常投；
 * - `floor` 还没钉住（老 sidecar 的握手既没 `tailSeq` 也没 `since`）⇒
 *   退化成「从这一帧开始看」（不阻断输出，宁可比历史多收也不要不输出）；
 * - 否则只投 `seq > floor`（水位线以内的都是这次连接补发的**历史**）。
 */
export function shouldDeliverTo(rec: SubscriberRecord, seq: number | null): boolean {
  if (!rec.anchorToNow || seq === null) return true;
  if (rec.floor < 0) rec.floor = seq - 1;
  return seq > rec.floor;
}
