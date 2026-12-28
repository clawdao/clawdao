/**
 * `services/chat/taskNoticeTarget.ts` —— **「任务通知落点会话」的唯一判据**。
 *
 * ⭐ v1.0.34 / plan 109 —— 纯函数（可单测 ⇒ 可做 ABAB 变异验证）。
 *
 * ## 它治的病
 *
 * 任务队列的三条通知（「⏳ 任务执行中」/「✅ 任务完成」/「❌ 任务失败」）过去用
 * `addCeoMessage(...)` 投递 —— **那个 action 没有会话参数** ⇒ 它永远写进
 * 「此刻用户正在看的那个 CEO 会话」。
 *
 * ⇒ 任务开始与任务结束之间，用户只要切了会话（用户 2026-11-11 截图：
 * 「执行结果应该在本会话回复，但是显示在了另一个会话」），结果就落进另一个会话。
 *
 * ## 判据（三档，逐级回落）
 *
 * | # | 条件 | 落点 |
 * |---|---|---|
 * ① | 任务自带 `originSessionId`（**发起时**捕获） | 用它 |
 * ② | 没有 ⇒ 用「任务**开始这一刻**」的 active 会话 | 用它（并**写回任务条目** ⇒ 开始/结束必同会话） |
 * ③ | 两者都没有 | `null` ⇒ **不往任何会话写通知**（只进任务中心 / 执行日志 / IM 推送） |
 *
 * ⚠️ 第 ③ 档是**故意**的：没有归属会话的任务（例如系统安装任务）
 * 不该污染任何一个不相干的对话 —— 那正是用户抱怨的「跑到别的会话里去了」。
 */

/** 通知落点的判据输入。 */
export interface NoticeTargetInput {
  /** 任务发起时捕获的归属会话 id（`TaskItem.originSessionId`）。 */
  originSessionId?: string | null;
  /** 此刻用户正在看的会话 id（`ceoChat.activeSessionId`）。 */
  activeSessionId?: string | null;
}

/**
 * ⭐ 解析任务通知应该写进**哪个**会话。
 *
 * @returns 会话 id；`null` = **不写任何会话**。
 */
export function resolveNoticeSessionId(input: NoticeTargetInput): string | null {
  const origin = input.originSessionId?.trim();
  if (origin) return origin;
  const active = input.activeSessionId?.trim();
  if (active) return active;
  return null;
}
