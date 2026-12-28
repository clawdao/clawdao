/**
 * ceoSessionEvents — stable event contract for the CEO chat session.
 *
 * v1.0.32 — extracted from `services/agentRouter/ceoChatRouter.ts` and
 * `stage/services/ceo-chat-service.ts` after the 451f2fb4 follow-up
 * ("onStep 鬼门 + 散装 callback bag") exposed the architectural debt:
 *
 *   The original `HandlerContext` had THREE independent optional
 *   callbacks — `onAbort`, `onStep`, `onExecEvent` — each gated by
 *   its own truthy check inside `processUserInput`. Worse, the
 *   entire `session.subscribe(...)` call was gated solely on
 *   `onStep`, so any caller that wanted only `onExecEvent` (the
 *   tool-call stream) but not `onStep` (the legacy label stream)
 *   silently got ZERO events. The IM path fell into this trap
 *   until 451f2fb4 worked around it by passing a no-op `onStep`.
 *
 *   That's a debt, not a fix — the next caller will fall into the
 *   same trap, and the contract is opaque (`onStep` reads as
 *   "live progress" but is actually a subscription gate, a fact
 *   no one learns without reading ceo-chat-service.ts:1064).
 *
 * This module introduces a **structured event bag** (one field,
 * one concept) plus a stable `CeoSessionEvent` discriminated union
 * so future callers can pick the granularity they need without
 * learning the implementation detail of which callback is the
 * gate.
 *
 * ## Design goals
 *
 * 1. **Subscription gate is explicit and unified.** `processUserInput`
 *    subscribes to the SDK session iff ANY of the three handlers
 *    is provided. No more "you forgot `onStep`" footgun.
 *
 * 2. **Event shapes are stable.** `CeoSessionEvent` is a
 *    discriminated union that mirrors the SDK's emit surface.
 *    Callers can switch on `event.type` exhaustively; TypeScript
 *    will yell at you if the SDK adds a new event type that
 *    `processUserInput` doesn't map yet.
 *
 * 3. **Backward compatible.** `onStep` and `onExecEvent` keep the
 *    same shape and semantics they had on the old HandlerContext.
 *    Existing callers (`useCeoChat`, the IM router) just migrate
 *    their literal `{ onStep, onExecEvent }` to
 *    `events: { onStep, onExecEvent }`. The old top-level fields
 *    on HandlerContext are removed in this commit (a single
 *    breaking change is cleaner than dual API + deprecation
 *    period for a small surface).
 *
 * 4. **Open extension surface.** The `onEvent` handler receives
 *    every event the SDK emits (including ones not yet
 *    categorised — the `unknown` variant acts as a typed escape
 *    hatch). New event types in the SDK become a `CeoSessionEvent`
 *    variant first, then a dedicated structured callback later
 *    if callers start using them heavily.
 *
 * ## What this is NOT
 *
 * - **Not a full event bus.** A true event bus would let multiple
 *   listeners subscribe per event. The SDK session exposes a
 *   single `subscribe()` that returns one unsubscribe function, so
 *   we keep the 1:1 model here. If a future caller needs fan-out,
 *   that's the moment to graduate to the full `CeoSession` object
 *   from this module's sibling plan.
 * - **Not a stable wire format.** The `onEvent` payload is the
 *   raw SDK event (`{ type, payload, ... }`). When the agent-server
 *   protocol changes, this union changes with it. The structured
 *   `onStep` / `onExecEvent` callbacks are the stable surface;
 *   `onEvent` is the "I know what I'm doing" raw door.
 */
import type { Employee } from '@clawdao/shared-types';
import type { ExecEvent } from '../../stage/services/intent-classifier';

/**
 * The bag of event callbacks a caller can attach to a CEO chat
 * turn. Each field is optional and independent — provide only
 * what you need:
 *
 * - `onAbort` — receive the abort handle once the session is alive.
 * - `onStep` — flat label+status timeline (legacy, kept for
 *   callers that want a simple "🔧 read  package.json  running"
 *   stream).
 * - `onExecEvent` — structured tool call/result events. This is
 *   the surface the new ToolCard renderer reads.
 * - `onEvent` — full raw SDK event stream. Use this if neither
 *   `onStep` nor `onExecEvent` exposes the data you need (e.g.
 *   a new SDK event type we haven't categorised yet).
 *
 * Subscription is automatic: pass at least ONE of these and
 * `processUserInput` installs the session listener. No more
 * "you must pass `onStep` even if you don't want it" footgun.
 */
