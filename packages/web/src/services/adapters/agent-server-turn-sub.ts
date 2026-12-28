/**
 * services/adapters/agent-server-turn-sub.ts — 一轮会话的 **SSE 订阅生命周期**。
 *
 * ⭐⭐ v1.0.36 / plan 137 —— **订阅的生命周期 = 回合的生命周期（+ 在途派工）**。
 *
 * ## 为什么要有这个模块
 *
 * 旧实现（`agent-server.ts` 的 `prompt()`）里，订阅是这么退的：
 *
 * | 出口 | 退订？ |
 * |---|---|
 * | error | ✅ |
 * | cancel | ✅ |
 * | dispose | ✅ |
 * | **成功（正常返回）** | ❌ **不退订** |
 *
 * ⇒ **每个发过言的历史 CEO 会话都永久留一条 `EventSource`** ⇒
 * 真机实测（2026-11-20，桌面端已装版）：WebKit 网络进程 **6 / 6 全是 SSE**
 * ⇒ **per-origin 连接池被吃干** ⇒ 其它请求排队 ⇒ 界面「卡死」且零报错。
 *
 * ## ⚠️⚠️ 但「成功路径不退订」是**承重**的 —— 不能简单改成「回合结束就退订」
 *
 * 侧写的派工是**异步**的（fix-43）：CEO 回合里派工 ⇒ 侧写立刻返回 ⇒
 * 员工**跑完之后**侧写才往 **CEO 会话 topic** 发一条 `dispatch.completed`：
 *
 * ```
 * CEO 回合            侧写                          前端
 * ─────────          ────                          ────
 * 派工（立刻返回）
 *                     员工跑完（可能是几分钟后）
 *                     └─ bus: dispatch.completed ──→ 本桥 → CEO 会话多一条「员工回报」
 * ```
 *
 * ⇒ **回报到达时，CEO 回合早就结束了** ⇒ 那一刻必须**还有人在听**那个 topic
 * ⇒ 「回合结束就退订」会把 fix-43 直接打坏（员工回报永远不出现）。
 *
 * ## ⇒ 真正的退订条件：**回合结束** ∧ **没有在途派工**
 *
 * | 事件 | 作用 |
 * |---|---|
 * | `dispatch.started` | 在途派工 **+1**（⇒ 暂时不能退订） |
 * | `dispatch.completed` | 在途派工 **-1**（⇒ 若回合已结束 ⇒ 退订） |
 * | `session.turn_end` | 回合结束（⇒ 若无在途派工 ⇒ 退订） |
 *
 * ⇒ 连接存活期 = 「回合在跑」∪「派工在途」⇒ **有界**（派工一结算就退订）。
 *
 * ## 兜底
 *
 * ① **终态没来**（老侧写 / 异常路径）⇒ `settle()` 在本地回合结束后起一个
 *    宽限定时器，到点按同样口径判定。
 * ② **派工回报迟迟不来**（员工挂死）⇒ 在途派工等待有**硬上限**
 *    （默认 30 min）⇒ 到点强制退订（回报仍落在 CEO 会话 JSONL ⇒ 重载后可见）。
 *
 * ⭐ 单一机制（coding-standards §10）：「一轮订阅何时结束」只有这一个实现位置。
 */

import { subscribeAgentEvents, type AgentStreamEvent } from '../agent-events';

/**
 * 回合终态事件类型。
 * ⭐ 侧写**每回合必发**（`packages/clawdao/src/server/turn-lifecycle.ts`
 *   的 `buildTurnEndEvents` —— 与 `status_change{idle}` 成对发出）。
 */
export const TURN_TERMINAL_EVENT = 'session.turn_end';

/** 派工开始（⇒ 回报将在这之后到达 ⇒ 那之前不能退订）。 */
export const DISPATCH_STARTED_EVENT = 'dispatch.started';

/** 派工回报（⇒ 在途派工结算）。 */
export const DISPATCH_COMPLETED_EVENT = 'dispatch.completed';

/** 终态迟迟不来的兜底宽限（毫秒）。 */
export const DEFAULT_TURN_GRACE_MS = 5_000;

/**
 * ⭐ 在途派工的等待上限（毫秒）。
 *
 * 员工回合实测可达数分钟（真机：101s / 359s / 566s，最长 ~9 min）⇒ 上限不能太小；
 * 但也不能无限 ⇒ 30 min 后强制退订（回报仍在会话 JSONL 里，重载可见）。
 */
export const DEFAULT_DISPATCH_WAIT_CAP_MS = 30 * 60_000;

