/**
 * ceoChatRouter — runs CEO chat responses outside of React hooks.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出 handleCeoChatResponse +
 * _doHandleCeoChatResponse）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * The implementation mirrors `useCeoChat.send()` so behaviour stays
 * consistent between the React-driven path and the IM-driven path.
 */
import { store } from '../../store';
import {
  addCeoMessage,
  pushToolCall,
  pushToolResult,
  selectActiveCeoSessionId,
  updateCeoMessage,
} from '../../store/slices/ceoChat.slice';
import { classifyIntent, type HandlerContext } from '../../stage/services/intent-classifier';
import { getCeoEmployee, runMemoryFallback } from '../../stage/services/ceo-chat-service';
// ⭐ v1.0.33 / fix-39 —— 派工目标的唯一判定源**已随前端派工链路一起退役**
//   （`services/task-assignee.ts` 只服务于 `<<tasks>>` 派工 ⇒ 一并删除）。
import { send, sendTracked } from '../imReplyService';
import type { Employee } from '@clawdao/shared-types';
import type { ModelState } from '../../store/modelSlice';

let _processingFlag = false;

export function isCeoChatProcessing(): boolean {
  return _processingFlag;
}

/**
 * Public entry point — guard against concurrent invocation, then call
 * the internal implementation.
 *
 * @returns the reply text that should be sent back to the IM platform,
 *          or `undefined` when there is nothing to send (e.g. the turn
 *          was skipped by the concurrency guard, or no reply was
 *          produced). The caller (imRouter) is responsible for the
 *          actual send-back via send().
 */
export async function runCeoChatResponse(
  text: string,
  conversationId: string,
  platform: string,
  accountId?: string,
): Promise<string | undefined> {
  if (_processingFlag) {
    console.log('[AgentRouter:ceoChat] CEO chat already processing, skipping duplicate');
    // ⭐ plan 098 W2 —— 旧行为是**静默丢弃**：第二条消息永远等不到回信。
    //   IM 用户不知道发生了什么。现在至少回一条明确的话（1-shot，不占 stream）。
    await sendTracked({
      conversationId,
      platform,
      accountId,
      content: '⏳ 上一条消息还在处理中，请稍后再发一次。',
    });
    return undefined;
  }
  _processingFlag = true;
  try {
    return await runCeoChatResponseImpl(text, conversationId, platform, accountId);
  } finally {
    _processingFlag = false;
  }
}