export interface CeoEventHandlers {
  /**
   * v2.18+ — receive the abort handle once the session is alive.
   * Without this hook the chat panel's stop button is a no-op
   * (the POST keeps running server-side).
   */
  onAbort?: (abort: () => void) => void;

  /**
   * v2.18+ — flat label+status timeline. Each gateway SSE event
   * produces a `(label, status)` tuple that consumers render as
   * "🔧 read  package.json  running" / "✓ read  package.json  done"
   * timeline rows. The text is a human-readable summary; the
   * structured form lives in `onExecEvent`.
   *
   * Status lifecycle: a tool call fires `('running')` followed
   * by either `('done')` or `('error')`. A text delta fires
   * `('running')` only (no completion event in the current SDK
   * surface).
   */
  onStep?: (label: string, status: 'running' | 'done' | 'error') => void;

  /**
   * v1.0.28-pi+ — structured execution events for the live
   * ToolCard timeline. Carries enough shape for <ChatBubble />'s
   * ToolCard to render the real tool call/result trail. Gateway
   * events have no stable call id, so call↔result pairing is
   * done in the ceoChat slice reducer by matching the latest
   * running call with the same name.
   */
  onExecEvent?: (evt: ExecEvent) => void;

  /**
   * v1.0.32 — full raw SDK event stream. Fires for every event
   * the SDK emits, including lifecycle (`turn_start`,
   * `message_start`) and `text` deltas that the structured
   * callbacks don't currently surface. Use this when you need
   * data the structured callbacks omit.
   *
   * The payload is the raw SDK event object. It's NOT a stable
   * wire format — if the agent-server protocol changes, the
   * `unknown` variant absorbs unknown `type` strings so you can
   * still compile and ship.
   */
  onEvent?: (event: CeoSessionEvent) => void;

  /**
   * ⭐⭐⭐ v1.0.34 / plan 120 —— **回合终态**（服务端权威）。
   *
   * 真机事故（2026-11-14 09:44 截图）：回合在服务端**已经成功结束**
   * （sidecar 日志 `promptEmployee returned success:true`，
   * 会话 JSONL 的最后一条 assistant 消息时间戳 09:42:49），
   * 而界面**一直**停在「进行中 / 处理中…」。
   *
   * 根因：**收敛只挂在「本地 promise settle」这一条通路上**
   * （`useCeoChat` 的 `finally`）⇒ 那一次 IPC 一旦没落地，
   * 就**没有任何**服务端信号能把界面拉回来。
   *
   * ⭐ 服务端**早就**在每回合结束时发 `session.turn_end`
   * （plan 081 的「回合终态必发」）⇒ 前端只是**收得到、不用**。
   *
   * ⇒ 现在把它变成**第二条收敛通路**：收到终态 ⇒ 结束占位 + 标空闲。
   *   （两条通路是「或」的关系：任一到达即收敛 ⇒ 互为兜底。）
   *
   * ⚠️ 只认 `session.turn_end`（**逐回合**的终态），**不认** `status_change{idle}`
   *   —— 后者是**会话级**的空闲信号，会在回合之间/启动时误报 ⇒ 早收敛会
   *   让界面显示「没在跑」而回合其实在跑。
   */
  onTurnEnd?: (info: { outcome?: string; durationMs?: number; unpaired?: number }) => void;
}

/**
 * v1.0.32 — typed event union for `CeoEventHandlers.onEvent`.
 *
 * The variants are deliberately narrow (tool_call / tool_result /
 * text_delta / lifecycle) so the common case is exhaustive. The
 * `unknown` variant catches anything the SDK adds that we haven't
 * categorised yet — callers can switch on it for a "drop unknown
 * events" default, and the TypeScript exhaustiveness check on the
 * known variants doesn't break when new event types are added.
 *
 * Mapping from SDK event types to variants happens once, in
 * `ceo-chat-service.ts:processUserInput` (a `mapRawEvent` helper
 * next to the existing `summarizeArgs` / `summarizeResult`
 * helpers). Tests pin the mapping so the protocol change
 * signal is loud and early.
 */
