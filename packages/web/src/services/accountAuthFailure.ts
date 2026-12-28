/**
 * services/accountAuthFailure.ts —— 账号凭证失效的**唯一提示出口**（plan 141 · L0-2）。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────
 *
 * 2026-11-13 现场（账号中心）：顶部「已连接 · 亿检智能体」，
 * 下面「余额读取失败：账号服务返回 401」—— **界面状态与凭证有效性各说各话**。
 *
 * 根因：账号服务回 401 时，客户端的各调用点**只改文案、不改账号态**：
 * · 会话还躺在 `store.bin` 里；
 * · 顶栏还写着「已连接」；
 * · 没有任何一条路会自动把用户送回登录流程。
 *
 * ⇒ 用户看到的就是「点了没反应」—— 静默失败比报错贵得多（报错会被人看见）。
 *
 * ── 这一层负责什么 ──────────────────────────────────────────────────────
 *
 * **只负责「提示」**，而且**只提示一次**：
 * · 一次失效往往同时命中多个接口（余额 / 用量 / 模型列表 / 通知…），
 *   每个调用点各弹一次 ⇒ 用户被同一句话轰炸 N 次；
 * · 但完全不提示 ⇒ 又回到「点了没反应」。
 *
 * ⇒ 幂等：**第一次**提示，之后的同类失效静默；
 *   会话重新建立时（`accountBridge.persistSession`）**重新打开**这个闸门。
 *
 * ⭐ 依赖方向：本模块**不 import** `accountBridge` ⇒ 无循环依赖。
 *   真正的「清会话」在 `accountBridgeService.handleAuthFailure()` 里做
 *   （会话的唯一写入点是 `persistSession`，见 ADR-045）。
 *
 * @module services/accountAuthFailure
 */

import { showAppToast } from './toast';

/**
 * 「本次失效已经提示过了吗」。
 *
 * ⚠️ 用模块级变量而不是 `sessionStorage`：它是**进程内的一次性闸门**，
 *   跨冷启动保留反而会让用户重新登录后仍收不到提示。
 */
let noticeShown = false;

/**
 * 提示一次「登录已失效」。
 *
 * @param reason 一句话原因（可选，直接展示给用户）
 * @returns `true` = 这一次**真的弹了**；`false` = 之前已经提示过，本次静默
 */
export function notifyAccountAuthFailure(reason?: string): boolean {
  if (noticeShown) {
    return false;
  }
  noticeShown = true;

  const detail = reason?.trim();
  showAppToast(
    detail ? `登录已失效：${detail}。请重新登录。` : '登录已失效，请重新登录。',
    'error',
  );
  return true;
}

/**
 * 重新打开提示闸门。
 *
 * ⭐ 由 `accountBridge.persistSession` 在**会话重新建立**时调用
 *   ⇒ 用户重新登录后，下一次凭证失效仍会被提示（否则永远静默）。
 */
export function resetAccountAuthFailureNotice(): void {
  noticeShown = false;
}

/** 仅供测试：读当前闸门状态。 */
export function isAccountAuthFailureNoticeShown(): boolean {
  return noticeShown;
}
