/**
 * services/chat/processUserInput.ts — v1.0.28-pi plan 20 stage 1
 *
 * Single source of truth for ingesting SDK / agent events into the
 * unified `chatSession.slice`. Replaces the two parallel pipelines
 * that lived in plan 19:
 *
 *   • `ceo-chat-service.ts:1009-1073` — `session.subscribe` callback
 *     that pushed every event as an `AgentStep` row (the per-token
 *     disaster that turned replies into 50-line bullet lists).
 *   • `SessionPanel/index.tsx:309-511` — `agentRouter.onEvent`
 *     listener that drove `liveStepsByMsg`, `pendingAgentMessages`,
 *     and `cancelledPlaceholdersRef`.
 *
 * Events are bucketed into the 4-class view-model from plan 19:
 *
 *   text_delta       → msg.text += delta  (Markdown 累加器)
 *   thinking_delta   → push ThinkingBlock  (折叠)
 *   tool_call        → push ToolCallEntry  (折叠卡片)
 *   tool_result      → set ToolResultEntry (展开卡片)
 *   turn_end         → msg.status = 'completed' (or 'cancelled')
 *   error            → msg.status = 'failed'
 *
 * ponytail: this file is a pure reducer — no network, no React, no
 * Tauri. It accepts a session handle + a dispatch + an event, and
 * pushes the right `chatSession/*` action. Tests don't need a
 * sidecar to run.
 */
import type { Dispatch, UnknownAction } from '@reduxjs/toolkit';
import {
  setTextDelta,
  pushThinkingDelta,
  pushToolCall,
  setToolResult,
  setStatus,
  setStoppedAt,
  pushMessage,
  // 2026-07-20 — persistent execution timeline. Live SSE events
  // also push into meta.execSteps so reload + live share the same
  // shape (see services/chat/hydrateFromSidecar.ts).
  pushExecStep,
  completeExecStep,
} from '../../store/slices/chatSession.slice';
import type {
  ChatMessageStatus,
  ThinkingBlock,
  ToolCallEntry,
  ToolResultEntry,
  ExecStep,
  ExecStepStatus,
  ExecStepOutputKind,
} from './types';
import { deriveExecStepKind } from './types';

export type UserInputEvent =
  | { type: 'text_delta'; messageId: string; delta: string }
  | { type: 'thinking_delta'; messageId: string; delta: string }
  | { type: 'tool_call'; sessionKey: string; messageId: string; call: ToolCallEntry }
  | { type: 'tool_result'; sessionKey: string; messageId: string; result: ToolResultEntry }
  | { type: 'turn_end'; messageId: string; status?: ChatMessageStatus }
  | { type: 'error'; messageId: string; message: string }
  | { type: 'stop'; messageId: string; stoppedAt: string };

/**
 * Bootstrap a fresh placeholder message for a new turn. The slice
 * holds the message id; subsequent `text_delta` / `tool_call` events
 * mutate it in place.
 */
export function bootstrapMessage(opts: {
  sessionKey: string;
  messageId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  text?: string;
  blocks?: ThinkingBlock[];
  calls?: ToolCallEntry[];
  results?: ToolResultEntry[];
}): UserInputEvent & { type: 'bootstrap' } {
  return {
    type: 'bootstrap',
    sessionKey: opts.sessionKey,
    messageId: opts.messageId,
    role: opts.role,
    text: opts.text ?? '',
    blocks: opts.blocks ?? [],
    calls: opts.calls ?? [],
    results: opts.results ?? [],
  } as UserInputEvent & { type: 'bootstrap' };
}

/**
 * Dispatch a single event into the unified slice. Designed to be
 * called from the SSE / Bus listener's per-event callback. Each
 * branch is O(1) — no full-list scans, no allocations beyond the
 * reducer's normal `[]` spread.
 */
export function processUserInput(
  dispatch: Dispatch<UnknownAction>,
  event: UserInputEvent,
): void {
  switch (event.type) {
    case 'text_delta':
      dispatch(setTextDelta({ messageId: event.messageId, delta: event.delta }));
      return;
    case 'thinking_delta':
      dispatch(pushThinkingDelta({ messageId: event.messageId, delta: event.delta }));
      return;
    case 'tool_call':
      dispatch(pushToolCall({ messageId: event.messageId, call: event.call }));
      // 2026-07-20 — mirror the call into the persistent exec
      // timeline so reload shows the same view as live. Tool call
      // args already live on `event.call`; we project them into the
      // narrower ExecStep shape.
      {
        const startedAt = new Date().toISOString();
        const step: ExecStep = {
          id: event.call.id,
          callId: event.call.id,
          kind: deriveExecStepKind(event.call.name),
          command: event.call.name,
          argsPreview:
            typeof event.call.args === 'string'
              ? event.call.args
              : event.call.args
                ? JSON.stringify(event.call.args)
                : undefined,
          messageId: event.messageId,
          status: 'running',
          startedAt: (event.call as { startedAt?: string }).startedAt ?? startedAt,
        };
        dispatch(pushExecStep({ sessionKey: event.sessionKey, step }));
      }
      return;
    case 'tool_result':
      dispatch(setToolResult({ messageId: event.messageId, result: event.result }));
      // 2026-07-20 — complete the matching step in the persistent
      // timeline. JSON-stringify the content (matches hydrate path).
      {
        const finishedAt = event.result.finishedAt;
        const status: ExecStepStatus = event.result.isError ? 'failed' : 'completed';
        const raw = event.result.content;
        const output =
          typeof raw === 'string'
            ? raw
            : raw
              ? JSON.stringify(raw)
              : '';
        const outputKind = ((event.result as { outputKind?: ExecStepOutputKind }).outputKind ??
          'text') as ExecStepOutputKind;
        dispatch(
          completeExecStep({
            sessionKey: event.sessionKey,
            callId: event.result.toolCallId,
            status,
            finishedAt,
            output,
            outputKind,
          }),
        );
      }
      return;
    case 'turn_end':
      dispatch(setStatus({ messageId: event.messageId, status: event.status ?? 'completed' }));
      return;
    case 'error':
      dispatch(setStatus({ messageId: event.messageId, status: 'failed' }));
      return;
    case 'stop':
      dispatch(setStoppedAt({ messageId: event.messageId, stoppedAt: event.stoppedAt }));
      return;
    default: {
      // ponytail: `bootstrap` and unknown types fall through; the
      // caller is responsible for the bootstrap path (pushMessage).
      const _exhaustive: never = event;
      void _exhaustive;
    }
  }
}

/**
 * Helper: push a brand-new message via the slice, then return the
 * dispatch closure the caller will use to stream events into it.
 *
 * ponytail: keep the wrapper tiny — pushing a message is the only
 * non-reducer path we expose; everything else goes through
 * `processUserInput`.
 */
export function bootstrapAndDispatch(
  dispatch: Dispatch<UnknownAction>,
  msg: {
    sessionKey: string;
    messageId: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    text?: string;
    blocks?: ThinkingBlock[];
    calls?: ToolCallEntry[];
    results?: ToolResultEntry[];
  },
): void {
  dispatch(
    pushMessage({
      sessionKey: msg.sessionKey,
      messageId: msg.messageId,
      role: msg.role,
      text: msg.text ?? '',
      blocks: msg.blocks ?? [],
      calls: msg.calls ?? [],
      results: msg.results ?? [],
      status: 'running',
      createdAt: new Date().toISOString(),
    }),
  );
}
