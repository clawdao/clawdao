/**
 * `services/chat/sessionNotice.ts` —— **任务 / 派工通知的统一投递口**。
 *
 * ⭐ v1.0.34 / plan 109。
 *
 * ## 它保证两件事（缺一不可）
 *
 * ① **落点正确**：写进**指定**的会话（`addCeoMessageToSession`），
 *    而**不是**「此刻用户正在看的会话」；
 * ② **刷新后仍在**：同时把正文落进该会话的 JSONL（sidecar 的
 *    `appendSessionCustomMessage`）⇒ 重载时前端能把这条 custom 消息读回来。
 *
 * ## 为什么 ② 不能省
 *
 * `addCeoMessage` 只改 Redux ⇒ 刷新后整条通知**消失**（真机取证：
 * `grep -rl "已分配给 Alex" ~/ClawDao/sessions/` 在 CEO 会话里**零命中**）。
 * ⇒ 用户看到的「派工」与「结果」会在刷新后一起消失 ⇒ 仍然是「代理困扰」。
 *
 * @module services/chat/sessionNotice
 */

import { addCeoMessageToSession } from '../../store/slices/ceoChat.slice';
import { appendSessionCustomMessage } from '../http/gatewayService';
import { toCeoSessionKey } from '../session/sessionIdentity';

/** 任务通知的 custom 类型（重载时按它决定要不要渲染）。 */
export const TASK_REPORT_CUSTOM_TYPE = 'task-report';

/** 派工回报的 custom 类型（sidecar 自己写；前端读）。 */
export const DISPATCH_REPORT_CUSTOM_TYPE = 'dispatch-report';

/**
 * ⭐ 往**指定**的 CEO 会话投递一条通知。
 *
 * @param sessionId 目标会话（FE 的会话 id，如 `ceo-1794324305235-1`）。
 * @param text 通知正文。
 * @param customType 落盘用的 custom 类型。
 * @param messageId 消息 id（可追踪 + 天然去重）。
 * @returns 是否真的投递了（目标会话不存在 ⇒ false）。
 */
export function deliverSessionNotice(opts: {
  sessionId: string | null | undefined;
  text: string;
  customType?: string;
  messageId?: string;
  /** 是否落盘（默认 true）。派工回报由**侧写**落盘 ⇒ 那边要传 false。 */
  persist?: boolean;
  /**
   * ⭐ 注入 dispatch（**必填**）。
   *
   * 为什么必填：本模块**不 import 全局 store** ⇒
   * ① 谁调用谁决定投递给哪个 store（slice 里用自己的 dispatch，bus 桥用全局的）；
   * ② 本模块不会把整个 store 拖进任何 import 它的模块的加载链（测试友好）。
   */
  dispatch: (action: unknown) => unknown;
}): boolean {
  const sessionId = opts.sessionId?.trim();
  if (!sessionId || !opts.text) return false;

  // ① 写进**指定**会话（不是 active 会话）。
  opts.dispatch(
    addCeoMessageToSession(
      sessionId,
      opts.text,
      undefined,
      opts.messageId,
      'completed',
    ),
  );

  // ② 落盘（fire-and-forget：落盘失败不该影响界面上的即时反馈）。
  if (opts.persist === false) return true;
  void persistSessionNotice(
    sessionId,
    opts.text,
    opts.customType ?? TASK_REPORT_CUSTOM_TYPE,
  ).catch((err) => {
    console.warn('[sessionNotice] persist failed:', err);
  });
  return true;
}

/**
 * 把通知正文落进 CEO 会话 JSONL。
 *
 * ⚠️ 走 sidecar 的 `appendSessionCustomMessage`（**不是**裸 `appendSessionMessage`）：
 * 会话正忙时它会排队到回合结束 ⇒ 不会把消息插到工具调用与工具结果中间。
 */
export async function persistSessionNotice(
  sessionId: string,
  text: string,
  customType: string = TASK_REPORT_CUSTOM_TYPE,
): Promise<void> {
  const sessionKey = toCeoSessionKey(sessionId);
  await appendSessionCustomMessage(sessionKey, customType, text);
}
