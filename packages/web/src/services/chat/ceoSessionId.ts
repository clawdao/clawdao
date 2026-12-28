/**
 * services/chat/ceoSessionId.ts — v1.0.37 —— CEO 回合「会话 id」的**唯一解析入口**
 *
 * ## 为什么要有这个模块（真机缺陷，不是洁癖）
 *
 * 用户报（2026-11-25）：「使用**输入框的语音功能**、设置使用**本地语音模型**时，
 * 报错『处理失败: [createCeoSessionViaAgentServer] sessionId is required
 * (v1.0.30+ per-session CEO storage)』」。
 *
 * 根因（v1.0.30 的 per-session CEO 改造**只跟进了两条路径**）：
 *
 * | 入口 | 构造 `HandlerContext` 的地方 | v1.0.30 后是否带 `sessionId` |
 * |---|---|---|
 * | 文字（老板页输入框） | `stage/hooks/useCeoChat.ts` | ✅ `cycleSessionId` |
 * | IM（企业微信/飞书） | `services/agentRouter/ceoChatRouter.ts` | ✅ `imCeoSessionId` |
 * | **语音**（舞台/浮层/语音回合） | `stage/hooks/useStageVoiceChat.ts`（3 处）+ `App.tsx`（`overlay:voice-to-ceo`） | ❌ **一处都没有** |
 *
 * ⇒ 语音回合走到 `processUserInput` 时 `context.sessionId` 是 `undefined`，
 *   `createCeoSessionViaAgentServer` 的 `sessionId: context.sessionId ?? ''`
 *   于是传空串，撞上它自己的守卫并**硬抛**。
 *   （`createCeoSessionViaAgentServer` 的守卫本身是对的 —— per-session 存储
 *   必须知道写哪个 `.jsonl`；错的是**调用方漏传**，且漏了三处。）
 *
 * ## 为什么在**这里**修（而不是给每个语音入口补一行）
 *
 * ⭐ 单一机制（coding-standards §10）：会话 id 的**兜底口径只能有一份**。
 *   若在三个语音入口各写一遍「取 activeSessionId / 没有就建一个」，
 *   那就会变成第 2/3/4 份实现 —— 下一个新增的语音入口（或定时任务、
 *   或任何非 UI 触发方）**再漏一次**，同一条报错会以第 N 次形式回归。
 *   ⇒ 兜底收敛在 CEO 回合的**唯一入口**（`ceo-chat-service.processUserInput`）
 *     调用本函数，所有入口（含未来入口）自动受益。
 *
 * ## 解析顺序（不是「猜」，是三个明确的真值源）
 *
 * 1. **调用方显式给的**（`HandlerContext.sessionId`）—— 后台唤醒要发往
 *    「发起派工的那个会话」时，只有它是对的 ⇒ 永远优先。
 * 2. **当前激活的 CEO 会话**（`ceoChat.activeSessionId`）—— 语音 / 浮层这类
 *    「用户此刻正在看的那个对话」本来就没有第二个候选；且它们的消息
 *    （`addUserMessage` / `addCeoMessage`）**也**写在这个会话里 ⇒ 口径一致。
 * 3. **自愈创建一个**（复用 slice 既有的 `createSession` action，**不另造**
 *    会话创建机制）—— 只在 store 里一个会话都没有时发生（例如用户删光了
 *    会话、或 `restoreCeoChatFromDisk` 还没落地的首帧）。
 *
 * ⚠️ 本模块**只**做 id 解析，不碰 sidecar / 不建 Pi 会话 —— 那是
 *   `createCeoSessionViaAgentServer` 的职责（§10：一条链路一个落点）。
 *
 * ⚠️ 调用方请用**动态 import** 引入本模块（见 `ceo-chat-service.ts`）：
 *   它静态依赖 store 单例，顶层静态引入会改变 `ceo-chat-service` 的模块
 *   求值顺序（仓内已踩过：部分 mock `web_search` 的测试在模块求值期崩掉）。
 *
 * @module services/chat/ceoSessionId
 */
import { store } from '../../store';
import { createSession } from '../../store/slices/ceoChat.slice';

/**
 * 解析所需的两个动作（注入式 ⇒ 纯逻辑可单测，不依赖真 store）。
 *
 * 生产实现见 {@link ceoChatStorePort}。
 */
export interface CeoSessionIdPort {
  /** 当前激活的 CEO 会话 id（没有则 null/undefined）。 */
  getActiveSessionId: () => string | null | undefined;
  /** 自愈创建：新建一个 CEO 会话并返回它（成为 active）的 id。 */
  createSession: () => string | null | undefined;
}

/**
 * 生产端口：直接读/写 `ceoChat` slice。
 *
 * ⭐ 用的是 slice **既有**的 `createSession` action —— 与老板页
 *   「新建会话」按钮（`ceo-chat.tsx` 的 `createCeoSession`）**同一个 action**，
 *   不引入第二套会话创建机制。
 */
export const ceoChatStorePort: CeoSessionIdPort = {
  getActiveSessionId: () => store.getState()?.ceoChat?.activeSessionId ?? null,
  createSession: () => {
    store.dispatch(createSession(undefined));
    return store.getState()?.ceoChat?.activeSessionId ?? null;
  },
};

/**
 * 解析本回合 CEO 会话 id。
 *
 * @param explicit 调用方显式给的 id（`HandlerContext.sessionId`）。空串 /
 *                 纯空白视为「没给」（语音入口就长这样）。
 * @param port     解析所需的读写动作，默认走 `ceoChat` slice。
 * @throws 当 store 里既没有激活会话、自愈创建也失败时（正常不可能发生；
 *         真要发生就是 store 装错了，此时宁可显式报错，也不要把空串
 *         传给 per-session 存储去写 `sessions/ceo/.jsonl`）。
 */
export function resolveCeoSessionId(
  explicit?: string | null,
  port: CeoSessionIdPort = ceoChatStorePort,
): string {
  const given = typeof explicit === 'string' ? explicit.trim() : '';
  if (given) return given;

  const active = port.getActiveSessionId();
  if (typeof active === 'string' && active) return active;

  // 自愈：一个会话都没有 ⇒ 复用既有 action 建一个（只发生在极端场景）。
  const created = port.createSession();
  if (typeof created === 'string' && created) return created;

  throw new Error(
    '[ceoSessionId] 无法确定 CEO 会话 id：store 里没有激活会话，自愈创建也失败了',
  );
}
