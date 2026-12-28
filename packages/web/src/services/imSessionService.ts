/**
 * IM Session Service — Handles AI responses for non-CEO employee IM Sessions.
 *
 * Each IM conversation (conversationId + platform) gets an independent Session.
 * When a message arrives, this service:
 *   1. Builds conversation history from the Session's messages
 *   2. Resolves the employee's LLM config (modelProvider → ModelEntry)
 *   3. Adds a "thinking" placeholder to the Session (v1.0.31 — see below)
 *   4. Calls the LLM via ai-sdk
 *   5. Replaces the placeholder with the final AI reply
 *   6. Sends the reply back to the IM platform via module bus
 *
 * This service is intentionally separate from CEO Chat routing to keep concerns clean:
 * - CEO Chat: complex intent classification, task decomposition, multi-agent orchestration
 * - IM Session: direct LLM chat for a single employee's conversation
 *
 * v1.0.31 — UX parity with regular Sessions. Pre-fix the IM session
 * showed the user's message and then *nothing* until the LLM
 * finished, so the operator (and the human on the other end of the
 * IM chat) couldn't tell whether the bot was thinking, hung, or
 * never going to reply. CEO chat and the regular SessionPanel both
 * already rendered a `status: 'thinking'` placeholder bubble
 * ("让我想一想…") with a spinner during the LLM call; the IM path
 * just skipped that step. Fix: dispatch a placeholder via
 * `addMessage` (in-memory only, no `persistMessage`) right before
 * `chat()`, then `updateMessage` it with the final content +
 * `status: 'completed'` once the reply comes back. The placeholder
 * is intentionally NOT persisted to the sidecar JSONL — the disk
 * log only ever contains the user message + the final reply, so
 * replaying the session after a restart shows the completed state
 * directly (the operator isn't left staring at a stuck "thinking"
 * bubble for a half-written message that never finished).
 */

import {
  chat,
  resolveModelConfig,
  toProviderConfig,
} from './llm';
import { store } from '../store';
import {
  addMessage,
  persistMessage,
  updateMessage,
  type SessionMessage,
} from '../store/sessionSlice';
import { send, sendTracked } from './imReplyService';
import type { Employee } from '@clawdao/shared-types';

export interface ImSessionContext {
  sessionId: string;
  conversationId: string;
  platform: string;
  employee: Employee;
  /** plan 098 W3 — 多账号同平台时，回复只由对应网关实例发送。 */
  accountId?: string;
}

/**
 * Generate an AI reply for an IM Session message and send it back to the IM platform.
 *
 * @param text       The user's incoming message
 * @param context    IM session context (sessionId, conversationId, platform, employee)
 * @param messages   Current Session messages for building conversation history
 */
