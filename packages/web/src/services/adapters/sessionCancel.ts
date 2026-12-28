/**
 * services/adapters/sessionCancel.ts — v1.0.33 / fix-32 W4
 *
 * 「停止」请求的**唯一出口** + **结果的唯一读法**。
 *
 * ## 为什么单独成文件
 *
 * `agent-server.ts` 原本已经 781 行（硬门槛 800）⇒ fix-32 给「停止」加的
 * 结果回传逻辑会把它顶过去 ⇒ 按仓库纪律**拆分**，而不是加豁免
 * （豁免清单的纪律是「每条都要带理由」，而「本来就快超了」不是理由）。
 *
 * ## 它解决什么
 *
 * 修复前：`postCancel()` 只 `await postSidecarJson(...)`，**不读响应体**，
 * 且异常被静默吞掉 ⇒ 渲染层**无法区分**：
 * - 「找到了那个在跑的 prompt 并已中止」；
 * - 「那个 key 本来就没有在跑的 prompt」；
 * - 「请求根本没送到（sidecar 挂了 / 超时）」。
 *
 * ⇒ 用户点「停止」之后**只能猜**后台停没停（2026-10-25 用户原话：
 * 「不知道后台是否真的停止了」）。
 *
 * ⭐ 本模块把三种情况**如实**分开返回，界面据此给不同文案
 * （`STOP_NOTE_*`）：**读不到 ≠ 已停**。
 *
 * @module services/adapters/sessionCancel
 */

import { postSidecarJson } from '../http/sidecarPost';

/**
 * 「停止」的结果。
 *
 * - `cancelled === true`  —— 后台确认中止了那个在跑的 prompt；
 * - `cancelled === false` —— 后台**没有**运行中的 prompt（回合其实已结束）；
 * - `cancelled == null`  —— **不知道**（请求失败 / 响应读不出来）。
 */
export interface AbortOutcome {
  cancelled?: boolean | null;
}

/** 侧写 `/api/cancel` 的默认上限（短请求，20s 足够宽裕；这里给 15s 与历史一致）。 */
export const SESSION_CANCEL_TIMEOUT_MS = 15_000;

/**
 * ⭐⭐⭐ v1.0.33 / fix-42 —— **「重复停止」的结果记忆器**（纯函数 ⇒ 可单测）。
 *
 * ## 为什么需要它
 *
 * 真机 2026-10-29 10:25:01（用户截图）：
 * 「⚠️ 停止请求未送达（后台可能仍在运行）」—— 而真相是**后台 10:16:09 就停了**
 * （侧写 `active_session_state` 0 行、日志无新活动）。
 *
 * 根因：`agent-server.ts` 里原本是 `if (aborted) return { cancelled: null };`
 * ⇒ **第二次**点停止必然返回 `null` ⇒ 前端三档判据把它说成「未送达」
 * ⇒ 而后台**早就被第一次点击停掉了**（第一次返回 `cancelled: true`，
 * 界面显示「在此处停止」）⇒ **纯属误报**。
 *
 * ⇒ 现在：**第二次及以后复述第一次的结果**（「停过了」就是「停过了」，
 * 不该因为又点了一下就改口说「不知道」）。
 */
export interface CancelOutcomeMemo {
  /** 已经问过后台了吗？ */
  asked(): boolean;
  /** 上一次的后台结论（还没问过 ⇒ `undefined`）。 */
  last(): boolean | null | undefined;
  /** 记下这次的后台结论。 */
  remember(outcome: boolean | null): void;
  /**
   * ⭐⭐⭐ fix-42 —— **「这次该回什么」的决策点**（唯一实现 ⇒ 可单测）。
   *
   * - `undefined` ⇒ **还没问过** ⇒ 该去问后台；
   * - `true` / `false` / `null` ⇒ **已经问过了** ⇒ **复述上一次的结果**
   *   （第二次点停止**不该**改口说「不知道」—— 真机 2026-10-29 10:25:01
   *   的误报就是这么来的）。
   */
  replay(): boolean | null | undefined;
}

export function createCancelOutcomeMemo(): CancelOutcomeMemo {
  let asked = false;
  let last: boolean | null | undefined;
  return {
    asked: () => asked,
    last: () => last,
    remember: (outcome: boolean | null) => {
      asked = true;
      last = outcome;
    },
    replay: () => (asked ? (last ?? null) : undefined),
  };
}

/**
 * 向 sidecar 发「停止」请求，并**如实**读回结果。
 *
 * ⚠️ 走 IPC 通道（`postSidecarJson`）：直连 fetch 在 SSE 占满 WebKit 每主机
 * 连接池时会**排队等一个永远不来的 socket** —— 不报错、不超时、Promise 永不
 * settle ⇒ 用户的「停止」按下去毫无反应，LLM 继续烧 token。
 * Rust 侧有独立连接池，挤不到。
 *
 * @returns `true` = 已中止；`false` = 本来就没有在跑的；`null` = 不知道。
 */
export async function requestSessionCancel(
  sessionKey: string,
  timeoutMs: number = SESSION_CANCEL_TIMEOUT_MS,
): Promise<boolean | null> {
  try {
    const res = await postSidecarJson('/api/cancel', { sessionKey }, { timeoutMs });
    if (!res.ok) return null;
    const body = (res.body ?? '').trim();
    if (!body) return null;
    try {
      const parsed = JSON.parse(body) as { cancelled?: unknown };
      return typeof parsed.cancelled === 'boolean' ? parsed.cancelled : null;
    } catch {
      return null;
    }
  } catch {
    // Best-effort. If the gateway is already gone this errors — fine.
    // ⭐ 但「读不到」必须如实是 `null`（不知道），不能默认成「已停」。
    return null;
  }
}
