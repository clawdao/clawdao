/**
 * `services/chat/liveEffectThrottle.ts` —— v1.0.34 / plan 120
 *
 * ⭐⭐⭐ 「实时效果」的**写 store 节流**（老板页 CEO 路径）。
 *
 * ── 为什么需要它（真机事故 2026-11-14 08:08:52）────────────────────────
 *
 * 崩溃信号：`~/.clawdao/audit/2026-11-14.jsonl` ⇒ `client_error` /
 * `E3-19yvc1v` / `Minified React error #185`
 * = React 的 **"Maximum update depth exceeded"** ⇒ 整棵 React 树崩掉
 * ⇒ **界面冻结**（按钮点不动、弹窗画不出）—— 这就是用户说的「卡死」。
 *
 * 根因链（已用生产 bundle 反查钉死）：
 *
 * ```
 * sidecar 每个 token 产一帧 text_delta
 *   → useCeoChat.onEvent → projectLiveEvent → dispatch(applyLiveEvent(...))
 *   → ceoChat.slice 每次都造**新对象**（msg.content / thinkingBlocks）
 *   → 每 token 一次 store 写 ⇒ React 嵌套更新计数一路涨
 *   ⇒ 越过 50 ⇒ #185 ⇒ 界面冻结
 * ```
 *
 * ⭐⭐⭐ **同一份病，员工路径早就修过、CEO 路径漏了**：
 *   员工会话面板接了 `createStreamDispatchThrottle`
 *   （`components/SessionPanel/index.tsx`），而 **CEO 路径没有任何节流**
 *   —— plan 100 当时明文把 CEO 列为「非目标」（「若后续 CEO 复现，按同一手法另开」）。
 *   ⇒ 现在补上（这就是那次「另开」）。
 *
 * ── 为什么不是直接复用 `createStreamDispatchThrottle` ──────────────────
 *
 * 那个节流器是**纯文本累加器**（`getText(): string` ⇒ `dispatch(text)`）；
 * 而 CEO 的实时效果有**四种**（正文增量 / 思考增量 / 正文重开 / 思考收尾），
 * 后两种是**边界**（必须排在所有增量**之后**）。
 * ⇒ 这里做一个**效果级**的合并器：只缓冲增量、边界先 flush 再立刻发。
 *
 * ⭐ 语义等价性（关键）：
 *   `applyLiveEffect` 对增量是**追加**、对边界是**重置**；
 *   把 N 个连续增量合并成 1 个（delta 拼接）后依次应用 ⇒ **最终状态完全相同**。
 *   ⇒ 「实时视图 = 重载视图」（fix-44 的立身之本）**不受影响**。
 *
 * @module services/chat/liveEffectThrottle
 */
import type { LiveEventEffect } from './liveEventProjection';
import { STREAM_DISPATCH_INTERVAL_MS } from './streamDispatchInterval';

export interface LiveEffectThrottleOptions {
  /** 真正把效果刷出去（= 一次 store 写）。 */
  dispatch: (effect: LiveEventEffect) => void;
  /** 两次 dispatch 之间的最小间隔（ms）。默认 50（20fps）。 */
  intervalMs?: number;
  /** 注入时钟，便于测试。 */
  now?: () => number;
  /** 中止后不再 dispatch（调用方的 abort flag）。 */
  isAborted?: () => boolean;
}

export interface LiveEffectThrottle {
  /** 收到一个实时效果后调用。 */
  push: (effect: LiveEventEffect) => void;
  /** 立即把待发内容刷出去（**回合收尾必须调用**，否则丢掉尾巴）。 */
  flush: () => void;
  /** 丢弃待发内容并停掉定时器（中止 / 卸载时调用）。 */
  dispose: () => void;
  /** 仅测试用：已发生的 **store 写**次数（= 效果条数）。 */
  readonly dispatchCount: number;
}

/** 哪些效果是「增量」（可合并）。 */
function isDelta(effect: LiveEventEffect): effect is
  | { kind: 'text_delta'; delta: string }
  | { kind: 'thinking_delta'; delta: string } {
  return effect.kind === 'text_delta' || effect.kind === 'thinking_delta';
}

/**
 * 创建一个「实时效果」的合并节流器。
 *
 * 行为契约：
 * ① `text_delta` / `thinking_delta` ⇒ 合并进待发队列（相邻同类型合并成一条）；
 * ② `text_reset` / `thinking_finish` ⇒ **先 flush 待发增量，再立刻发自己**
 *    （边界必须排在增量之后，否则「正文重开」会把上一段的正文吃掉）；
 * ③ `none` ⇒ 忽略；
 * ④ 首帧**立刻**发（不等满一个 interval）—— 否则用户会以为没开始打字。
 */
export function createLiveEffectThrottle(
  opts: LiveEffectThrottleOptions,
): LiveEffectThrottle {
  const now = opts.now ?? (() => Date.now());
  const intervalMs = opts.intervalMs ?? STREAM_DISPATCH_INTERVAL_MS;
  const isAborted = opts.isAborted ?? (() => false);

  let lastDispatchAt = 0;
  /** ⭐ 是否**已经**发过至少一帧（不能用 `lastDispatchAt === 0` 当标记 —— 假时钟从 0 起时会失效）。 */
  let hasDispatched = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 待发效果（增量合并后；边界永远不进这里）。 */
  let pending: LiveEventEffect[] = [];
  let count = 0;

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const dispatchBatch = () => {
    timer = null;
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    if (isAborted()) return;
    lastDispatchAt = now();
    hasDispatched = true;
    for (const effect of batch) {
      count += 1;
      opts.dispatch(effect);
    }
  };

  const schedule = () => {
    if (timer) return;
    // ⭐ `lastDispatchAt === 0` = **还没发过任何一帧** ⇒ 首帧立刻发。
    //   ⚠️ 不能写成 `intervalMs - (now() - lastDispatchAt)`：
    //   时钟从 0 起（测试注入的假时钟、或进程刚启动的极端情形）时
    //   `now() - 0 === 0` ⇒ `wait = intervalMs > 0` ⇒ 首帧被**推迟**一个窗口
    //   ⇒ 用户会以为「没开始打字」。
    const wait = hasDispatched ? intervalMs - (now() - lastDispatchAt) : 0;
    if (wait <= 0) {
      dispatchBatch();
      return;
    }
    timer = setTimeout(dispatchBatch, wait);
  };

  return {
    push(effect) {
      if (isAborted()) return;
      if (effect.kind === 'none') return;

      if (isDelta(effect)) {
        const last = pending[pending.length - 1];
        if (last && isDelta(last) && last.kind === effect.kind) {
          // 相邻同类型 ⇒ 合并成一条（delta 拼接 ⇒ 最终状态不变）。
          pending[pending.length - 1] = {
            kind: last.kind,
            delta: last.delta + effect.delta,
          };
        } else {
          pending.push(effect);
        }
        schedule();
        return;
      }

      // 边界效果（正文重开 / 思考收尾）：必须排在**所有**待发增量之后。
      clearTimer();
      dispatchBatch();
      if (isAborted()) return;
      count += 1;
      opts.dispatch(effect);
      lastDispatchAt = now();
      hasDispatched = true;
    },

    flush() {
      clearTimer();
      if (pending.length === 0) return;
      dispatchBatch();
    },

    dispose() {
      clearTimer();
      pending = [];
    },

    get dispatchCount() {
      return count;
    },
  };
}
