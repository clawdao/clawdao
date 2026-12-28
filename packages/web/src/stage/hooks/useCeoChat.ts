import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  addUserMessage,
  addCeoMessage,
  updateCeoMessage,
  setMessageStopped,
  clearMessages,
  createSession,
  selectActiveCeoSessionId,
  selectCeoChatMessages,
  pushToolCall,
  pushToolResult,
  // v1.0.33 / fix-44 —— 实时事件落地（让实时视图与重载视图同构）
  applyLiveEvent,
  // ⭐ v1.0.36 / plan 145 —— **定向**写入（后台唤醒的目标会话可能不是当前会话）。
  addCeoMessageToSession,
  addUserMessageToSession,
} from '../../store/slices/ceoChat.slice';
// ⭐ 实时事件 ⇒ 消息状态的**唯一**翻译层（纯函数；守卫与 hook 共用）
import { projectLiveEvent } from '../../services/chat/liveEventProjection';
import type { CeoChatAttachment } from '../../store/slices/ceoChat.slice';
import type { ChatRuntimePrefs } from '../../services/chat/types';
// v1.0.28 — CEO chat is the second axis of the multi-session chat
// refactor. `abortSessionRef` (component-local) was lost when the
// user navigated away from the CEO chat surface; the new path goes
// through the same `chatTaskRegistry` singleton as SessionPanel, so
// a stop click from any other surface still hits the right
// aborter. The hook keeps its local `isProcessing` for the
//   1. queue / steering / stop UX (`isProcessing` gates the
//      auto-drain / steerNext paths)
//   2. cycle counter guard (the `mySendId === sendIdRef.current`
//      match)
// but the actual `aborter` lives in the registry.
import {
  chatTaskRegistry,
  CEO_MODULE_KEY,
  STOP_NOTE_NOT_RUNNING,
  STOP_NOTE_STOPPING,
  STOP_NOTE_UNCONFIRMED,
} from '../../services/chat/chatTaskRegistry';
// v1.0.33 / fix-32 W4 —— 停止闸门的唯一判据（纯函数，可单测）。
import { canAbortTask } from '../../services/chat/stopGate';
// ⭐⭐⭐ v1.0.33 / fix-40 —— 回合记账**按会话分桶**（纯函数，零 React）。
//   修复前本 hook 用三个「所有 CEO 会话共用一份」的 ref（回合序号 / 处理中标志 /
//   占位 id）⇒ 别的会话发一轮就把本会话正在跑的回合判成「陈旧回合」
//   ⇒ 其 `finally` 整段跳过清理 ⇒ 该会话永远「运行中」+「正在思考…」
//   （用户 2026-10-28 19:34 截图实锤）。详见 `services/chat/turn-state.ts`。
import {
  EMPTY_TURN_STATE,
  beginTurn,
  getPendingId,
  isCurrentTurn,
  isTurnProcessing,
  markIdle,
  setPendingId,
  type SessionTurnState,
  type TurnToken,
} from '../../services/chat/turn-state';
// ⭐⭐⭐ v1.0.34 / plan 120 —— 实时效果的**写 store 节流**（#185 的防线）。
//   CEO 路径此前是**逐 token** dispatch ⇒ React 嵌套更新越限 ⇒ 界面冻结
//   （真机 2026-11-14 08:08:52，审计 `E3-19yvc1v` / React #185）。
//   员工路径早就有节流器（plan 100），CEO 路径是那次明文留下的缺口 ⇒ 现在补上。
import { createLiveEffectThrottle } from '../../services/chat/liveEffectThrottle';
import { selectAllEmployees } from '../../store/slices/employee.slice';
// ⭐⭐⭐ v1.0.34 / plan 112 —— **派工回报唤醒老板会话**。
//   派工是**异步**的（fix-43）⇒ CEO 回合在派工那一刻就结束了 ⇒ 回报到达时
//   **没有任何回合在跑** ⇒ 回报只是「一条气泡」⇒ 老板页静止（真机：5 小时 4 分钟）。
//   ⇒ 这里订阅「待唤醒的回报」，在会话空闲时**发起一轮续跑**。
//
// ⭐⭐⭐ v1.0.36 / plan 145 —— 唤醒**不再绑定当前会话**：
//   待唤醒的回报是**按会话**存的 ⇒ 读侧也必须**按会话**读
//   ⇒ 否则「用户没在看的那个会话」的回报永远读不到 ⇒ 永远不唤醒
//   ⇒ 用户只能**手动点一下那个会话**才醒（真机 2026-11-23）。
import {
  autoWakeStarted,
  dispatchReportConsumed,
  selectAutoWakeChainBySession,
  selectPendingDispatchReportsBySession,
  userTurnSpoke,
} from '../../store/slices/dispatchWake.slice';
import {
  buildWakePrompt,
  parseWakeNotice,
  planAutoWakeTargets,
} from '../../services/chat/dispatchWake';
import {
  getCeoEmployee,
  runMemoryFallback,
} from '../services/ceo-chat-service';
import { classifyIntent } from '../services/intent-classifier';
// ⭐ v1.0.33 / fix-39 —— 派工目标的唯一判定源**已随前端派工链路一起退役**：
//   `services/task-assignee.ts` 的 `resolveTaskAssignee()` 只服务于 `<<tasks>>` 派工，
//   而那条链路已被 sidecar 原生 `dispatch_to_employee` 取代 ⇒ 本文件一并删除。
//   自派闸门的**现役**判据在 sidecar：`checkDispatchPermission()`（fix-38 改过）。
// v1.0.27-pi bug 022 — typed retry trigger. Imported statically
// so the `instanceof` check below doesn't depend on Vite splitting
// this into a separate dynamic chunk (which would change the
// class identity and break the check).
import { GatewayBusyError } from '../../services/adapters/agent-server';
// onboarding (plan TBD) — shared "LLM not configured" detector + modal.
// v1.0.32 / plan 065 Δ20 — also classifies official-gateway failures.
import {
  resolveChatFailure,
  promptLlmSetup,
  extractGatewayErrorText,
} from '../../services/llm/llmSetupPrompt';

import { scheduleTask } from '../../services/skills/schedulingTools';
import { loadScheduledTasks } from '../../features/task-center/taskCenter.thunks';
import { store } from '../../store';
import { selectCurrentOrgId } from '../../store/slices/orgEditor.slice';
import type { HandlerContext } from '../services/intent-classifier';