export async function handleImSessionResponse(
  text: string,
  context: ImSessionContext,
  messages: SessionMessage[]
): Promise<void> {
  const { sessionId, conversationId, platform, employee, accountId } = context;

  // 1. Resolve LLM config for this employee
  const state = store.getState() as {
    model: { entries: any[]; activeModelIds: Record<string, string | null> };
    employee: { items: Employee[] };
  };

  console.log('[IM Session] Resolving LLM config for employee:', employee.name, 'modelProvider:', employee.modelProvider, 'modelName:', employee.modelName);

  const resolved = resolveModelConfig('llm', {
    ceo: null,
    employees: [employee, ...state.employee.items],
    modelState: state.model as any,
  });

  if (!resolved) {
    const err = '⚠️ 未配置 LLM 模型，请在设置中添加模型提供商。';
    console.warn('[IM Session] No LLM config resolved for employee:', employee.name, 'model entries:', state.model.entries.length);
    // Early-exit path: no LLM call happens, so no thinking placeholder
    // to upgrade. Drop a single "failed" message in the session so
    // the IM operator can see the reason; send it back to the user
    // too. We do NOT reuse `finalizeReply` here because there is no
    // pre-existing placeholder id to mutate — the message is a fresh
    // addition, not a replacement. No stream was started (the
    // `imStreamId` mint lives below this check), so we fall back
    // to the legacy one-shot sendReply here.
    addFinalMessage(sessionId, err, employee.name, /* status */ 'failed');
    await sendReply(conversationId, platform, err, accountId);
    return;
  }

  console.log('[IM Session] LLM config resolved:', resolved.entry.name, resolved.model);

  const provider = toProviderConfig(resolved.entry);
  const model = resolved.model;

  // 2. Build conversation history (last 20 messages)
  const historyMessages = messages
    .slice(-20)
    .map((m) => ({
      role: m.role === 'user' ? 'user' as const : 'assistant' as const,
      content: m.content,
    }));

  // 3. Build system prompt from employee config
  let systemPrompt = await buildEmployeeSystemPrompt(employee);

  // ── Memory v2 injection (Phase 2 M2.5) ──────────────────────────────────
  // IM conversations get the employee-scoped memory view — so per-employee
  // personality / user preferences accumulated across IM platforms carry over.
  try {
    const { appendMemoryContext } = await import('./memory/contextInjection');
    systemPrompt = await appendMemoryContext(systemPrompt, text, {
      agentId: employee.id,
      sessionId,
      source: 'im',
    });
  } catch (e) {
    console.warn('[IM Session] memory retrieval failed (non-fatal):', e);
  }

  const llmMessages = [
    { role: 'system' as const, content: systemPrompt },
    ...historyMessages,
    { role: 'user' as const, content: text },
  ];

  // 4. v1.0.31 — insert a "thinking" placeholder so the operator
  // sees the same spinner / "让我想一想…" affordance the regular
  // SessionPanel shows. The placeholder is dispatched in-memory
  // only (no `persistMessage`); on success the reply below
  // `updateMessage`s the same id with the final content + persisted
  // once. On error the placeholder is replaced with the error
  // message (also persisted). The id is stable per (sessionId,
  // incomingMsgId) so a race with the user sending a second message
  // before the first reply lands can never overwrite a different
  // turn's bubble.
  const placeholderId = `im-thinking-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  addThinkingPlaceholder(sessionId, placeholderId, employee.name);

  // v1.0.29 — mint a stream id for the IM-side presence ack. The
  // start frame (🤔 让我想想…) is fired immediately so the IM
  // user sees the bubble within ~50 ms, well before the LLM
  // settles. The finish frame (the real answer) is fired in the
  // success / error handlers below using the same id so the
  // platform adapter routes them onto the same in-place message.
  // If the LLM path throws before we reach the finish handler,
  // we fall back to the legacy `sendReply` so the user always
  // gets *some* message.
  const imStreamId = `im-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // v1.0.29 plan 043 W8 — single send(opts) API. opts.stream
  // present → stream frame dispatched to module bus
  // `output:gen-ai:chat:stream`.
  void send({
    conversationId,
    platform,
    accountId,
    content: '🤔 让我想想…',
    stream: { streamId: imStreamId, op: 'start' },
  });

  // 5. Call LLM
  try {
    console.log('[IM Session] Calling LLM for', employee.name, 'model:', model);
    // v1.0.25 fix-llm-chat-params — user-setting layer (middle priority
    // in the 3-layer merge). Source of truth is per-employee config:
    //   1. employee.chatParams (new — top_p / reasoning.* / thinking.* /
    //      vendor-private keys)
    //   2. employee.temperature / maxTokens (legacy fields, backwards
    //      compat — explicit values always win over chatParams of the
    //      same key, because they're set per-employee by users)
    // When the employee has neither, resolveChatParams falls back to
    // the entry's per-model default (e.g. Kimi Coding = 1, Anthropic
    // = 1.0, OpenAI = 0.7).
    const userOverrides: Record<string, unknown> = {
      ...(employee.chatParams ?? {}),
    };
    if (employee.temperature !== undefined) {
      userOverrides.temperature = employee.temperature;
    }
    if (employee.maxTokens !== undefined) {
      userOverrides.max_tokens = employee.maxTokens;
    }
    const result = await chat({
      provider,
      model,
      messages: llmMessages,
      modelEntry: resolved.entry,
      userOverrides,
      chatParams: {
        // per-call business intent: keep this here as the per-call
        // (highest-priority) layer if a future call-site wants to
        // override employee-level config for a specific message. For
        // now, IM session is straightforward and only the user
        // (employee) layer applies.
        max_tokens: userOverrides.max_tokens ?? 2048,
      },
    });

    const reply = result.text || '（无回复）';
    console.log('[IM Session] LLM reply for', employee.name, ':', reply.slice(0, 100));

    // 6. Replace the placeholder in-memory (so the bubble stops
    // pulsing) and persist the final reply with the same id. Persist
    // runs once, with the final content, so the sidecar JSONL only
    // ever sees a `completed` row — the placeholder is gone after
    // the round-trip, exactly like the regular SessionPanel path.
    finalizeReply(sessionId, placeholderId, reply, employee.name, /* persist */ true);

    // 7. v1.0.29 — streamed reply: upgrade the IM-side
    // "🤔 让我想想…" presence frame we sent before the LLM
    // call into the real answer. The same `imStreamId` is
    // shared across the start (above) and finish frames so the
    // platform adapter routes them onto the same visible
    // message; the IM user sees one bubble transition in place.
    // For platforms whose adapter doesn't implement
    // `sendStreamReply` (e.g. webhook-only), the sidecar drops
    // the start frame and only delivers the finish frame via
    // the legacy `sendReply` path — single bubble either way,
    // just delayed by the LLM round-trip on non-streaming
    // platforms.
    // v1.0.29 plan 043 W8 — single send(opts) API. finish frame
    // upgrades the same in-place message the start frame opened.
    // ⭐ plan 098 W2 —— finish 用 sendTracked：气泡先插、状态后到。
    await sendTracked({
      conversationId,
      platform,
      accountId,
      content: reply,
      stream: { streamId: imStreamId, op: 'finish' },
    });
    console.log('[IM Session] Reply sent to IM platform for', employee.name);
  } catch (err: any) {
    const errorMsg = `❌ 回复生成失败: ${err?.message || '未知错误'}`;
    console.error('[IM Session] LLM call failed:', err);
    finalizeReply(sessionId, placeholderId, errorMsg, employee.name, /* persist */ true);
    // v1.0.29 — close out the stream with the error message. If
    // the start frame was never sent (e.g. resolveModelConfig
    // failed and we early-exited) `imStreamId` is undefined and
    // `send()` with stream present would be a no-op; the caller
    // is expected to have routed the error via the 1-shot
    // `sendReply` fallback in that branch.
    if (imStreamId) {
      await sendTracked({
        conversationId,
        platform,
        accountId,
        content: errorMsg,
        stream: { streamId: imStreamId, op: 'finish' },
      });
    } else {
      await sendReply(conversationId, platform, errorMsg, accountId);
    }
    console.log('[IM Session] Error reply sent to IM platform for', employee.name);
  }
}

