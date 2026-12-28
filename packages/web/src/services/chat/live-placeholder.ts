/**
 * live-placeholder —— 「这一轮**真的还在跑**吗」的**唯一判据**。
 *
 * ⭐ v1.0.33 / fix-38 —— 从 `ceo-chat.tsx` 抽出来的纯函数。
 *
 * ## 为什么要有这个模块
 *
 * 用户 2026-10-28 截图反馈：「用户已经开始新的问题了，委派的任务执行结果回来了，
 * 居然还显示 '...思考中'」。
 *
 * 取证 ⇒ 那行「正在思考…」的判据**只看「最后一条 ceo 消息」**：
 *
 * ```ts
 * // packages/web/src/stage/components/ceo-chat.tsx（修复前）
 * const lastCeo = [...messages].reverse().find((m) => m.role === 'ceo');
 * const hasEmptyPlaceholder = lastCeo && (lastCeo.content ?? '') === '';
 * ```
 *
 * ⚠️⚠️ 而「委派结果」是由 `taskQueue` **异步**追加的 `addCeoMessage`
 * ⇒ 它会插到**占位气泡之后** ⇒ `lastCeo` 变成那张卡片（content 非空）
 * ⇒ `hasEmptyPlaceholder === false` ⇒ **「正在思考…」被画出来了**。
 *
 * ⇒ 视觉上就成了截图那样：**委派结果已经回来了，下面还挂着「正在思考…」**。
 *
 * ## 本模块的契约
 *
 * ```
 * findLivePlaceholder(messages, pendingMessageId)
 *   → 那个「正在跑」的气泡（本地路径：id === pendingMessageId；IM 路径：status==='thinking'）
 *   → undefined ⇒ 没有任何一轮在跑
 * ```
 *
 * ⭐ **判据从「最后一条是不是空的」改成「有没有一个真正的 live 占位」** ——
 * 追加在后面的卡片不再影响判定。
 *
 * @module services/chat/live-placeholder
 */

/** 判定「live 占位」所需的最小消息形状（鸭子类型 ⇒ 便于单测）。 */
export interface LivePlaceholderCandidate {
  id: string;
  role: string;
  content?: string;
  status?: 'thinking' | 'completed' | 'failed';
}

/**
 * ⭐ 这条消息是不是「正在跑」的那个占位气泡？
 *
 * 两条路径（与 `ceo-chat.tsx` 修复前的判据**逐字一致**，只是被收拢到这里）：
 * 1. **本地路径**（`useCeoChat._runSendCycle`）：消息 id === `pendingMessageId`；
 * 2. **IM 路径**（`ceoChatRouter.runCeoChatResponse`）：消息 `status === 'thinking'`。
 *
 * ⚠️ 两者都要求 **content 为空** —— 一旦回合产出了正文，它就不再是占位。
 */
export function isLivePlaceholder(
  msg: LivePlaceholderCandidate,
  pendingMessageId: string | null | undefined,
): boolean {
  if (msg.role !== 'ceo') return false;
  if ((msg.content ?? '') !== '') return false;
  return msg.id === pendingMessageId || msg.status === 'thinking';
}

/**
 * ⭐ 在消息列表里找出「正在跑」的那个占位气泡。
 *
 * ⚠️ **不是只看最后一条**（那正是 bug 的根源）——
 * 异步追加的卡片（委派结果等）可以排在它后面。
 */
export function findLivePlaceholder<T extends LivePlaceholderCandidate>(
  messages: readonly T[],
  pendingMessageId: string | null | undefined,
): T | undefined {
  for (const msg of messages) {
    if (isLivePlaceholder(msg, pendingMessageId)) return msg;
  }
  return undefined;
}

/**
 * ⭐ 独立成行的「正在思考…」提示**该不该显示**。
 *
 * 判据：**没有任何一轮在跑** ⇒ 才显示。
 * （有一轮在跑时，那个 live 气泡自带 `ThinkingIndicator` ⇒ 重复画两遍是噪音。）
 */
export function shouldShowStandaloneThinking<T extends LivePlaceholderCandidate>(
  opts: {
    isProcessing: boolean;
    messages: readonly T[];
    pendingMessageId: string | null | undefined;
  },
): boolean {
  if (!opts.isProcessing) return false;
  return findLivePlaceholder(opts.messages, opts.pendingMessageId) === undefined;
}
