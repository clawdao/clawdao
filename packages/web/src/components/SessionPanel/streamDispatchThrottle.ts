/**
 * 逐字渲染的 dispatch 节流。
 *
 * ⭐ **2026-11-07 / plan 100：已真正接线。** 本模块在 plan 065 就写好了（含 9 条测试），
 *   但生产代码**一次都没调用过** —— 员工会话的 `text` / `task_output` / `onChunk`
 *   仍然逐 token `dispatch(updateMessage(...))`，于是同一条崩溃 `E3-19yvc1v`
 *   （React #185）在 plan 091 之后又从这条路径复发。现在的接线点都在
 *   `SessionPanel/index.tsx`（SSE 正文、fallback `onChunk`），并由
 *   `__tests__/streamDispatchWiring.test.ts` 守着「不许再退化成死代码」。
 *
 * ── 为什么需要它（plan 065 W3.5）────────────────────────────────────
 * W3.5 之前 `onChunk` **每次聊天只被调 1 次**（整段文本），
 * 所以「每个增量 dispatch 一次」从来没被真正跑过。
 * 接上真流式之后，一段 2000 token 的回答可能带来**上千个增量**，
 * 逐个 `dispatch(updateMessage(...))` 会带来：
 *   · 总拷贝量 O(n²)（每次都把整段文本塞进 action）
 *   · 每次 dispatch 都触发订阅者与消息列表重渲染
 * 那正是本仓 v1.0.30 打过的「越用越卡」那一族。
 *
 * ⚠️ **如实说清它省了多少**（我第一版在这里写「少两个数量级」，是错的，已更正）：
 * 稳态流下 dispatch 次数由**时间**决定 —— `总时长 / intervalMs`。
 * 2000 token 约 10 秒、间隔 50ms ⇒ **约 200 次**，相对上千个增量是**约 5~10 倍**，
 * **不是**两个数量级。真正的数量级收益在**同瞬间突发**（如网络抖动一批到达）：
 * 那种情况下 1000 个增量只发 1 次。
 *
 * ── 边界（别把它用错了）────────────────────────────────────────────
 * 节流的**只有 dispatch**；累积文本始终是精确的。
 * 调用方拿到的 `getText()` 永远是完整文本（TTS、工具解析、失败文案都用它）。
 *
 * ⚠️ **收尾必须 flush**：流结束之后调用方不会再发一次终态更新，
 * 「最后一次 dispatch」**就是**最终消息内容 —— 不 flush 会丢掉尾巴。
 */

/**
 * 生产使用的节流窗口（ms）。
 *
 * ⭐ 20fps：肉眼看起来仍是「逐字」，但 store 写次数从 **token 速率**
 *   （几十~几百次/秒）降到 **≤ 20 次/秒** —— 这正是 plan 100 要的那条上界。
 *   ⚠️ 不要再让调用方各写一个魔法数字：口径只有一份，调这里就全调。
 *
 * ⭐ v1.0.34 / plan 120 —— 常量的**定义**搬到了
 *   `services/chat/streamDispatchInterval.ts`（CEO 侧的
 *   `services/chat/liveEffectThrottle.ts` 要用**同一份**口径 ⇒ 不能各写一个 50）。
 *   这里保留 re-export ⇒ **既有 import 路径一字不用改**。
 */
export { STREAM_DISPATCH_INTERVAL_MS } from '../../services/chat/streamDispatchInterval';

export interface StreamDispatchThrottleOptions {
  /** 两次 dispatch 之间的最小间隔（ms）。 */
  intervalMs: number;
  /** 取当前完整文本。dispatch 时才读 ⇒ 永远发最新的。 */
  getText: () => string;
  /** 真正把文本刷出去。 */
  dispatch: (text: string) => void;
  /** 中止后不再 dispatch（调用方的 abort flag）。 */
  isAborted: () => boolean;
  /** 注入时钟，便于测试。 */
  now?: () => number;
}

export interface StreamDispatchThrottle {
  /** 收到一个增量后调用。 */
  push: () => void;
  /** 立即把待发内容刷出去（流结束时**必须**调用）。 */
  flush: () => void;
  /** 丢弃待发内容并停掉定时器（错误/卸载时调用）。 */
  dispose: () => void;
  /** 仅测试用：当前已发出的 dispatch 次数。 */
  readonly dispatchCount: number;
}

export function createStreamDispatchThrottle(
  opts: StreamDispatchThrottleOptions,
): StreamDispatchThrottle {
  const now = opts.now ?? (() => Date.now());
  let lastDispatchAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false; // 上次 dispatch 之后是否又收到过增量
  let count = 0;

  const doDispatch = () => {
    timer = null;
    pending = false;
    if (opts.isAborted()) return;
    lastDispatchAt = now();
    count += 1;
    opts.dispatch(opts.getText());
  };

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    push() {
      if (opts.isAborted()) return;
      pending = true;
      // 已有一次待发 —— 合并进去，不新起定时器。
      // 这是「突发 1000 个增量只发 1 次」的关键。
      if (timer) return;

      const wait = opts.intervalMs - (now() - lastDispatchAt);
      if (wait <= 0) {
        // 首帧（lastDispatchAt 仍是 0）走这里 ⇒ 第一个字**立刻**出现，
        // 不会因为等满一个 interval 而让用户以为没开始打字。
        doDispatch();
        return;
      }
      timer = setTimeout(doDispatch, wait);
    },

    flush() {
      clearTimer();
      // 没有待发内容就别空刷一次 —— 那会让 dispatch 计数虚高，
      // 也会让「节流到底省了多少」这个指标失真。
      if (!pending) return;
      doDispatch();
    },

    dispose() {
      clearTimer();
      pending = false;
    },

    get dispatchCount() {
      return count;
    },
  };
}