/**
 * Dispatch a "thinking" placeholder bubble in-memory (NOT persisted).
 * The placeholder carries `status: 'thinking'` so <ChatBubble /> in
 * the SessionPanel renders the spinner row alongside the placeholder
 * body — identical affordance to a regular chat.
 *
 * Body content is empty so the bubble renders as the standard
 * spinner-and-think-phrase pair rather than a leaked "让我想一想"
 * literal. The empty-content + status:thinking pair is exactly what
 * `SessionPanel` already special-cases for the SDK placeholder path
 * (see SessionPanel/index.tsx).
 */
function addThinkingPlaceholder(sessionId: string, placeholderId: string, agentName: string): void {
  const placeholder: SessionMessage = {
    id: placeholderId,
    role: 'agent',
    agentId: 'llm',
    agentName,
    content: '',
    timestamp: new Date().toISOString(),
    status: 'thinking',
  };
  store.dispatch(addMessage({ sessionId, message: placeholder }));
  // Intentionally NO persistMessage — the placeholder is in-memory
  // only. The final reply (success or error) is persisted once via
  // finalizeReply() below. See file-header comment for the rationale.
}

/**
 * Replace the placeholder bubble with the final reply content +
 * `status: 'completed'`, then optionally persist. `persist=true` is
 * the success/error path; we never persist twice for the same
 * placeholder id.
 */