// ponytail: v1.0.34 — render a Rust ISO-8601 nextRun string into a
// human-readable relative time. Used by the scheduleTask summary
// message so the user actually sees when their cron will fire
// (the previous code just printed "已记录到 knowledge/..." — no
// time, no signal of whether the cron expression was accepted).
function formatScheduledNextRun(iso: string): string {
  try {
    const target = new Date(iso).getTime();
    if (!Number.isFinite(target)) return iso;
    const deltaMs = target - Date.now();
    if (deltaMs <= 0) return `${iso}（已过期）`;
    const minutes = Math.floor(deltaMs / 60_000);
    if (minutes < 60) return `${iso}（${minutes} 分钟后）`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${iso}（${hours} 小时 ${minutes % 60} 分后）`;
    const days = Math.floor(hours / 24);
    return `${iso}（${days} 天 ${hours % 24} 小时后）`;
  } catch {
    return iso;
  }
}

/**
 * 排队中的一条消息（v1.0.27-pi bug 022 的消息队列）。
 *
 * ⭐ v1.0.33 / fix-40 —— 队列**按会话分桶**：
 * 修复前只有**一份**全局队列 ⇒ 队列自动排空时 `_runSendCycle` 用的是
 * 闭包里**当前**的 `activeSessionId` ⇒ **在 B 排队的消息会被发到 A**。
 */
interface PendingQueueItem {
  id: string;
  text: string;
  attachments?: CeoChatAttachment[];
  selectedSkillIds?: string[];
  /**
   * v1.0.27-pi bug 022 follow-up — per-turn runtime prefs (思考/授权/浏览器).
   */
  prefs?: ChatRuntimePrefs;
  createdAt: string;
}

/** 稳定引用 —— 「当前会话没有排队消息」时不要每次渲染都造新数组。 */
const EMPTY_PENDING_QUEUE: PendingQueueItem[] = [];

/**
 * `useCeoChat` 的可选回调 —— 语音播报层的接入点。
 *
 * ⭐ 为什么需要它：CEO 的正文是**流式**到达的（Pi SDK 的 `text_delta`），
 * 而播报层要「第一句生成完就合成、合成完就播」⇒ 必须拿到**未节流**的正文增量。
 * 界面的 `liveThrottle` 是给渲染用的（≤20 次/秒合并），不能拿来当数据源。
 */
export interface UseCeoChatOptions {
  /**
   * 正文增量（`text_delta`）。
   *
   * ⭐ 只转发**正文**：思考增量 / 工具调用 / 用量帧一律不播
   * （否则 CEO 会把「我正在读取文件」这种内部过程念出来）。
   */
  onStreamText?: (delta: string) => void;
  /** 回合结束（正常结束 / 出错 / 中止都会来）—— 播报层据此 flush 剩余文本。 */
  onStreamEnd?: () => void;
}

/**
 * Thin hook for text-only CEO chat interactions.
 * Used by CeoChat for the manual text input flow.
 */
export function useCeoChat(options: UseCeoChatOptions = {}) {
  const dispatch = useAppDispatch();
  // ⭐ 回调存 ref：回合开始时捕获的闭包不会读到旧回调。
  const onStreamTextRef = useRef(options.onStreamText);
  onStreamTextRef.current = options.onStreamText;
  const onStreamEndRef = useRef(options.onStreamEnd);
  onStreamEndRef.current = options.onStreamEnd;
  const messages = useAppSelector(selectCeoChatMessages);
  const activeSessionId = useAppSelector(selectActiveCeoSessionId);
  const employees = useAppSelector(selectAllEmployees);

  const modelState = useAppSelector((s) => s.model);

  const [isProcessing, setIsProcessing] = useState(false);
  // ⭐⭐⭐ v1.0.33 / fix-40 —— 回合记账**按会话分桶**。
  //
  // 修复前这里是三个「**所有 CEO 会话共用一份**」的 ref：
  //   ① 回合序号（`sendIdRef`）② 处理中标志（`processingRef`）③ 占位 id（`pendingIdRef`）
  // 而 `useCeoChat()` 在整个 CEO 界面**只有一个实例**（`ceo-chat.tsx` 里不接参数），
  // `activeSessionId` 来自 Redux（**切会话时变**）
  // ⇒ 别的会话发一轮就把本会话正在跑的回合判成「陈旧回合」
  // ⇒ 其 `finally` **整段跳过**清理 ⇒ 注册表条目永远 `isProcessing = true`
  // ⇒ 右栏「运行中」永不消失、停止按钮空转；占位 id 被别人清空 ⇒
  //   切回来认不出自己的 live 占位 ⇒ 「正在思考…」被画出来。
  //
  // ⇒ 现在全部收进 `turn-state.ts` 的**按会话**记账（纯函数，可单测）。
  const turnStateRef = useRef<SessionTurnState>(EMPTY_TURN_STATE);
  /**
   * ⭐ 当前会话 id 的**实时**镜像。
   *
   * 为什么需要它：回调（`finally` / `abort` / `sync`）里要读「**现在**」的会话，
   * 而闭包里捕获的是**回调创建时**的会话 ⇒ 那正是串味的另一半。
   */
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  // v1.0.27-pi bug 022 follow-up — the chat now supports a
  // **message queue** instead of a modal "steer/followUp" dialog.
  // Reference: Finder AI / similar — when a turn is in flight, the
  // user can type and send, and the new message is added to a
  // pending queue (with a small indicator above the input). The
  // queue auto-drains in order with `streamingBehavior: 'followUp'`
  // when the current turn settles; the user can also click
  // "立即发送" (steer) to interrupt the current turn and send
  // the next queued message right now, or click "×" to drop a
  // queued message.
  //
  // The default flow (queue + auto-drain = followUp) is the
  // reference product's "1 条排队中" badge UX. The steer/followUp
  // choice is implicit: send-while-idle = immediate; queue
  // auto-drain = followUp; 立即发送 = steer.
  // ⭐ v1.0.33 / fix-40 —— 队列**按会话分桶**（详见 `PendingQueueItem` 注释）。
  const [pendingQueueBySession, setPendingQueueBySession] = useState<
    Record<string, PendingQueueItem[]>
  >({});
  /**
   * v1.0.27-pi bug 022 follow-up — mirror `pendingQueue` into a
   * ref so the `_runSendCycle` finally-block drain reads the
   * LATEST queue snapshot. The captured `pendingQueue` in the
   * `_runSendCycle` closure is stale by the time the drain's
   * microtask runs (the component may have re-rendered +
   * enqueued new messages between cycle start and finally).
   *
   * We update the ref on every render AND also in every
   * imperative setPendingQueue call site, because React 18
   * batches state updates and the ref would otherwise lag
   * the state during the same tick. Without synchronous
   * updates, the cycle-2 finally would still see the
   * pre-steerNext queue (length 1) and re-fire the same head
   * → cycle 3.
   */
  // ⭐ v1.0.33 / fix-40 —— ref 也**按会话分桶**（key = sessionId）。
  const pendingQueueRef = useRef<Record<string, PendingQueueItem[]>>({});
  // Keep the ref in sync with the latest state on render.
  pendingQueueRef.current = pendingQueueBySession;
  /**
   * Imperative queue update — wraps `setPendingQueue` so the
   * ref is also updated synchronously, before React re-renders.
   * All `setPendingQueue` call sites in this file go through
   * this wrapper.
   *
   * Critical: the ref update happens OUTSIDE the
   * `setPendingQueue` updater, because React schedules the
   * updater to run later (when processing the state batch).
   * If we put `pendingQueueRef.current = next` inside the
   * updater, it would also be deferred — and the in-flight
   * `_runSendCycle` finally that runs synchronously after
   * `setPendingQueue` would still see the OLD ref.
   */
  const updatePendingQueue = useCallback(
    (sessionId: string, updater: (q: PendingQueueItem[]) => PendingQueueItem[]) => {
      // Compute the next value synchronously using the latest
      // known ref snapshot (the ref is updated on every render,
      // so it's the most up-to-date we have without waiting
      // for React to flush the state).
      const next = updater(pendingQueueRef.current[sessionId] ?? []);
      pendingQueueRef.current = {
        ...pendingQueueRef.current,
        [sessionId]: next,
      };
      // Now schedule the React state update. The next render
      // will sync the ref again, but the imperative write
      // above already covered any synchronous in-flight
      // `_runSendCycle` finally that runs before the render.
      setPendingQueueBySession(pendingQueueRef.current);
      return next;
    },
    [],
  );
  /**
   * Drop a specific queued entry. Public API for the queue
   * indicator's × button.
   */
  const removeFromQueue = useCallback(
    (id: string) => {
      // ⭐ v1.0.33 / fix-40 —— 只动**当前会话**的队列。
      const sid = activeSessionIdRef.current ?? '';
      updatePendingQueue(sid, (q) => q.filter((m) => m.id !== id));
    },
    [updatePendingQueue],
  );
  /**
   * ⭐ v1.0.33 / fix-40 —— **当前会话**的排队消息（UI 只显示当前会话的）。
   *
   * 修复前只有一份全局队列 ⇒ 在 B 排队的消息会跟着 A 的回合结束被排空，
   * 而排空用的是闭包里的 `activeSessionId` ⇒ **发到了 A**。
   */
  const pendingQueue =
    pendingQueueBySession[activeSessionId ?? ''] ?? EMPTY_PENDING_QUEUE;

  /**
   * ⭐⭐⭐ v1.0.33 / fix-40 —— 「这一轮在跑吗」的记账**全部按会话分桶**。
   *
   * 修复前这里是三个「**所有 CEO 会话共用一份**」的 ref：
   *   ① `sendIdRef`（回合序号）② `processingRef`（处理中标志）③ `pendingIdRef`（占位 id）
   *
   * 而 `useCeoChat()` 在整个 CEO 界面**只有一个实例**（`ceo-chat.tsx` 里不接参数），
   * `activeSessionId` 来自 Redux（**切会话时变**）
   * ⇒ 别的会话发一轮就把本会话正在跑的回合判成「陈旧回合」
   * ⇒ 其 `finally` **整段跳过**清理 ⇒ 注册表条目永远 `isProcessing = true`
   * ⇒ 右栏「运行中」永不消失、停止按钮空转；占位 id 被别人清空 ⇒
   *   切回来认不出自己的 live 占位 ⇒ 「正在思考…」被画出来。
   *   （用户 2026-10-28 19:34 截图实锤）
   *
   * ⇒ 现在统一走 `services/chat/turn-state.ts` 的**按会话**记账。
   */
  /**
   * v1.0.28 — `abortSessionRef` is removed. The actual `aborter`
   * lives in `chatTaskRegistry` (singleton, survives component
   * unmount). The hook still keeps a `pendingIdRef` for cycle
   * bookkeeping and the `pendingQueue` indicator; the registry
   * tracks the placeholder under moduleKey `'ceo'` keyed by the
   * CEO session id.
   *
   * Migration: the `onAbort` callback below still writes through
   * to the registry, and `abort()` (line ~620) reads from the
   * registry. The component-local ref is no longer needed.
   */

  // ponytail: v1.0.28-pi plan 20 stage 5 — local `liveSteps` state +
  // 3-second heartbeat useEffect + `pushLiveStep` deleted. The CEO
  // placeholder bubble's spinner is now driven entirely by
  // `<ChatBubble isLive={…} />` (set when `msg.content === ''` for
  // the in-flight placeholder id).
  //
  // ⚠️⚠️ Δ191 更正：这段原来接着写「The SDK-side execution trail
  // (thinking blocks / tool calls) flows through the unified `chatSession.slice`
  // reducers (pushThinkingDelta / pushToolCall) and renders via ChatBubble's
  // ThinkingFold + ToolCard」—— **那句话在下半句是真的，在上半句是假的**：
  //
  //   · `ToolCard` / `pushToolCall` 那半句**仍然成立**（工具调用确实到了）；
  //   · `ThinkingFold` / `pushThinkingDelta` 那半句**今天没有任何数据流到**：
  //     sidecar 的 `pi-runtime.ts:536` 确实产出 `{ type: 'thinking', text }`，
  //     但它在**两处边界**上被丢掉 ——
  //       ① `/api/events`（`agentRouter.onEvent` 的源）：`events.ts` /
  //          `pi-gateway.ts` 里 `thinking` **零命中** ⇒ 事件流不发它；
  //       ② `/api/llm/chat` 的 SSE 帧：`SseEvent` 只有
  //          `chat | usage | finish | error`（`llm-sse.ts:19`）。
  //     ⇒ `services/chat/processUserInput.ts:104` 的 `case 'thinking_delta'`
  //     与 `chatSession.slice::pushThinkingDelta` **目前是死代码**，
  //     `ceo-chat.tsx:886` 的 `thinkingBlocks` 恒为空数组。
  //
  //   换句话说：**「模型在思考」这件事在界面上完全不可见**（而 token 在烧）。
  //   把 thinking 接通属**跨面新功能**（sidecar 转发 + 帧协议 + 客户端回调 +
  //   UI 接线，且要重建 `bin/launcher.js`），且「该不该展示思考过程」是
  //   **产品决策** ⇒ 已登记，本轮不擅自实现。
  //   当前状态由守卫钉住（`thinkingHasNoConsumer.test.ts`）：谁哪天接通了，
  //   那条会红并要求回来重评这两段注释。
  //
  //   ⭐ 保留原句的前半（spinner 由 isLive 驱动）—— 那是另一回事，仍然为真。

  /**
   * v1.0.27-pi bug 022 follow-up — the actual send body. Extracted
   * from `send` so the public `send` can either:
   *   (a) call this directly when the chat is idle (no turn in
   *       flight), or
   *   (b) be invoked by the auto-drain logic in the finally block
   *       (when the previous turn finished and the queue had
   *       items), or
   *   (c) be invoked by `steerNext()` to fire the next queued
   *       message after a cancel.
   *
   * `streamingBehavior` is forwarded to LlmHandler → ceo-chat-service
   * → processUserInput → session.prompt. The public send path passes
   * undefined (no special behaviour); the queue's auto-drain passes
   * `'followUp'`; `steerNext` passes `'followUp'` (cancel first,
   * then send — if cancel is slow, the SDK queues safely).
   */
  const _runSendCycle = useCallback(
    async (
      text: string,
      attachments: CeoChatAttachment[] | undefined,
      selectedSkillIds: string[] | undefined,
      streamingBehavior: 'steer' | 'followUp' | undefined,
      prefs?: ChatRuntimePrefs,
      /**
       * ⭐ v1.0.33 / fix-40 —— 本回合**归属的会话**。
       *
       * 默认 = 当前会话；**队列自动排空**时传入「发起该回合的那个会话」
       * ⇒ 「在 B 排队的消息被发到 A」的病根被切断。
       */
      targetSessionId?: string,
    ) => {
      // ⭐⭐⭐ v1.0.33 / fix-40 —— 回合序号**按会话分桶**。
      //
      // 修复前是 `const mySendId = ++sendIdRef.current` —— `sendIdRef` 是
      // **所有 CEO 会话共用**的计数器 ⇒ 别的会话发一轮，本会话正在跑的
      // 回合在 `finally` 里就被判成「陈旧回合」⇒ **清理整段跳过**
      // ⇒ 该会话永远「运行中」（用户 2026-10-28 19:34 截图实锤）。
      //
      // ⇒ 现在 `beginTurn` 按 sessionId 递增，`isCurrentTurn` 也按 sessionId
      //   比对 ⇒ **别的会话开一轮，本会话依然是「当前回合」**。
      const cycleSessionId = targetSessionId ?? activeSessionId ?? '';
      // ⭐⭐ v1.0.36 / plan 145 —— 这一轮是不是落在「用户当前在看的那个会话」。
      //
      // ⚠️ 派工回报的**后台唤醒**会把回合发到**发起派工的那个会话**
      //   ⇒ 用户此刻可能在看别的会话 ⇒ 消息与占位必须**定向**写进那个会话。
      const isActiveTarget = !cycleSessionId || cycleSessionId === (activeSessionIdRef.current ?? '');
      const wasAlreadyProcessing = isTurnProcessing(turnStateRef.current, cycleSessionId);
      const { state: turnState0, token: myToken } = beginTurn(
        turnStateRef.current,
        cycleSessionId,
      );
      turnStateRef.current = turnState0;
      if (import.meta.env?.DEV) {
        console.log('[useCeoChat] send cycle start', {
          sessionId: cycleSessionId,
          seq: myToken.seq,
          textPreview: text.slice(0, 30),
          wasAlreadyProcessing,
          streamingBehavior: streamingBehavior ?? '-',
        });
      }
      if (cycleSessionId === (activeSessionIdRef.current ?? '')) {
        setIsProcessing(true);
      }

      // v1.0.10 round 6 — preExecuteInvocations removed. Pi's native
      // multi-turn tool loop now handles `@skill:` / `@mcp:` invocations
      // directly when the user prompt hits the session, so we no longer
      // need to execute them up-front in the renderer.
      let workingText = text;
      let preExecLines: string[] = [];

      // v2.16 — make sure a session exists before pushing the first
      // message. Without this, sending a message in a freshly-opened
      // app would orphan it (no session, just a stray messages array
      // that wouldn't survive a reload).
      if (!activeSessionId) {
        dispatch(createSession(undefined));
      }

      // Push the user message (with tool_result context prepended) and
      // any attachments. The pre-exec lines appear as a synthetic user
      // message so the CEO system prompt and downstream LLM see them.
      const messageForUi = preExecLines.length > 0
        ? preExecLines.join('\n') + '\n\n' + workingText
        : workingText;
      // ⭐⭐ v1.0.36 / plan 145 —— **定向写入**。
      //
      // ⚠️ 目标会话**可能不是**用户当前在看的那个（后台唤醒：派工回报落在
      //   发起派工的那个会话 ⇒ 用户此刻可能在看别的会话）
      // ⇒ 写进「当前会话」= 把别的会话的消息串到这里（plan 109 已踩过）。
      // ⭐⭐ v1.0.36 / plan 146 —— 「系统提示」标记（**唯一判定点**）。
      //   唤醒回流的消息（`buildWakePrompt` 产物）带这个前缀 ⇒ 渲染成
      //   **居中的系统细条**，不再冒充「用户说的话」（用户反馈 2026-11-23：
      //   「感觉员工重新发了一条指令让 CEO 执行」）。
      //   ⚠️ 判定放在**写入前**（而不是两个分支各判一次）⇒ 口径不会漂。
      const systemNotice = parseWakeNotice(messageForUi) ?? undefined;
      if (isActiveTarget) {
        dispatch(addUserMessage(messageForUi, attachments, undefined, systemNotice));
      } else {
        dispatch(
          addUserMessageToSession(cycleSessionId, messageForUi, attachments, systemNotice),
        );
      }

      const ceo = getCeoEmployee(employees);

      // ponytail: placeholder CEO message + live step subscription so the
      // chat panel shows progress via <ChatBubble isLive /> while the LLM
      // is mid-turn instead of a static "处理中…" bubble. The placeholder
      // id is what makes the bubble live — `updateCeoMessage` and
      // `setMessageStopped` both address messages by id, no step array
      // needed.
      const pendingId = `ceo-pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // ⭐ fix-40 —— 占位 id **按会话**登记（切回旧会话能认出自己的占位）。
      turnStateRef.current = setPendingId(turnStateRef.current, cycleSessionId, pendingId);
      if (isActiveTarget) {
        dispatch(addCeoMessage('', undefined, pendingId));
      } else {
        // ⭐⭐ v1.0.36 / plan 145 —— 占位也写进**目标会话**，
        //   且 `status:'thinking'`（渲染器 `isLivePlaceholder` 认这条判据 ——
        //   它认的是「id === 本地 pendingMessageId」**或**「status==='thinking'」，
        //   而非当前会话的本地 pendingMessageId 认不到别的会话的占位）。
        dispatch(addCeoMessageToSession(cycleSessionId, '', undefined, pendingId, 'thinking'));
      }

      // ⭐⭐⭐ v1.0.34 / plan 120 —— 本回合的**实时效果节流器**。
      //
      //   修复前：`onEvent` 每收到一帧就 `dispatch(applyLiveEvent(...))`
      //   ⇒ 一个 token 一次 store 写 ⇒ React 嵌套更新计数越过 50 ⇒ #185。
      //
      //   现在：增量进合并器（≤20 次/秒），**边界效果**（正文重开 / 思考收尾）
      //   仍然严格排在增量之后 ⇒ 最终状态与逐帧写法**完全相同**。
      const liveThrottle = createLiveEffectThrottle({
        dispatch: (effect) => {
          dispatch(applyLiveEvent({ id: pendingId, effect }));
        },
        // 用户点「停止」后不再往 store 写（与 catch 里的中止判定同源）。
        isAborted: () =>
          chatTaskRegistry.isPlaceholderCancelled(cycleSessionId, CEO_MODULE_KEY),
      });

      try {
        const context: HandlerContext & { preExecLines?: string[]; streamingBehavior?: 'steer' | 'followUp' } = {
        sessionId: cycleSessionId || undefined,
          // ⭐⭐⭐ v1.0.36 / plan 145 —— 回合发往**非当前会话**时，
          //   按**那个会话自己的绑定**解析工作目录（否则会在「当前应用」里干活）。
          preferSessionProject: !isActiveTarget,
          text: workingText || text,
          preExecLines,
          employees,
          messages: messages.slice(-20).map((m: { role: 'user' | 'ceo'; content: string }) => ({
            role: m.role === 'user' ? 'user' as const : 'assistant' as const,
            content: m.content,
          })),
          ceo: ceo ?? null,
          modelState,
          attachments,
          selectedSkillIds,
          // v1.0.27-pi follow-up — per-turn runtime prefs.
          thinkingLevel: prefs?.thinkingLevel,
          allowBrowser: prefs?.allowBrowser,
          allowComputerUse: prefs?.allowComputerUse,
          alwaysApprove: prefs?.alwaysApprove,
          // v1.0.27-pi bug 022 — only the queue-drain / steerNext
          // paths pass a streamingBehavior; the user-initiated
          // public `send` is always undefined (no special behaviour,
          // the SDK accepts it because the chat is idle).
          ...(streamingBehavior ? { streamingBehavior } : {}),
          // v1.0.32 — event-callback bag replaces the three
          // independent top-level fields (onAbort / onStep /
          // onExecEvent). The new subscription gate in
          // `processUserInput` is the union of these three — so
          // passing `onStep` as a no-op is no longer the
          // subscription's job, it's just a courtesy for legacy
          // label/status consumers. The IM path can now omit
          // `onStep` entirely if it only wants tool events.
          events: {
            onStep: (_label, _status) => {
              // no-op — see docblock above (liveSteps was deleted
              // in plan 20 stage 5; the unified chatSession.slice
              // feeds ChatBubble's timeline now).
            },
            onExecEvent: (evt) => {
              // v7.9.2.1 诊断 — log `toolCallId` alongside the tool
              // name (plan 039) so the pairing is debuggable.
              if (typeof window !== 'undefined' && (window as any).__v792Debug) {
                const tcId = (evt as { toolCallId?: string }).toolCallId;
                const name = (evt as { name?: string }).name;
                console.log('[v7.9.2-debug] useCeoChat onExecEvent', evt.kind, name, 'toolCallId=', tcId, 'pendingId=', pendingId);
              }
              if (evt.kind === 'tool_call') {
                // 2026-07-25 — bug 021: direct dispatch to ceoChat.slice.
                // agentRouter.sendEvent sends to module bus which does NOT echo
                // back, so pushToolCall was never reached.
                //
                // v1.0.29 (plan 040) — thread `toolCallId` through
                // so the slice can pair this call with the matching
                // `tool_result` deterministically. Without this,
                // concurrent `bash` + `bash` cross-pairs.
                dispatch(pushToolCall({
                  id: pendingId,
                  name: evt.name,
                  args: evt.args,
                  argsPreview: evt.argsPreview ?? (evt.args ? JSON.stringify(evt.args) : undefined),
                  toolCallId: evt.toolCallId,
                }));
              } else if (evt.kind === 'tool_result') {
                dispatch(pushToolResult({
                  id: pendingId,
                  name: evt.name,
                  content: typeof evt.content === 'string' ? evt.content : JSON.stringify(evt.content ?? ''),
                  isError: evt.isError,
                  // v1.0.29 (plan 040) — see `pushToolCall` above.
                  toolCallId: evt.toolCallId,
                }));
              }
            },
            /**
             * ⭐ v1.0.33 / fix-44 —— **原始事件出口**（`onEvent`）。
             *
             * ⚠️ 为什么以前不用它：`onStep` 被实现成 no-op、`onExecEvent`
             *   只覆盖工具事件 ⇒ **思考增量 / 正文增量**在实时路径上
             *   **没有落点** ⇒ 「模型在思考」在界面上完全不可见，
             *   而重载（`hydrateFromSidecar` 从 JSONL 重建）却能看到。
             *   ⇒ 用户看到的正是「执行期一片空白，重启后信息齐全」。
             *
             * ⭐ 为什么落在 `ceoChat.slice`（而不是 `chatSession.slice`）：
             *   后者受 `CLAWDAO_CHAT_UNIFIED=1` 开关控制，**默认关闭**
             *   ⇒ 在生产里没有消费者（写进去也没人渲染）。
             *   `ceoChat.slice` 才是 CEO 气泡现在的真相源（重载也写它）。
             */
            onEvent: (evt) => {
              // ⭐ 语音播报：正文增量**先**转发（不依赖下面的 `none` 早退 ——
              //   播报层要的是原始增量，不是界面投影）。
              //   只认 `text_delta`：思考增量 / 工具事件 / 用量帧一律不播。
              if (evt?.type === 'text_delta' && typeof evt.text === 'string') {
                onStreamTextRef.current?.(evt.text);
              }
              // ⭐ 规则住在纯函数里（`liveEventProjection`）⇒ hook 与守卫
              //   跑的是**同一份** ⇒ 「实时 = 重载」才可被断言（守卫 G3）。
              //
              // ⭐⭐⭐ v1.0.34 / plan 120 —— **不再逐帧 dispatch**：
              //   逐帧 ⇒ 每 token 一次 store 写 ⇒ React 嵌套更新越限 ⇒ #185
              //   （真机 2026-11-14 08:08:52，审计 `E3-19yvc1v`）。
              //   ⇒ 增量进合并器（≤20 次/秒），边界效果仍严格排在增量之后。
              const effect = projectLiveEvent(evt);
              if (effect.kind === 'none') return;
              liveThrottle.push(effect);
            },
            onTurnEnd: () => {
              // ⭐⭐⭐ v1.0.34 / plan 120 —— **服务端终态兜底**（第二条收敛通路）。
              //
              // 【真机】2026-11-14 09:44：回合在服务端**已经成功结束**
              //   （sidecar `promptEmployee returned success:true` @ 09:42:49），
              //   界面却一直停在「进行中 / 处理中…」。
              //
              // 【为什么】收敛**只**挂在「本地 promise settle」这一条通路上
              //   （`finally`）⇒ 那一次 IPC 一旦没落地（连接半开 / 进程被杀 /
              //   socket 悬空），就**没有任何**信号能把界面拉回来。
              //   ⭐ 而服务端**每回合结束都会发** `session.turn_end`
              //   （plan 081 的「回合终态必发」）⇒ 前端只是**收得到、不用**。
              //
              // 【现在】终态成为**第二条**通路（两条是「或」的关系）：
              //   本地 promise settle **或** 服务端终态，任一到达即收敛。
              //
              // ⚠️ 只在「本会话**仍在跑**」时收敛（否则重复事件会误清新一轮）。
              if (!isTurnProcessing(turnStateRef.current, cycleSessionId)) return;
              turnStateRef.current = markIdle(turnStateRef.current, cycleSessionId);
              turnStateRef.current = setPendingId(turnStateRef.current, cycleSessionId, null);
              chatTaskRegistry.endTurn(cycleSessionId, CEO_MODULE_KEY, pendingId);
              if (cycleSessionId === (activeSessionIdRef.current ?? '')) {
                setIsProcessing(false);
              }
            },
            onAbort: (abort) => {
              // v1.0.28 — register the runtime task with the registry
              // singleton. The CEO moduleKey is `CEO_MODULE_KEY` — the
              // session id comes from `activeSessionId` (the CEO chat
              // session id, distinct from SessionPanel session ids).
              //
              // ⭐⭐⭐ v1.0.34 / plan 120 —— `register()` → `beginTurn()`：
              //   `register()` 的语义是「**覆盖**」⇒ 新一轮进来时
              //   **调用上一轮的 aborter**（把上一轮中途杀掉）+
              //   **替换整个 placeholders map**。
              //   ⇒ 真机 2026-11-14 09:37 与 09:41 两轮**并发**落在
              //     同一个 CEO 会话 ⇒ 第二轮把第一轮**杀掉**，
              //     第一轮的占位被顶掉 ⇒ 那个气泡永远停在「正在思考」。
              //   ⇒ 改用 `beginTurn()`（**追加**：不杀任何在跑的轮），
              //     与员工路径（plan 105）保持一致。
              if (cycleSessionId) {
                chatTaskRegistry.beginTurn({
                  // ⭐ fix-40 —— 注册到**本回合的会话**，
                  // 与 `finally` 里的清理**同一把钥匙**。
                  sessionId: cycleSessionId,
                  moduleKey: CEO_MODULE_KEY,
                  msgId: pendingId,
                  aborter: abort,
                });
              }
            },
          },
        };

        // v1.0.27-pi bug 022 — defence-in-depth: if the SDK still
        // has an in-flight run when this call lands (cancel hadn't
        // finished, or steerNext fired before the cancel settled),
        // the server returns GatewayBusyError. Retry with the same
        // streamingBehavior so the SDK queues / interrupts
        // consistently. With the queue model in place this branch
        // only fires for race-condition edges.
        let result;
        try {
          result = await classifyIntent(text, context);
        } catch (err) {
          if (err instanceof GatewayBusyError) {
            console.warn('[useCeoChat] session still busy — retrying with same streamingBehavior');
            result = await classifyIntent(text, {
              ...context,
              // Re-issue with the same streamingBehavior the public
              // path chose (followUp for queue drain, undefined for
              // fresh send). The SDK's prompt() will then either
              // queue (followUp) or run normally (undefined).
              streamingBehavior: streamingBehavior ?? 'followUp',
            });
          } else {
            throw err;
          }
        }

        // ── Trust the LLM ─────────────────────────────────────────────
        // ⭐⭐ v1.0.33 / fix-39 —— 这里**不再**从 LLM 输出造任何 taskQueue 条目。
        //
        // CEO 派工的**唯一**机制是 sidecar 原生的 `dispatch_to_employee` 工具：
        //   模型在回合内调它 → sidecar 进程内派给员工 → 结果**同一回合内**回灌给 CEO
        //   ⇒ CEO 自己汇报，**不需要**前端再造一条「异步任务」。
        //
        // ⚠️ 历史上这里还有**第二套**机制（`<<tasks>>` 标签 → taskQueue），
        //   两套并行且互不知情 ⇒ 同一个任务被做两遍（真机：同一目标被派 12 次）。
        //   ⇒ fix-39 把那套退役，只留 sidecar 那条。
        const hasScheduledTasks = result.scheduledTasks && result.scheduledTasks.length > 0;

        // ⭐⭐⭐ v1.0.34 / plan 120 —— **先 flush 再覆盖正文**。
        //   `updateCeoMessage` 是**替换**正文 ⇒ 如果先替换、后 flush，
        //   那一小截待发增量会被**追加**到最终正文后面 ⇒ 界面出现乱码尾巴。
        //   ⇒ flush 必须发生在下面这次替换**之前**。
        liveThrottle.flush();

        // Finalize the placeholder: swap in the LLM's reply.
        if (result.reply) {
          dispatch(updateCeoMessage({ id: pendingId, content: result.reply }));
        } else {
          dispatch(updateCeoMessage({ id: pendingId, content: '（CEO 没有返回内容）' }));
        }

        // ponytail: v1.0.34 — every scheduledTask result (success OR failure)
        // is surfaced back to the user via a single summary message.
        // Previously only console.error logged the failure and the user
        // never saw it. Now we collect ok/error per task, then push a
        // human-readable summary that shows next_run for success and
        // the error message for failure.
        if (result.scheduledTasks && result.scheduledTasks.length > 0) {
          const orgId = selectCurrentOrgId(store.getState()) ?? 'default-org';
          const summaries: string[] = [];
          for (const st of result.scheduledTasks) {
            try {
              const task = await scheduleTask({
                name: st.name || st.content,
                content: st.content,
                triggerType: st.triggerType as 'once' | 'interval' | 'cron',
                triggerConfig: st.triggerConfig,
                orgId,
              });
              const nextRun = task.nextRun;
              if (nextRun) {
                summaries.push(
                  `✅ ${task.name}：下次执行 ${formatScheduledNextRun(nextRun)}`,
                );
              } else {
                // ponytail: scheduleTask returned successfully but
                // next_run is None — Rust calculate_next_run failed
                // silently. Treat as a failure so the user sees the
                // truth (the task will NEVER fire).
                summaries.push(
                  `⚠️ ${task.name}：已写入 DB 但未排期（trigger 表达式解析失败，任务不会触发）`,
                );
              }
            } catch (err: any) {
              const msg = String(err?.message ?? err);
              console.error('[useCeoChat] Failed to create scheduled task:', st.name, err);
              summaries.push(`❌ ${st.name || st.content}：创建失败 — ${msg}`);
            }
          }
          if (summaries.length > 0) {
            dispatch(addCeoMessage(summaries.join('\n')));
          }
          store.dispatch(loadScheduledTasks({}));
        }
      } catch (err: any) {
        // ⭐⭐⭐ v1.0.34 / plan 120 —— 失败路径同样**先 flush**：
        //   错误文案是**替换**正文 ⇒ 不 flush 会把待发增量丢掉（尾巴消失）。
        //   （中止时 `isAborted()` 为真 ⇒ flush 内部**不会**再写 store。）
        liveThrottle.flush();
        // ponytail: when the user clicks 停止, the underlying fetch
        // throws an AbortError. The multi-prong check covers the
        // various browser-side wrappers (DOMException, TypeError,
        // etc.) so the user sees "⏹ 已停止" / stoppedAt footnote,
        // not "处理失败: Fetch is aborted".
        //
        // v1.0.28 — the `abortSessionRef.current != null` check
        // moves to the registry: we look up whether the registry
        // has marked the CEO placeholder cancelled for this
        // session. The processingRef check stays because it's
        // cycle-counter bookkeeping (the hook-local guard for
        // out-of-order finally ordering).
        // ⚠️⚠️ plan 070 D2：这里曾经是 `String(err?.message ?? '')`。
        //   与 llm-handler 同一个病因、同一层：`gateway_prompt` 是
        //   `Result<String,String>`，Tauri 把 Err 序列化成**纯字符串**，
        //   字符串上没有 `.message` ⇒ 这里恒为 `''` ⇒ 落到
        //   `处理失败: 未知错误`，而真实原因（含**具体哪个模型**不存在）
        //   只存在于被丢掉的那段文本里。
        //   `extractGatewayErrorText` 是形态无关的读法（string / Error / 对象 / 嵌套）。
        const message = extractGatewayErrorText(err);
        const name = String((err as { name?: unknown })?.name ?? '');
        const registryAborted = cycleSessionId
          ? chatTaskRegistry.isPlaceholderCancelled(cycleSessionId, CEO_MODULE_KEY)
          : false;
        const wasAborted =
          (isTurnProcessing(turnStateRef.current, cycleSessionId) && (registryAborted)) ||
          err?.name === 'AbortError' ||
          err?.code === 'ABORT_ERR' ||
          err?.cause?.name === 'AbortError' ||
          /\babort(ed)?\b/i.test(message) ||
          /\babort(ed)?\b/i.test(name) ||
          (err?.name === 'TypeError' &&
            /\b(failed to fetch|networkerror|fetch is aborted)\b/i.test(message));
        if (import.meta.env?.DEV) {
          console.debug('[useCeoChat] catch fired', {
            name: err?.name, message, wasAborted, registryAborted,
          });
        }
        // Fresh install with no API key: replace the raw gateway error
        // with an actionable bubble + open the setup modal.
        // v1.0.32 / plan 065 Δ20 — quota / allowlist failures need the same
        // guided modal as a missing key, but with different copy.
        // Δ64：这里原来是一份**独立**判定，与 `SessionPanel` 那份不一致 ——
        //   `classifyGatewayError` 认不出来时兜底成 `'no-model'`，
        //   于是「网关 5xx（平台侧故障）」被说成「还没有可用的模型」，
        //   用户照着去配模型，一万次也不对（Δ47/Δ51 修过一次的谎报，在本界面复现）。
        //   现在两个界面都走 `resolveGatewayFailure` 这一处真相源。
        //
        // ⚠️ Δ177：归因取**保守向** `'other-provider'`，这是刻意的：
        //   能逃到本 catch 的错误**已经绕过** LLM 层的判定 ——
        //   `LlmHandler` 会把它自己那次调用里的失败吞成 `reply`，
        //   并按真实归因写过文案（见 llm-handler.ts）。
        //   也就是说这里**无从核实** provider 身份。在没核实的前提下
        //   声称「官方算力故障」，正是 Δ177 那个缺陷的形状 ⇒ 不能声称就不声称。
        //   代价：万一真有网关错误逃到这儿，文案退到中性措辞；
        //   反向的代价（把第三方的账单问题说成算力问题）是**真实发生**的，取后者不划算。
        let failureText = `处理失败: ${message || '未知错误'}`;
        if (!wasAborted) {
          const failure = resolveChatFailure(message, 'other-provider');
          if (failure.isGuided) promptLlmSetup({ reason: failure.reason });
          failureText = failure.copy;
        }
        if (wasAborted && pendingId) {
          dispatch(
            setMessageStopped({
              id: pendingId,
              stoppedAt: new Date().toISOString(),
            })
          );
        } else if (pendingId) {
          // ponytail: v1.0.32 — error/abort paths used to dispatch
          // `addCeoMessage(<text>)` (no explicit id), which
          // pushed a brand-new bubble and left the placeholder
          // empty. The user reported the symptom as "the last
          // execution result is lost" — a successful turn swaps the
          // placeholder content via `updateCeoMessage`, but an error
          // / abort leaves a blank bubble sitting above a duplicate
          // error/stop message. Now we patch the placeholder's
          // content + flip status to 'failed' so the same bubble
          // becomes the error surface. `findMessageAcrossSessions`
          // (in the slice) handles the case where the user already
          // switched active session mid-turn.
          dispatch(
            updateCeoMessage({
              id: pendingId,
              content: wasAborted
                ? `⏹ 已停止 — ${message || '用户取消'}`
                : failureText,
              status: 'failed',
            }),
          );
        } else {
          // Fallback: placeholder was never created (very early
          // failure). Append a new bubble so the user still sees
          // something — better than a silent empty turn.
          dispatch(
            addCeoMessage(failureText)
          );
        }
      } finally {
        // ⭐ 语音播报：回合结束 ⇒ 让播报层把还没成句的尾部 flush 掉。
        //   放在最前面、**不受下面「是否本会话当前回合」的门控** ——
        //   播报层关心的是「这一轮的文字流停了」，不是回合记账。
        //   （被用户打断时播报层已自行 stop ⇒ 它会忽略这次 flush。）
        onStreamEndRef.current?.();

        // ⭐⭐⭐ v1.0.33 / fix-40 —— 只在「**本会话**的当前回合」时收尾。
        //
        // ⚠️⚠️⚠️ 这是用户 2026-10-28 19:34 截图那个 bug 的**根因行**：
        //   修复前是 `mySendId === sendIdRef.current`，而 `sendIdRef` 是
        //   **所有 CEO 会话共用**的计数器 ⇒ **别的会话发一轮，本会话正在跑
        //   的回合就被判成「陈旧回合」⇒ 下面这一整段清理被跳过**
        //   ⇒ 注册表条目永远停在 `isProcessing = true`
        //   ⇒ 右栏「运行中」永不消失、停止按钮调用的是一个**已结束**回合的
        //      aborter ⇒ **点了完全空转**（用户原话「无法停止」）。
        //
        //   真机时间线（侧写 `~/.clawdao/logs/agent-server.log`）：
        //     17:28:18  POST …/ceo-1793157507749-5/prompt   ← 会话 A
        //     17:31:10  POST …/ceo-1793159080584-7/prompt   ← 会话 B（A 还在跑）
        //     17:33:10  A 的回合服务端**成功返回** ⇒ 但前端再也没清过 A
        //     19:34      界面仍然把 A 标成「运行中」+「正在思考…」  ← 截图
        //
        // ⇒ 现在**按会话**比对：别的会话开一轮，本会话依然是「当前回合」。
        //
        // ⭐⭐⭐ v1.0.33 / fix-42 —— **收尾不再被这个守卫整段门控**，
        // 改成「**按本轮自己的占位 id**精确清理」。
        //
        // ⚠️⚠️⚠️ **为什么**（真机 2026-10-29 10:00~10:25，同一个病的新形态）：
        // 守卫为假 ⇒ **整段清理被跳过** ⇒ 本地 `processing` 标志与 `pendingId`
        // 永远停在「在跑」⇒ 界面永远「运行中 / 处理中 / 正在梳理思路」。
        //
        // ⚠️⚠️ **为什么守卫会为假**（本轮取证）：同一个会话上「排队进来的第二轮」
        //   （`streamingBehavior:'followUp'`）会先 `beginTurn` 把序号顶掉；
        //   而那一轮因为会话被中止**永远不 resolve** ⇒ 它的 `finally` 永不执行
        //   ⇒ **两轮都没收尾** ⇒ 僵尸状态。
        //
        // ⇒ 现在：
        //   ① 本地标志/占位 id —— **只有当 pendingId 还是本轮那个**才清
        //      （新一轮接管了 ⇒ 轮不到我们清）；
        //   ② 注册表占位 —— 只删**本轮那个 msgId**（新一轮的占位不受影响）。
        //   ⇒ 既不会误清新一轮，也不会把自己的留在那儿。
        //
        // ⚠️ **队列排空仍然由 `isCurrentTurn` 门控** —— 那才是「当前回合」的语义
        //   （只有当前回合才有权把队列发出去）。
        const ownsPending = getPendingId(turnStateRef.current, cycleSessionId) === pendingId;
        if (ownsPending) {
          turnStateRef.current = markIdle(turnStateRef.current, cycleSessionId);
          turnStateRef.current = setPendingId(turnStateRef.current, cycleSessionId, null);
          // ⭐ 当前会话的「处理中…」必须跟着**本会话**的状态走。
          if (cycleSessionId === (activeSessionIdRef.current ?? '')) {
            setIsProcessing(false);
          }
        }
        // v1.0.28 — drop the CEO placeholder from the registry
        // so the next cycle starts clean. ⭐ fix-40：收敛成注册表的
        // `endModule()` **一次调用**（清占位 + 「再无占位就结束条目」
        // 原子完成）⇒ 杜绝「清了一半」留下 `isProcessing = true` 的僵尸条目。
        // ⭐⭐ fix-42：**带 msgId** ⇒ 只删**本轮那个**占位（不动新一轮的）。
        // ⭐⭐⭐ v1.0.34 / plan 120 —— 改用 `endTurn()`：
        //   它会**连同本轮的中止句柄一起摘掉**（`endModule` 只清占位）
        //   ⇒ 并发两轮时不会留下「上轮的陈旧 aborter」。
        if (cycleSessionId && pendingId) {
          chatTaskRegistry.endTurn(cycleSessionId, CEO_MODULE_KEY, pendingId);
        }
        // ⭐⭐ v1.0.36 / plan 145 —— 「有回合刚结算」的信号。
        //
        // ⚠️ 为什么需要：派工回报在会话**忙碌**期间到达时，唤醒要**延后**到
        //   它闲下来 ⇒ 而「**非当前会话**」空闲的那一刻**不会**让本 hook
        //   重渲染（`isProcessing` 只跟踪当前会话）⇒ 那次唤醒会永远错过
        //   ⇒ 回报永远躺在 pending 里（真机 2026-11-23 的第二种形态）。
        // ⇒ 每有一轮结算就 +1 ⇒ 唤醒复查重跑 ⇒ 补上那次延后的唤醒。
        setSettledTick((n) => n + 1);
        // ⭐⭐⭐ v1.0.34 / plan 120 —— 收尾：停掉节流器的定时器。
        //   （增量内容在 try 的成功分支 / catch 的开头已经 flush 过 ——
        //   必须在 `updateCeoMessage` 覆盖正文**之前** flush，
        //   否则尾巴会被追加到最终正文后面。）
        liveThrottle.dispose();

        if (isCurrentTurn(turnStateRef.current, myToken)) {
          // v1.0.27-pi bug 022 follow-up — auto-drain the queue.
          // When the current turn finishes AND the queue is
          // non-empty, fire the next queued message with
          // `streamingBehavior: 'followUp'`. The microtask delay
          // lets React render the placeholder update before the
          // next cycle's placeholder appears, avoiding a one-frame
          // flicker.
          //
          // Read the queue from `pendingQueueRef` (always the
          // latest snapshot) instead of the captured `pendingQueue`
          // in the closure (stale — captured at cycle-start time).
          // The user may have enqueued more messages between cycle
          // start and finally; the drain must see all of them.
          //
          // ⭐ fix-40：读的是**本会话**的队列 ⇒ 别的会话排的消息
          //   不会被这一轮带走。
          const liveQueue = pendingQueueRef.current[cycleSessionId] ?? [];
          if (liveQueue.length > 0) {
            const next = liveQueue[0];
            // Imperative queue update — the ref is synced
            // synchronously so any in-flight cycle whose
            // finally runs before React re-renders sees the
            // updated queue.
            updatePendingQueue(cycleSessionId, (q) => q.slice(1));
            Promise.resolve().then(() => {
              // Only fire if no new user-initiated send raced in
              // between the finally and the microtask. (The user
              // clicked send during the await — that send is now
              // the current cycle, so its finally will own the
              // drain.)
              if (isCurrentTurn(turnStateRef.current, myToken)) {
                void _runSendCycle(
                  next.text,
                  next.attachments,
                  next.selectedSkillIds,
                  'followUp',
                  next.prefs,
                  // ⭐ fix-40 —— 排空的消息发回**它被排入的那个会话**。
                  cycleSessionId,
                );
              }
            });
          }
        } else {
          // ⭐⭐⭐ fix-42 —— 陈旧回合（本会话已经开了新一轮）：
          //   **本轮该清的已经在上面清掉了**（按占位 id 精确清理）⇒
          //   这里只剩「排空队列」这一件事不归我们管（那是当前回合的权限）。
          //
          // ⚠️ 旧实现是「守卫为假 ⇒ 整段清理都跳过」⇒ 僵尸状态
          //   （真机 2026-10-29：界面永远「运行中」，后台早就停了）。
        }
      }
    },
    // ⭐ fix-40 —— 队列改成按会话分桶后，函数体只读 `pendingQueueRef`
    //   ⇒ 不再依赖 `pendingQueue` state ⇒ 去掉这个依赖（避免每次排队都重建回调）。
    [messages, employees, modelState, dispatch, activeSessionId],
  );

  /**
   * v1.0.27-pi bug 022 follow-up — public send. If a turn is
   * already in flight, the message goes to the queue (not a new
   * send cycle). The queue auto-drains when the current turn
   * finishes. If the chat is idle, runs a new send cycle directly.
   */
  const send = useCallback(
    async (
      text: string,
      attachments?: CeoChatAttachment[],
      selectedSkillIds?: string[],
      prefs?: ChatRuntimePrefs,
    ) => {
      if (!text.trim()) return;

      // ⭐ v1.0.33 / fix-40 —— 「这个会话在跑吗」**按会话**判断。
      //
      // ⚠️⚠️ 修复前是 `processingRef.current`（**所有会话共用**的标志）⇒
      //   A 的回合在跑时，用户在 B 里发消息会被**排队**（其实 B 根本没在跑），
      //   而排空时又用闭包里的 `activeSessionId` ⇒ **B 的消息被发到 A**。
      // ⇒ 现在：只有**本会话**在跑才排队；侧写 `_activePrompts` 是
      //   **按 sessionKey** 的 ⇒ 不同会话的回合**可以并发**（真机实证：
      //   2026-10-28 17:28~17:33 两个 CEO 会话的回合真的在并行跑）。
      const sid = activeSessionId ?? '';
      // ⭐ v1.0.34 / plan 112 —— 用户**手动发言** ⇒ 自动续跑链深清零
      //   （人的介入 = 新的一轮授权 ⇒ 不再受「连续自动续跑 N 次」的限制）。
      //   ⚠️ 自动续跑走的是 `_runSendCycle`（不经过 `send`）⇒ 不会自清零。
      if (sid) dispatch(userTurnSpoke({ sessionId: sid }));
      const sessionRunning =
        isTurnProcessing(turnStateRef.current, sid) ||
        chatTaskRegistry.hasLivePlaceholder(sid, CEO_MODULE_KEY);

      if (sessionRunning) {
        // Queue the message. The indicator above the input shows
        // it; the user can click 立即发送 (steer) or × to manage
        // it. When the current turn finishes, the queue's
        // finally-block drain fires it with followUp.
        const entry: PendingQueueItem = {
          id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          text,
          attachments,
          selectedSkillIds,
          prefs,
          createdAt: new Date().toISOString(),
        };
        updatePendingQueue(sid, (q) => [...q, entry]);
        if (import.meta.env?.DEV) {
          console.log('[useCeoChat] send → queued', {
            entryId: entry.id,
            sessionId: sid,
            queueSize: (pendingQueueRef.current[sid] ?? []).length,
            textPreview: text.slice(0, 30),
          });
        }
        return;
      }

      // Chat is idle — start a fresh send cycle directly.
      await _runSendCycle(text, attachments, selectedSkillIds, undefined, prefs, sid);
    },
    [activeSessionId, _runSendCycle],
  );

  // ────────────────────────────────────────────────────────────────────
  // ⭐⭐⭐ v1.0.34 / plan 112 —— **派工回报 ⇒ 自动续跑**
  //
  // ## 现场（2026-11-12 真机取证）
  //
  // 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派了两次工，两次员工会话
  // 都「执行了很长时间也没有结果」。取证 `~/ClawDao/sessions/ceo/ceo-1794450275323-10.jsonl`：
  //
  // | 时刻(CST) | 事件 |
  // |---|---|
  // | 11:23:20 | CEO 派工给 Jobs（异步派工，工具**立刻返回**） |
  // | 11:24:01 | **CEO 回合结束**（「已派工…他正在执行」） |
  // | 12:22:24 | 派工回报**写进 CEO 会话**（红色气泡） |
  // | **12:22→17:28** | ⛔ **老板页静止 5 小时 4 分钟** |
  // | 17:28:18 | 用户手动发消息 ⇒ CEO 才醒过来（读到 12:22 的**陈旧**回报） |
  //
  // ## 根因
  //
  // 派工回报**只写气泡，从不唤醒回合** ⇒ CEO 回合在派工那一刻就结束了
  // ⇒ 回报到了也没人接 ⇒ 用户只能靠手动戳。
  //
  // ## 修法
  //
  // 回报到达 ⇒ 登记成「待唤醒」⇒ **这里**在会话空闲时发起一轮续跑
  // ⇒ CEO 自己看到回报、决定重派 / 接手 / 收尾。
  //
  // ## ⭐⭐⭐ v1.0.36 / plan 145 —— 唤醒**按会话**，不按「当前会话」
  //
  // 真机 2026-11-23（用户原话）：「当派工返回信息的时候，**一定要手动点击那个
  // session 会话**，才能看到派工返回唤醒的 CEO 开始执行，而不是在后台执行」。
  //
  // 取证（CEO 会话 JSONL 的唤醒时刻 vs 回报时刻）：
  //
  // | 会话 | 回报到达 | 唤醒 | 延迟 |
  // |---|---|---|---|
  // | …-1795428185964-8 | 10:03:54.047 | 10:04:13.059 | 19 s |
  // | …-1795425882848-4 | 10:03:24.235 | 10:03:44.439 | 20 s |
  //
  // ⚠️ 真·自动唤醒是**毫秒级** ⇒ 这十几秒是**人点会话**的延迟
  // ⇒ 「手动点一下」不是触发条件，而是唤醒的**唯一入口**。
  //
  // ⇒ 病根：待唤醒的回报**按会话存**，读侧却**只读当前会话**
  // ⇒ 现在：**遍历全部会话**，每条按**它自己的会话**判空闲 / 链深 / 落点。
  // ────────────────────────────────────────────────────────────────────

  /**
   * ⭐ v1.0.36 / plan 145 —— **全部**会话的待唤醒回报（按会话 id 索引）。
   *
   * ⚠️ 引用必须**稳定**（否则 `useSelector` 每次渲染都返回新对象 ⇒ 无限重渲染）
   * ⇒ 选的是 store 里的**那张表**本身，数组用 `useMemo` 派生。
   */
  const pendingWakeBySession = useAppSelector(selectPendingDispatchReportsBySession);
  /** 每个会话已经连续自动续跑了几次（链深；按会话）。 */
  const autoWakeChainBySession = useAppSelector(selectAutoWakeChainBySession);

  const pendingWakeReports = useMemo(
    () => Object.values(pendingWakeBySession),
    [pendingWakeBySession],
  );

  /**
   * ⭐ v1.0.36 / plan 145 —— 「有回合刚结算」的**信号**。
   *
   * 为什么需要：回报在会话**忙碌**期间到达时，唤醒必须**延后**到它闲下来
   * ⇒ 而「非当前会话」空闲的那一刻**不会**让本 hook 重渲染
   * （`isProcessing` 只跟踪当前会话）⇒ 唤醒会永远错过。
   * ⇒ 每有一轮结算就 +1 ⇒ 唤醒复查重跑 ⇒ 补上那次延后的唤醒。
   */
  const [settledTick, setSettledTick] = useState(0);

  useEffect(() => {
    // ⭐⭐ v1.0.36 / plan 145 —— 判据是**纯函数**（`planAutoWakeTargets`）
    //   ⇒ 「哪些会话该被唤醒」这件事本身**可单测、可变异**
    //   （守卫见 `plan145-background-wake.test.ts` G9）。
    // ⭐ 「这个会话在跑吗」与 `send` **同源**（fix-38 的教训：「在跑吗」必须
    //   只有一份真相源）—— 且**按会话**判（fix-40 / plan 145）。
    const targets = planAutoWakeTargets(pendingWakeReports, {
      isSessionBusy: (sid) =>
        isTurnProcessing(turnStateRef.current, sid) ||
        chatTaskRegistry.hasLivePlaceholder(sid, CEO_MODULE_KEY),
      chainDepthOf: (sid) => autoWakeChainBySession[sid] ?? 0,
    });
    for (const { sessionId: sid, notice, decision } of targets) {
      if (!decision.wake) {
        if (import.meta.env?.DEV) {
          console.log('[useCeoChat] auto-wake skipped', {
            sessionId: sid,
            reason: decision.reason,
            chainDepth: autoWakeChainBySession[sid] ?? 0,
          });
        }
        continue;
      }
      // ⭐ 先「消费」再发 ⇒ 避免 effect 重跑时重复唤醒（幂等）。
      dispatch(dispatchReportConsumed({ sessionId: sid }));
      dispatch(autoWakeStarted({ sessionId: sid }));
      // ⭐⭐ v1.0.36 / plan 145 —— **定向**到那个会话（用户不必在看它）。
      void _runSendCycle(
        buildWakePrompt(notice),
        undefined,
        undefined,
        undefined,
        undefined,
        sid,
      );
    }
    // `settledTick` 在依赖里 ⇒ 「回报在忙碌期间到达」也能被补唤醒
    // （否则会永远躺在 pending 里 —— 真机：用户切到别的会话时最容易踩）。
  }, [
    pendingWakeReports,
    autoWakeChainBySession,
    settledTick,
    isProcessing,
    dispatch,
    _runSendCycle,
  ]);

  /**
   * v1.0.27-pi bug 022 follow-up — "立即发送" (steer). The user
   * wants the next queued message sent NOW instead of waiting
   * for the current turn to finish. We:
   *   1. Abort the current turn (so the session is freed).
   *   2. Pop the head of the queue.
   *   3. Schedule a microtask to start the next cycle after the
   *      abort settles. If the cancel hasn't finished by the
   *      time the new cycle's first POST lands, the SDK will
   *      queue it via the streamingBehavior='followUp' retry
   *      path (GatewayBusyError → retry with followUp).
   */
  const steerNext = useCallback(async () => {
    // ⭐ v1.0.33 / fix-40 —— 只操作**当前会话**的队列。
    const sid = activeSessionIdRef.current ?? '';
    const liveQueue = pendingQueueRef.current[sid] ?? [];
    if (liveQueue.length === 0) return;
    // Pop the head before kicking off the cancel so the
    // indicator updates immediately. We use updatePendingQueue
    // (sync ref update) so the in-flight cycle's finally that
    // runs before React re-renders sees the post-pop queue.
    const next = liveQueue[0];
    updatePendingQueue(sid, (q) => q.slice(1));
    // Abort the current turn (fire-and-forget — the FE's
    // `useCeoChat.abort()` waits up to 15s on the server's
    // `/api/cancel`).
    //
    // v1.0.28 — call into the registry instead of the
    // component-local ref. The registry's `abort()` is a
    // singleton handle — it works regardless of which mount
    // owns the cycle that registered the task.
    if (activeSessionId) {
      chatTaskRegistry.abort(activeSessionId);
    }
    // Schedule the next cycle. Use a microtask so the
    // pop-queue's React render lands first; the new cycle's
    // then-empty input + new placeholder won't flicker.
    //
    // v1.0.27-pi bug 022 follow-up — use `streamingBehavior:
    // 'steer'` (not `'followUp'`) so the SDK delivers the new
    // message *after the current turn's tool calls finish, but
    // before the next LLM call*. Combined with the
    // server-side `entry.session.abortBash()` (called inside
    // the `abort` callback registered via
    // `registerActivePrompt`), this:
    //   1. Kills the running bash subprocess instantly.
    //   2. Signals the LLM to stop generating.
    //   3. Lets the SDK's `_runAgentPrompt` finally run, so
    //      `_isAgentRunActive` flips to false and
    //      `waitForIdle()` resolves.
    //   4. The new prompt (with `streamingBehavior: 'steer'`)
    //      is then delivered BEFORE the next LLM call, so the
    //      user gets a response quickly without waiting for a
    //      full empty-loop idle.
    Promise.resolve().then(() => {
      void _runSendCycle(
        next.text,
        next.attachments,
        next.selectedSkillIds,
        'steer',
        next.prefs,
        // ⭐ v1.0.33 / fix-40 —— 显式指定**当前会话**：
        // 排空的消息必须发回它被排入的那个会话。
        sid,
      );
    });
  }, [activeSessionId, _runSendCycle]);

  const clear = useCallback(() => {
    dispatch(clearMessages());
  }, [dispatch]);

  /**
   * v1.0.28 — stop-button handler. Delegates to the
   * `chatTaskRegistry` singleton. The previous version read from
   * a component-local `abortSessionRef` which was lost when the
   * user navigated away from the CEO chat surface — the symptom
   * was "stop 按钮不生效" if the panel remounted between send and
   * click.
   *
   * The registry holds the live `aborter` (the function
   * `processUserInput` registered via `onAbort`); calling
   * `chatTaskRegistry.abort(activeSessionId)` invokes it. The
   * `processingRef` gate stays because it's the cycle-counter
   * guard (mash-click between turns must not cancel an
   * unrelated turn).
   *
   * ⭐⭐ v1.0.33 / fix-32 W4 —— 三处修改（用户实测：「关闭按钮无响应」）：
   *
   * ① **闸门不再单点依赖 `processingRef`**。
   *    那个 ref 只在「本 cycle 开始 / 结束」被写，而下面的挂载 effect
   *    （依赖只有 `[activeSessionId]`）会**用注册表把它写死成 false** ——
   *    若该 effect 早于 `onAbort` 注册跑过（注册发生在
   *    `processUserInput` 里、创建会话之后），此后 effect 不再重跑
   *    ⇒ 整个回合 `abort()` 都直接 `return`
   *    ⇒ **点停止完全空转**（这正是「按钮无响应」的最可能根因）。
   *    ⇒ 现在：**注册表里有 entry**（= 真的有在跑的回合）就允许停。
   *
   * ② **即时反馈**：点下去**立刻**把气泡标成「正在停止…」。
   *    修复前唯一的可见变化要等 `gateway_prompt` 的 IPC 调用 settle
   *    （可能几十秒到几分钟）⇒ 用户看到的就是「按了没反应」。
   *
   * ③ **如实回传**：拿到 sidecar 的 `cancelled` 之后才给确定结论
   *    （已停 / 本来就没在跑 / 请求没送达）⇒ 回答用户那句
   *    「不知道后台是否真的停止了」。
   */
  const abort = useCallback(() => {
    if (!activeSessionId) return;
    // ⭐ ① 闸门：**两边任一**说有在跑就允许停（判据在 `stopGate.ts`，纯函数可单测）。
    const entry = chatTaskRegistry.getEntry(activeSessionId);
    if (!canAbortTask({ localProcessing: isTurnProcessing(turnStateRef.current, activeSessionId ?? ''), hasRegistryEntry: Boolean(entry) })) {
      return;
    }
    const msgId = getPendingId(turnStateRef.current, activeSessionId ?? '');
    const stoppedAt = new Date().toISOString();
    // ⭐ ② 即时反馈：先说「正在停止…」（不是谎报：后台还没回话）。
    if (msgId) {
      dispatch(setMessageStopped({ id: msgId, stoppedAt, note: STOP_NOTE_STOPPING }));
    }
    // ⭐⭐⭐ fix-42 —— **本地状态必须收敛**（后台回话是「不知道」也要收敛）。
    //
    // ⚠️⚠️⚠️ 真机 2026-10-29 10:25:01（用户截图）：
    // 界面一直「运行中 / 处理中 / 正在梳理思路」，而后台 **10:16:09 就停了**
    // （侧写 `active_session_state` 0 行、日志无新活动）⇒ 用户第二次点停止
    // 还收到「⚠️ 停止请求未送达（后台可能仍在运行）」—— **纯前端残留**。
    //
    // ⇒ 用户点了停止 ⇒ **界面必须立刻不再显示「运行中」**。
    //   （后台到底停没停，交给下面的三档文案如实说 —— 不许用「界面还亮着」
    //    来暗示「后台还在跑」。）
    //
    // ⚠️ 顺序：**先调 `registry.abort()`**（它会**同步**调用 aborter ⇒
    //   取消请求已经发出去了），**再**收敛本地状态。
    const outcome = chatTaskRegistry.abort(activeSessionId);
    chatTaskRegistry.settle(activeSessionId);
    turnStateRef.current = markIdle(turnStateRef.current, activeSessionId);
    turnStateRef.current = setPendingId(turnStateRef.current, activeSessionId, null);
    setIsProcessing(false);
    // ⭐ ③ 等后台回话再给确定结论。
    void outcome.then((result) => {
      if (!msgId) return;
      const cancelled = (result as { cancelled?: boolean | null } | undefined)?.cancelled;
      if (cancelled === true) {
        dispatch(setMessageStopped({ id: msgId, stoppedAt, note: null }));
      } else if (cancelled === false) {
        dispatch(setMessageStopped({ id: msgId, stoppedAt, note: STOP_NOTE_NOT_RUNNING }));
      } else {
        dispatch(setMessageStopped({ id: msgId, stoppedAt, note: STOP_NOTE_UNCONFIRMED }));
      }
    });
  }, [activeSessionId, dispatch]);

  /**
   * v1.0.29 (plan 045) — restore in-flight task state on mount.
   *
   * Before plan 045, the `isProcessing` / `pendingMessageId` lived in
   * `useState` / `useRef` keyed to this component. When the user
   * navigated away (BossPage unmount), the state was GC'd; coming
   * back, the panel showed "idle" even though the sidecar was
   * still streaming.
   *
   * `chatTaskRegistry` is a process-wide singleton — its
   * `isProcessing(activeSessionId)` returns the authoritative
   * "is there an in-flight task" answer. On mount (or when the
   * user switches to a different CEO session), we mirror that
   * state into the local ref / useState so the input bar's stop
   * button + the live-bubble placeholder id reappear.
   *
   * The actual events keep flowing through `services/agent-events.ts`'s
   * per-topic EventSource singleton (the W1 change), so a restored
   * `isProcessing=true` is correct as long as the registry is the
   * single source of truth — which is the same invariant
   * SessionPanel already relies on.
   *
   * ⭐⭐ v1.0.33 / fix-38 —— **订阅式同步**（原来只在 `activeSessionId`
   *   变化时同步**一次**）。
   *
   * ⚠️⚠️ 一次性的同步必然漏掉「回合在本组件存活期间结束」这件事：
   *   effect 的依赖只有 `[activeSessionId]` ⇒ 回合结束时它**不会重跑**
   *   ⇒ `setIsProcessing(false)` 只在 `_runSendCycle` 的 `finally` 里
   *   （且**只在 `mySendId === sendIdRef.current` 那一支**）执行。
   *   ⇒ 用户在上一轮还在跑时就发了新问题 ⇒ 旧轮的 `finally` 走 else 分支
   *   （什么也不清）⇒ 若新轮的中途状态判定有任何偏差，
   *   **「正在思考…」就会永远挂着**（用户 2026-10-28 截图实锤：
   *   委派结果都回来了还显示「思考中」）。
   *
   * ⇒ 现在：**订阅注册表**，注册表一变就重新同步 ⇒ 状态**必然收敛**。
   *   （注册表 `finish()` 时会 notify 订阅者 ⇒ 这里能收到。）
   */
  useEffect(() => {
    // ⭐⭐ v1.0.33 / fix-40 —— 切换会话**不再**重置任何全局状态。
    //
    // ⚠️⚠️ 修复前这里是三行「抹平」：
    //   processingRef.current = false; setIsProcessing(false); pendingIdRef.current = null;
    // 那三个 ref 是**所有会话共用**的 ⇒ 用户在 A 的回合还在跑时切到 B，
    // 这几行会把 A 的「在跑」标志**抹掉** ⇒ A 结束时判定全乱。
    // ⇒ 现在记账按会话分桶 ⇒ 切会话只需**重新读一次**本会话的状态。
    if (!activeSessionId) {
      setIsProcessing(false);
      return;
    }
    // ⭐ 同步一次 + **订阅**注册表（fix-38）。
    //
    // ⚠️ 为什么用 `subscribeAll` 而不是 `subscribe(sessionId, …)`：
    //   `subscribe` 在「订阅那一刻没有 entry」时返回一个 **noop**
    //   （`chatTaskRegistry.ts` 的注释写明了）⇒ 空闲时挂载 ⇒ 永远收不到通知
    //   ⇒ 「后来开始了个回合」这个事实就传不进来。
    //   `subscribeAll` 是**全局**订阅 ⇒ 任何会话的回合生命周期变化都会通知
    //   ⇒ 这里重新读一次「我这个会话是不是在跑」⇒ 状态**必然收敛**。
    const sync = () => {
      // ⭐⭐ 「在跑吗」的**唯一判据** = 「这个会话有没有活着的 CEO 占位」。
      //
      // ⭐ fix-40：判据换成 `hasLivePlaceholder(...)` —— **与右栏徽章
      //   （`right-panel.tsx`）同源**。fix-38 的教训：
      //   「同一份真相源被漏掉一处」⇒ 两处显示不一致 ⇒ 用户以为卡死。
      const registryLive = chatTaskRegistry.hasLivePlaceholder(activeSessionId, CEO_MODULE_KEY);
      // ⭐ 本地 cycle 在跑 ⇒ 一定算「在处理中」
      //   （注册表的占位可能还没登记 —— `onAbort` 回调发生在
      //   `processUserInput` 内部，晚于 cycle 开始）。
      const localRunning = isTurnProcessing(turnStateRef.current, activeSessionId ?? '');
      setIsProcessing(localRunning || registryLive);
      // ⭐ 只有**没有本地 cycle** 时，注册表里的占位才作数
      //   （否则会覆盖掉本轮自己的 pendingId）。
      if (!localRunning) {
        const placeholder = chatTaskRegistry.getPlaceholder(activeSessionId, CEO_MODULE_KEY);
        turnStateRef.current = setPendingId(
          turnStateRef.current,
          activeSessionId,
          placeholder?.msgId ?? null,
        );
      }
    };
    sync();
    return chatTaskRegistry.subscribeAll(sync);
  }, [activeSessionId]);

  // Plan 048 W6 — `buildContextMessages` removed. The service now
  // pulls history from the sidecar JSONL directly (see `ceo-chat-service`
  // handlers), not from this hook. The Redux `messages` field only
  // exists for the renderer's ChatBubble display.

  return {
    messages,
    isProcessing,
    pendingMessageId:
      getPendingId(turnStateRef.current, activeSessionId ?? '') ??
      getPendingId(turnStateRef.current, ''),
    send,
    abort,
    // v1.0.27-pi bug 022 follow-up — message-queue surface for
    // the indicator above the input. The chat can be busy AND
    // the user can still queue new messages; this is the
    // pending list. The indicator renders the first item as a
    // preview with a 立即发送 (steer) button + × button.
    pendingQueue,
    removeFromQueue,
    steerNext,
    clearMessages: clear,
  };
}