async function runCeoChatResponseImpl(
  text: string,
  conversationId: string,
  platform: string,
  accountId?: string,
): Promise<string | undefined> {
  const state = store.getState() as {
    employee: { items: Array<Employee & { systemPrompt?: string; capabilities?: string[] }> };
    ceoChat: { messages: Array<{ role: 'user' | 'ceo'; content: string; createdAt: string }> };
    model: ModelState;
  };
  const employees = state.employee.items;
  const messages = state.ceoChat.messages;
  const modelState: ModelState = state.model;
  const ceo = getCeoEmployee(employees as Employee[]) ?? null;

  // v1.0.30+ — per-session CEO storage requires a sessionId. Reuse the
  // active FE CEO session so IM and local input share the same Pi
  // session / JSONL; mint a stable IM fallback if the user has never
  // opened the CEO chat (activeSessionId === null).
  const activeSessionId = selectActiveCeoSessionId(store.getState());
  const imCeoSessionId = activeSessionId ?? `ceo-im-default-${conversationId}`;

  // v1.0.31 — placeholder id for the IM turn. Minted BEFORE the
  // `HandlerContext.onExecEvent` closure so the tool-event
  // callback can stamp events onto the same ceoChat message id
  // we dispatch `addCeoMessage` for below. `ceo-im-thinking-`
  // prefix distinguishes the IM path from the local hook's
  // `ceo-pending-` prefix in logs / persistence (the prefix
  // survives reload through localStorage).
  const placeholderId = `ceo-im-thinking-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const context: HandlerContext = {
    text,
    employees: employees as Employee[],
    messages: messages.slice(-20).map((m) => ({
      role: m.role === 'user' ? 'user' as const : 'assistant' as const,
      content: m.content,
    })),
    ceo,
    modelState,
    sessionId: imCeoSessionId,
    // v1.0.32 — event-callback bag. The new subscription gate
    // in `processUserInput` is `events.onStep || events.onExecEvent
    // || events.onEvent` — so just providing `onExecEvent` (no
    // useless no-op `onStep` this time) is enough to install
    // the listener. See
    // `services/im/ceoSessionEvents.ts:CeoEventHandlers` for
    // the full design.
    //
    // Pre-v1.0.32 the IM path was bitten by the old
    // `onStep`-as-gate footgun (451f2fb4 worked around it
    // with a no-op `onStep`; that workaround is no longer
    // needed because the new gate is union, not conjunction).
    events: {
      // v1.0.31 — intentionally a no-op for the IM path.
      // useCeoChat wires the same callback into
      // `chatTaskRegistry` to drive the local bubble's step
      // list / plan block. The IM path's chat is the CEO chat
      // itself (no separate registry entry), so the live step
      // list renders from `msg.toolCalls` / `msg.toolResults`
      // directly. Keep this no-op so legacy label/status
      // callers (if any) still work, but the structured
      // `onExecEvent` is what the IM path actually uses.
      onStep: (_label, _status) => {
        // no-op — see comment above
      },
      // v1.0.31 — capture tool_call / tool_result events from the
      // agent loop so the IM-triggered CEO chat shows the same
      // execution timeline (each tool call as a ToolCard) the
      // local CEO chat (useCeoChat._runSendCycle's onExecEvent)
      // already surfaces. Pre-fix this path was missing the
      // callback entirely — every IM reply lost its tool call
      // history and only the final assistant text showed up,
      // which made the IM chat look "less capable" than the
      // local one even though the LLM did the same work.
      //
      // `pushToolCall` / `pushToolResult` are the same slice
      // actions `useCeoChat` dispatches — single source of
      // truth (§10 单一机制) for the tool timeline. Tool events
      // carry no stable id, so the local hook's `pendingIdRef`
      // pattern is mirrored here by the closed-over
      // `placeholderId`.
      onExecEvent: (evt) => {
        if (evt.kind === 'tool_call') {
          store.dispatch(pushToolCall({
            id: placeholderId,
            name: evt.name,
            args: evt.args,
            argsPreview: evt.argsPreview ?? (evt.args ? JSON.stringify(evt.args) : undefined),
            // v1.0.29 (plan 040) — primary pairing key, see
            // useCeoChat.ts for the rationale.
            toolCallId: evt.toolCallId,
          }));
        } else if (evt.kind === 'tool_result') {
          store.dispatch(pushToolResult({
            id: placeholderId,
            name: evt.name,
            content: typeof evt.content === 'string' ? evt.content : JSON.stringify(evt.content ?? ''),
            isError: evt.isError,
            // v1.0.29 (plan 040) — primary pairing key.
            toolCallId: evt.toolCallId,
          }));
        }
      },
    },
  };

  // v1.0.31 — insert a "thinking" placeholder so the IM-originated
  // CEO chat shows the same spinner + "让我想一想…" affordance the
  // local CEO chat (useCeoChat via pendingMessageId) already does.
  //
  // Pre-fix, `runCeoChatResponse` jumped straight from
  // `addUserMessage` to `addCeoMessage(finalReply)`, so the chat
  // list showed:
  //
  //   1. user msg
  //   2. (空白 N 秒)         ← 不知道在想 / 卡了 / 没回
  //   3. ceo reply (突然出现)
  //
  // Now it shows:
  //
  //   1. user msg
  //   2. "让我想一想 ..."     ← 同款 spinner (status='thinking')
  //   3. ceo reply (替换占位, status='completed' | 'failed')
  //
  // Same pattern as the SessionPanel IM path
  // (`imSessionService.handleImSessionResponse` — see ddbab786)
  // and as the local CEO chat (`useCeoChat` — `_runSendCycle`).
  //
  // The placeholder id is stable per IM turn so a race with a
  // second IM message landing before the first reply can't
  // overwrite a different turn's bubble. Memory-fallback and
  // LLM-failure paths all `updateCeoMessage` the same id with
  // the final content + a non-thinking status; the bubble
  // never shows a stuck "thinking…" because every code path
  // replaces it before returning.
  store.dispatch(addCeoMessage('', undefined, placeholderId, 'thinking'));

  // Memory-write fallback (IM → CEO).  IM platforms can carry memory-write
  // intents; catch them so they bypass the CEO LLM and never reach a
  // third-party employee agent.  The confirmation is written to the local
  // ceoChat store — the IM gateway's outbox picks it up on the next poll.
  //
  // v1.0.31 — when the memory fallback handles the intent, replace
  // the placeholder (instead of appending a second CEO message) so
  // the user sees a clean transition: thinking… → 已记录. Same
  // approach as the regular SessionPanel path. Flips status to
  // 'completed' so the renderer's `isLivePlaceholder` check stops
  // showing the spinner.
  let memorySummary: string | undefined;
  let memFallback: Awaited<ReturnType<typeof runMemoryFallback>>;
  try {
    memFallback = await runMemoryFallback({
      text,
      employees: employees as Employee[],
      modelState,
      channel: 'im',
      onWritten: (intent, id) => {
        const summary = `✅ 已记录到系统长期记忆（${intent.type}）：\n\n${intent.content}\n\n— id: ${id}`;
        memorySummary = summary;
      },
    });
  } catch (err) {
    // plan 098 W2 —— memory 快路径抛错也必须给用户一个终态（旧实现会
    // 让占位气泡永远停在「思考中」，外层 imRouter 的兜底又不会更新它）。
    const errMsg = err instanceof Error ? err.message : '未知错误';
    const reply = `处理失败: ${errMsg}`;
    console.error('[AgentRouter:ceoChat] memory-fallback failed:', err);
    store.dispatch(updateCeoMessage({ id: placeholderId, content: reply, status: 'failed' }));
    await sendTracked({ conversationId, platform, accountId, content: reply });
    return reply;
  }
  if (memFallback.handled) {
    console.log('[AgentRouter:ceoChat] memory-fallback wrote:', memFallback.id);
    if (memorySummary) {
      store.dispatch(updateCeoMessage({ id: placeholderId, content: memorySummary, status: 'completed' }));
      // ⭐ plan 098 W2 —— memory 快路径没有 start 帧（不闪 spinner），
      //   但**必须**把确认摘要发回 IM。旧代码只 return，用户什么都收不到。
      await sendTracked({
        conversationId,
        platform,
        accountId,
        content: memorySummary,
      });
    }
    return memorySummary;
  }

  // v1.0.31 — IM-side presence ack via the WeChat Work "流式消息"
  // mechanism. Pre-v1.0.29 we sent a discrete "🤔 让我想想…" IM
  // bubble BEFORE the LLM call, then a real reply AFTER — visible
  // to the user as 2 bubbles per turn. That compounded with the
  // sidecar's response_url/WS race on long messages into 3+
  // bubbles (the original "3 重复" bug).
  //
  // v1.0.29 — switched to WeChat's official in-place upgrade path
  // (aibot_respond_msg with msgtype: 'stream' and a stable
  // stream.id). Frame 1 ships "🤔 让我想想…" as a *new* IM
  // bubble; frame 2 (the real reply, sent below) lands on the
  // SAME bubble with finish=true, replacing the body. The IM
  // user sees one bubble transitioning from "🤔" → final answer,
  // with the same ~50 ms perceived latency as the pre-fix ack
  // had, but no duplicate message at the end.
  //
  // For platforms whose adapter doesn't implement
  // `sendStreamReply` (e.g. webhook-only platforms), the sidecar
  // silently drops the start frame and only delivers the
  // finish frame via the legacy `sendReply` path — see
  // `packages/im-gateway-generic/src/index.ts` `_handleAgentStream`.
  // Those users see a single bubble as before, just delayed by
  // the LLM call. Adapters that DO support streaming (WeChat Work
  // in v1.0.29) get the upgrade-in-place behavior.
  //
  // The streamId must be stable across both frames of the same
  // logical reply; we mint it here at the start of the turn and
  // reuse it in the finish frame below.
  const imStreamId = `ceo-im-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // v1.0.29 plan 043 W8 — single send(opts) API. opts.stream
  // present → stream frame dispatched to module bus
  // `output:gen-ai:chat:stream`; sidecar routes to the adapter's
  // `sendStreamFrame` (WeChat Work) or falls back to
  // `sendOneShot` on the finish frame for non-streaming adapters.
  void send({
    conversationId,
    platform,
    accountId,
    content: '🤔 让我想想…',
    stream: { streamId: imStreamId, op: 'start' },
  });

  try {
    const result = await classifyIntent(text, context);
    // ⭐⭐ v1.0.33 / fix-39 —— IM 入口同样**不再**从 LLM 输出造 taskQueue 条目。
    //   CEO 派工的唯一机制是 sidecar 原生 `dispatch_to_employee`（与桌面端同一条）。
    const hasScheduledTasks = result.scheduledTasks && result.scheduledTasks.length > 0;

    if (result.reply) {
      // v1.0.31 — upgrade the placeholder with the final reply
      // instead of pushing a new message. Same dedup-safety: the
      // placeholder id was created in this turn and the previous
      // message is the user message, so the dedup window in
      // addCeoMessage (1s, same role+content) doesn't fire. Flip
      // status to 'completed' so the renderer stops showing the
      // spinner / thinking phrase.
      store.dispatch(updateCeoMessage({ id: placeholderId, content: result.reply, status: 'completed' }));
      // v1.0.29 — close out the IM-side stream with the same
      // streamId we opened above so the sidecar routes the
      // finish frame to the same in-place IM message. The IM
      // user sees one bubble transitioning from "🤔" → final
      // answer, no duplicate message at the end. imRouter is
      // expected to NOT send() on the returned text (we already
      // shipped it via the stream); we still return the reply
      // text so the local ceoChat + any downstream consumers
      // (task creation, etc.) can use it.
      // ⭐ plan 098 W2 —— finish 必须真的发，并且用 sendTracked 让乐观气泡
      //   在**发送之前**就存在，否则 sidecar 的 `sent` 状态永远匹配不到。
      await sendTracked({
        conversationId,
        platform,
        accountId,
        content: result.reply,
        stream: { streamId: imStreamId, op: 'finish' },
      });
      return result.reply;
    }

    if (hasScheduledTasks) {
      const { loadScheduledTasks } = await import('../../features/task-center/taskCenter.thunks');
      const { scheduleTask } = await import('../skills/schedulingTools');
      const { selectCurrentOrgId } = await import('../../store/slices/orgEditor.slice');
      const orgId = selectCurrentOrgId(store.getState()) ?? 'default-org';
      for (const st of result.scheduledTasks!) {
        try {
          const task = await scheduleTask({
            name: st.name || st.content,
            content: st.content,
            triggerType: st.triggerType as 'once' | 'interval' | 'cron',
            triggerConfig: st.triggerConfig,
            orgId,
          });
          console.log('[AgentRouter:ceoChat] Created scheduled task via tool:', task.name);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          console.error('[AgentRouter:ceoChat] Failed to create scheduled task:', st.name, errMsg);
        }
      }
      store.dispatch(loadScheduledTasks({}));
    }
    // v1.0.31 — no reply path: surface a small marker inside the
    // placeholder bubble so the user doesn't see a stray
    // "thinking…" spinner forever, AND so the bubble can never
    // collide with `isLivePlaceholder` again (empty content
    // without a status was a hidden trap — status='completed'
    // here closes the door). Mirrors the local CEO chat
    // (`useCeoChat._runSendCycle` line ~376: `content: '（CEO
    // 没有返回内容）'`).
    if (!result.reply) {
      const noReplyText = hasScheduledTasks
        ? `✅ 已创建 ${result.scheduledTasks!.length} 个定时任务`
        : '（CEO 没有返回内容）';
      store.dispatch(updateCeoMessage({
        id: placeholderId,
        content: noReplyText,
        status: 'completed',
      }));
      // ⭐ plan 098 W2 —— 没有正文也要给 IM 一个终态，否则用户只看到
      //   永久「🤔 让我想想…」/ 完全没有回信。
      await sendTracked({
        conversationId,
        platform,
        accountId,
        content: noReplyText,
        stream: { streamId: imStreamId, op: 'finish' },
      });
    }
    return undefined;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '未知错误';
    console.error('[AgentRouter:ceoChat] CEO chat response failed:', err);
    const reply = `处理失败: ${errMsg}`;
    // v1.0.31 — replace the placeholder with the error message
    // instead of appending. Bubble shows the error directly.
    // status='failed' so the renderer (when one is added) can
    // style error bubbles distinctly from successful ones.
    store.dispatch(updateCeoMessage({ id: placeholderId, content: reply, status: 'failed' }));
    // ⭐ plan 098 W2 —— 错误也是回复。用**同一个 streamId** 收尾，
    //   飞书端那条「🤔 让我想想…」会升级成失败原因，而不是永远停在思考中。
    await sendTracked({
      conversationId,
      platform,
      accountId,
      content: reply,
      stream: { streamId: imStreamId, op: 'finish' },
    });
    return reply;
  }
}