function finalizeReply(
  sessionId: string,
  placeholderId: string,
  content: string,
  agentName: string,
  persist: boolean,
): void {
  const finalMsg: SessionMessage = {
    id: placeholderId,
    role: 'agent',
    agentId: 'llm',
    agentName,
    content,
    timestamp: new Date().toISOString(),
    status: persist ? (content.startsWith('❌') ? 'failed' : 'completed') : 'completed',
  };
  store.dispatch(updateMessage({
    sessionId,
    messageId: placeholderId,
    content,
    status: finalMsg.status,
  }));
  if (persist) {
    store.dispatch(persistMessage({ sessionId, message: finalMsg }));
  }
}

/**
 * Build a system prompt from employee configuration.
 */
async function buildEmployeeSystemPrompt(employee: Employee): Promise<string> {
  const parts: string[] = [];

  if (employee.systemPrompt) {
    parts.push(employee.systemPrompt);
  }

  if (employee.personality) {
    parts.push(`你的性格特点: ${employee.personality}`);
  }

  if (employee.bio) {
    parts.push(`你的背景: ${employee.bio}`);
  }

  // Default fallback
  if (parts.length === 0) {
    parts.push(`你是 ${employee.name}，一位专业的${employee.title || '助手'}。`);
  }

  parts.push('请用中文回复。保持简洁、专业、友好。');

  const base = parts.join('\n\n');

  // v1.0.10 — MiniMax-MCP: inject the MCP tool catalog so the IM-session
  // employee LLM knows about enabled MCP servers and can emit
  // `<<tool:server.tool args={...}>>` tags just like the CEO chat does.
  try {
    const { buildToolCatalog } = await import('../features/mcp/buildToolCatalog');
    const { prompt: mcpPrompt, failed } = await buildToolCatalog({ onlyEnabled: true });
    if (failed.length > 0) {
      console.warn('[imSessionService] some MCP tool list failed:', failed);
    }
    if (mcpPrompt) return `${base}\n\n${mcpPrompt}`;
  } catch (e) {
    console.warn('[imSessionService] MCP tool catalog build failed (non-fatal):', e);
  }

  return base;
}

/**
 * Drop a fresh agent message into the session, persist it, and
 * return. Used for paths that don't have a thinking placeholder to
 * upgrade (currently: the "no LLM config" early-exit before any LLM
 * call is made). The `id` is unique per call so two parallel error
 * messages don't clobber each other.
 */
function addFinalMessage(
  sessionId: string,
  content: string,
  agentName: string,
  status: 'completed' | 'failed',
): void {
  const msg: SessionMessage = {
    id: `im-reply-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role: 'agent',
    agentId: 'llm',
    agentName,
    content,
    timestamp: new Date().toISOString(),
    status,
  };
  store.dispatch(addMessage({ sessionId, message: msg }));
  store.dispatch(persistMessage({ sessionId, message: msg }));
}

/**
 * Send a reply back to the IM platform via module bus.
 *
 * v1.0.29 — also optimistically insert an outbound entry into
 * `imGatewaySlice.outbound` so the IM settings panel shows the reply
 * bubble with a `sending` badge the moment we dispatch. The
 * `im:reply:status` listener in `imRouter.ts` will patch the entry
 * with the sidecar's `sent` / `failed` / `skipped` verdict.
 */
async function sendReply(
  conversationId: string,
  platform: string,
  content: string,
  accountId?: string,
): Promise<void> {
  // v1.0.29 plan 043 W8 — 1-shot path. opts.stream absent → sidecar
  // dispatches `output:gen-ai:chat:message` → adapter.sendOneShot.
  // ⭐ plan 098 W2 —— 乐观气泡由 sendTracked 在发送前插入；状态回执
  //   （sent / failed）一定能命中。
  await sendTracked({ conversationId, platform, accountId, content });
}