export type CeoSessionEvent =
  | {
      type: 'tool_call';
      /** Gateway tool name. e.g. `read`, `bash`, `wttr`, `update_plan`. */
      name: string;
      /** Optional structured arguments. SDK may not always include. */
      args?: unknown;
      /** Pre-formatted argument preview for UI display. */
      argsPreview?: string;
      /**
       * v1.0.29 (plan 039) — stable pairing id. The ceoChat
       * slice uses this to pair `tool_call` ↔ `tool_result`
       * deterministically; falls back to `name + argsPreview`
       * heuristic when absent. Always present from v1.0.29's
       * sidecar (`pi-runtime.ts:mapEvent` thread-throughs it).
       */
      toolCallId?: string;
      /** v1.0.29 — per-turn id, informational only. */
      turnId?: string;
    }
  | {
      type: 'tool_result';
      name: string;
      /** Tool result content. String for text outputs, structured for JSON. */
      content: unknown;
      isError?: boolean;
      /** v1.0.29 — see `tool_call.toolCallId`. */
      toolCallId?: string;
      turnId?: string;
    }
  | {
      /**
       * v1.0.29 (plan 039 G2) — streaming tool progress (Pi SDK's
       * `executeToolCallsParallel` emits this for incremental
       * results). Consumer can paint a "🔧 <name> … partial"
       * step row.
       */
      type: 'tool_progress';
      name: string;
      toolCallId?: string;
      partialResult?: unknown;
      isError?: boolean;
    }
  | {
      /**
       * v1.0.29 (plan 039 G3) — defensive case for `tool_event`
       * with an unrecognised `kind`. The sidecar marks these as
       * `tool_unknown` (defensive fall-through) and the renderer
       * keeps the original `rawKind` for debugging. New SDK
       * event types land here first.
       */
      type: 'tool_unknown';
      rawKind: string;
      rawData?: Record<string, unknown> | null;
    }
  | {
      type: 'text_delta';
      /** Incremental text from the streaming LLM response. */
      text: string;
    }
  | {
      /**
       * ⭐ v1.0.33 / fix-44 —— 思考增量（模型的 reasoning）。
       *
       * ⭐⭐ 为什么以前这个变体**不存在**：
       *   侧写一直在发 `{type:'thinking', payload:{text: delta}}`
       *   （`pi-runtime.ts` 的 `thinking_delta` 映射），
       *   但本联合类型里没有对应项 ⇒ 映射函数只能落进 `unknown`
       *   ⇒ 思考内容在界面上**完全不可见**（重载后才有）。
       *   ⇒ 这条不是「新增功能」，是**把既有事实写进契约**。
       */
      type: 'thinking_delta';
      /** Incremental reasoning text from the streaming LLM response. */
      text: string;
    }
  | {
      type: 'lifecycle';
      /** Lifecycle sub-event. New SDK events land here before getting
       *  promoted to a dedicated variant in a future revision. */
      phase:
        | 'turn_start'
        | 'turn_end'
        | 'message_start'
        | 'message_end'
        | 'task_output'
        | 'status_change';
      /**
       * ⭐ v1.0.33 / fix-44 —— 消息的**角色**（`message_start` /
       * `message_end` 才有）。
       *
       * ⭐⭐ 为什么必须带它：Pi SDK 对**工具结果消息**也发
       *   `message_start` / `message_end`（`pi-agent-core` 的
       *   `emitToolResultMessage`）⇒ 「助手消息的边界」与
       *   「工具结果消息的边界」必须分开 ——
       *   不分的话，**每次工具调用都会重开正文 / 收尾思考块**
       *   ⇒ 实时视图与重载视图漂移（思考块数对不上）。
       */
      role?: string;
      /** Optional payload, same shape as the SDK's `event` field. */
      raw?: unknown;
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      type: 'complete';
      finishReason: 'stop' | 'length' | 'tool_calls' | 'abort' | 'error';
    }
  | {
      /**
       * Escape hatch for SDK event types we haven't categorised
       * yet. Callers should handle this as "I don't know what
       * this is, drop it" by default. The structured callbacks
       * (`onStep`, `onExecEvent`) are still the recommended
       * surface for known event types — only use `onEvent` if
       * you need data those don't expose.
       */
      type: 'unknown';
      rawType: string;
      raw: unknown;
    };

/**
 * Re-export the `ExecEvent` type from the upstream
 * `intent-classifier` so consumers of this module can import
 * the event shape without reaching into the stage service
 * directory. Keeps the public surface narrow.
 */
export type { ExecEvent };

// Re-export Employee so callers of this module don't need to
// import from `@clawdao/shared-types` for the HandlerContext
// shape (which this module will soon own).
export type { Employee };