export interface TurnSubscription {
  /** **强制**退订（幂等）—— 用户点「停止」/ 会话 dispose 时用。 */
  release(): void;
  /**
   * 「回合已结束」—— 若**没有在途派工**就退订；否则等派工回报到达再退。
   * （错误出口用这个：回合失败了，但可能已经派了工 ⇒ 回报还得有人听。）
   */
  releaseWhenIdle(): void;
  /**
   * prompt **本地**已结束（成功返回）⇒ 若终态还没来，宽限到期后按同样口径判定。
   * ⭐ 幂等：终态先到的话这里什么都不做。
   */
  settle(): void;
  /** 是否已退订（测试用）。 */
  readonly released: boolean;
  /** 在途派工数（测试用）。 */
  readonly pendingDispatches: number;
}

export function createTurnSubscription(
  topic: string,
  onEvent: (event: AgentStreamEvent) => void,
  options?: { graceMs?: number; dispatchWaitCapMs?: number },
): TurnSubscription {
  const graceMs = options?.graceMs ?? DEFAULT_TURN_GRACE_MS;
  const capMs = options?.dispatchWaitCapMs ?? DEFAULT_DISPATCH_WAIT_CAP_MS;

  let unsub: (() => void) | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  let released = false;
  let turnEnded = false;
  let pendingDispatches = 0;

  const release = (): void => {
    if (released) return;
    released = true;
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (capTimer) {
      clearTimeout(capTimer);
      capTimer = null;
    }
    const handle = unsub;
    unsub = null;
    if (handle) {
      try { handle(); } catch { /* best effort */ }
    }
  };

  /** 在途派工的等待上限（员工挂死时的兜底）。 */
  const armDispatchCap = (): void => {
    if (capTimer || released) return;
    capTimer = setTimeout(() => {
      capTimer = null;
      // ⚠️ 派工回报迟迟不来 ⇒ 到点强制退订。
      //   回报本身仍落在 CEO 会话 JSONL（侧写双通道）⇒ 重载后依然可见。
      console.warn(
        `[agent-server-turn-sub] 派工回报超过 ${Math.round(capMs / 60000)} 分钟未到 ⇒ 释放订阅`,
        topic,
      );
      release();
    }, capMs);
  };

  /** 退订判据：**回合结束** ∧ **没有在途派工**。 */
  const evaluate = (): void => {
    if (released) return;
    if (!turnEnded) return;
    if (pendingDispatches > 0) {
      // ⭐ 还有派工在途 ⇒ 回报还没到 ⇒ **不能退订**（fix-43）。
      armDispatchCap();
      return;
    }
    release();
  };

  unsub = subscribeAgentEvents(topic, (event) => {
    // ⚠️⚠️ **先转发、后判断退订** —— 终态事件必须**先**到 UI
    //   （它是 plan 120 的第二条收敛通路；先退订就会把它吃掉）。
    onEvent(event);

    switch (event.type) {
      case DISPATCH_STARTED_EVENT:
        // ⭐ 派工刚发起 ⇒ 回报将在几分钟后到 ⇒ 这期间必须留着连接。
        pendingDispatches += 1;
        return;
      case DISPATCH_COMPLETED_EVENT:
        pendingDispatches = Math.max(0, pendingDispatches - 1);
        evaluate();
        return;
      case TURN_TERMINAL_EVENT:
        turnEnded = true;
        evaluate();
        return;
      default:
        // 其它事件不影响订阅生命周期。
    }
  }, {
    // ⭐⭐ v1.0.39 —— **一轮新指令只渲染本轮新增的事件**。
    //
    //   没有这一条时：页面冷启动后游标是 -1 ⇒ SSE 请求 `?since=0`
    //   ⇒ 服务端把整个 topic 的历史（上一轮的流式 `text` delta）全量重放
    //   ⇒ 那些 delta 被新回合的占位气泡喂进 `textBuffer`
    //   ⇒ 用户看到「发指令时把上面的输出又打了一遍」。
    //
    //   `anchorToNow` ⇒ 只接「订阅之后发布」的帧（水位线 = 握手 tailSeq），
    //   而**同一回合**断线重连补回来的缺口（seq > 水位线）仍然照收。
    anchorToNow: true,
  });

  return {
    release,
    releaseWhenIdle: () => {
      turnEnded = true;
      evaluate();
    },
    settle: () => {
      if (released || graceTimer) return;
      graceTimer = setTimeout(() => {
        graceTimer = null;
        // 终态没来（老侧写 / 异常路径）⇒ 本地已知回合结束 ⇒ 按同样口径判定。
        turnEnded = true;
        evaluate();
      }, graceMs);
    },
    get released() {
      return released;
    },
    get pendingDispatches() {
      return pendingDispatches;
    },
  };
}
