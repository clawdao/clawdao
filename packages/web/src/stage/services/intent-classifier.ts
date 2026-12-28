/**
 * IntentClassifier — Unified entry point for CEO routing.
 *
 * classifyIntent() is the public API that replaces processUserInput as the CEO's
 * primary input handler. It:
 *   1. Guards against empty employee rosters
 *   2. Delegates to DirectorCore.classify() for rule-based intent detection
 *   3. Dispatches to the correct Handler via Dispatcher.dispatch()
 *   4. Returns a structured ClassifyIntentResult
 *
 * Handlers are stateless and independently testable.
 * Rule-based paths (SWITCH_EMPLOYEE, QUERY_STATUS, DECOMPOSE_TASK) do NOT
 * call any LLM API. Only the LLM_FALLBACK path touches the network.
 */

import type { IntentResult, IntentType } from '../../orgs/director-core';
import type { Employee } from '@clawdao/shared-types';
import type { ModelState } from '../../store/modelSlice';
import type { CeoChatAttachment } from '../../store/slices/ceoChat.slice';
import type { SwitchCommand } from './ceo-chat-service';
import { SwitchHandler } from './handlers/switch-handler';
import { QueryHandler } from './handlers/query-handler';
import { LlmHandler } from './handlers/llm-handler';

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/**
 * v1.0.28-pi — a structured execution event surfaced to the live timeline.
 *
 * The gateway emits tool_call / tool_result with a name but no stable id;
 * the ceoChat slice pairs them by name in reducer order.
 *
 * v1.0.29 (plan 039) — `toolCallId` is now OPTIONALLY carried
 * alongside `name`. When present, the ceoChat slice uses it as
 * the primary pairing key (deterministic, survives parallel
 * calls of the same tool); when absent, the slice falls back to
 * the pre-v1.0.29 `name + argsPreview` heuristic. The `turnId`
 * field is informational only — kept on the wire for logging
 * and for future per-turn grouping.
 *
 * v1.0.29 (plan 039) — new `kind: 'tool_progress'` variant for
 * streaming tool progress (e.g. `read` returning incrementally).
 * The ceoChat slice's reducer just appends it to `msg.toolCalls`
 * (treated as a "running" entry until the matching `tool_result`
 * arrives), and the renderer paints a "running … partial" row
 * in the execSteps timeline.
 */
export type ExecEvent =
  | {
      kind: 'tool_call';
      name: string;
      args?: unknown;
      argsPreview?: string;
      toolCallId?: string;
      turnId?: string;
    }
  | {
      kind: 'tool_result';
      name: string;
      content: unknown;
      isError?: boolean;
      toolCallId?: string;
      turnId?: string;
    }
  | {
      kind: 'tool_progress';
      name: string;
      toolCallId?: string;
      partialResult?: unknown;
      isError?: boolean;
    }
  | {
      /**
       * plan 039 G3 — defensive variant for `tool_event` with
       * unrecognised `kind`. The renderer paints a "🔧 <name>
       * (unknown event)" row so the event isn't silently lost.
       */
      kind: 'tool_unknown';
      rawKind: string;
      rawData?: Record<string, unknown> | null;
    };

/**
 * Context object passed to every handler.
 * The caller (e.g. useCeoChat hook) is responsible for assembling this from
 * Redux state before calling classifyIntent().
 */
export interface HandlerContext {
  /** Raw user input text */
  text: string;
  /**
   * Plan 044 (W1) — the desktop conversation/session id that owns this
   * turn. Forwarded through LlmHandler → processUserInput so tool-result
   * consumers (e.g. `update_plan`) can key plan snapshots to the chat.
   */
  sessionId?: string;
  /** Current employee roster */
  employees: Employee[];
  /** Recent conversation history (for LLM context) */
  messages?: { role: 'user' | 'assistant' | 'system'; content: string }[];
  /** The CEO employee (or null if none is designated) */
  ceo: Employee | null;
  /** Unified model state (single source of truth) */
  modelState: ModelState;
  /**
   * ⚠️ 2026-10-11：`diagnoseNoUsableModel` 需要的三个事实。
   *
   * **刻意全部可选**：它们只在「压根没解析出模型」这一条分支上被读，
   * 而构造 `HandlerContext` 的地方有 3 处（App 语音窗 / 两处 voice hook）。
   * 设成必填会把「补一个字段」变成「改三个调用点」，而后两者拿不到
   * 网关余额 —— 缺省 `undefined` 与「读不到」同义，正好符合 Δ70。
   */
  /** 是否已登录 DDN 账号 */
  loggedIn?: boolean;
  /** 官方算力账本（`officialGateway.balance`；null/undefined = 读不到） */
  gatewayBalance?: { available?: number | null; dailyCap?: number | null; dailyUsed?: number | null } | null;
  /** 官方算力目录同步的归因（`officialGateway.syncReason`） */
  gatewaySyncReason?: import('../../services/llm/llmSetupPrompt').LlmSetupReason | null;
  /**
   * v2.16 — optional attachments uploaded alongside the user message.
   * LLM-aware handlers (currently only `LlmHandler`) forward images as
   * `image` content parts to the model so the user can ask questions
   * about a screenshot, photo, or document.
   */
  attachments?: CeoChatAttachment[];
  /**
   * v2.18 — skills the user pinned in the chat input's SkillSelector.
   * `LlmHandler` forwards them to `processUserInput`, which
   * pre-executes network/date skills before the LLM call and
   * injects the real tool result into the LLM context. The
   * presence of any entry here is the explicit user signal that
   * "I want this skill to run on my next message".
   */
  selectedSkillIds?: string[];
  /**
   * v1.0.32 — event-callback bag (replaces the three independent
   * `onAbort` / `onStep` / `onExecEvent` top-level fields that
   * pre-v1.0.32 callers used). Subscription is automatic: pass
   * at least one of the handlers and `processUserInput`
   * installs the session listener — no more "you must pass
   * `onStep` even if you don't want it" footgun.
   *
   * See `services/im/ceoSessionEvents.ts` for the full design
   * rationale, the `CeoSessionEvent` union shape, and the
   * migration notes from the old top-level fields.
   */
  events?: import('../../services/im/ceoSessionEvents').CeoEventHandlers;
  /**
   * v1.0.27-pi bug 022 — forward to the Pi SDK's `streamingBehavior`
   * option so a second prompt while the previous turn is still
   * settling (cancel-then-retry race) doesn't get rejected with
   * `Agent is already processing`. The FE hook (`useCeoChat.send`)
   * catches `GatewayBusyError` and retries once with
   * `'followUp'`; this field is the wire for that retry.
   */
  streamingBehavior?: 'steer' | 'followUp';
  /**
   * ⭐⭐⭐ v1.0.36 / plan 145 —— 这一轮是不是**发往「不是当前会话」的那一个**。
   *
   * ## 为什么需要它
   *
   * CEO 会话的**工作目录**默认取「**当前应用**」（`resolveSessionCwd()`）。
   * ⇒ 平时没问题：前端在打开某个会话时会把 active project 切到**那个会话
   *   绑定的应用**（见 `ceo-chat.tsx`）⇒ 当前会话的 cwd 天然正确。
   *
   * ⚠️ 但**后台唤醒**打破了这个前提：派工回报落在**发起派工的那个会话**，
   *   而用户此刻可能在看**别的**会话 ⇒ active project 是**别的**应用
   *   ⇒ 这一轮 CEO 会在**错的应用**里干活（还会把员工派到错的应用）。
   *
   * ⇒ 这个标志 = 「按**目标会话自己的绑定**解析工作目录」。
   */
  preferSessionProject?: boolean;
  /**
   * v1.0.27-pi follow-up — per-turn runtime prefs (思考/授权/浏览器),
   * forwarded from the chat input through LlmHandler → processUserInput
   * → the sidecar request (Pi setThinkingLevel / tool gating).
   */
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  allowBrowser?: boolean;
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
}

/**
 * Structured result returned by every handler and by classifyIntent().
 */
export interface ClassifyIntentResult {
  /** The matched intent type */
  type: IntentType;
  /** Params extracted during intent classification */
  params: Record<string, unknown>;
  /** Classification confidence (0-1) */
  confidence: number;
  /** Human-readable reply text */
  reply?: string;
  /**
   * ⭐⭐ v1.0.33 / fix-39 —— **`tasks` / `delegations` / `escalations` 已移除**。
   *
   * 这三个字段是「CEO 派工的前端链路」（`<<tasks>>` / `<<delegate>>` / `<<escalate>>`
   * 标签 → taskQueue）的产物 ⇒ 它们存在，就意味着「CEO 有两套派工机制」。
   * fix-39 保留 sidecar 原生 `dispatch_to_employee` 作为**唯一**派工机制
   * ⇒ CEO 回合**不再**产出任何可执行任务 ⇒ 这三个字段没有存在意义。
   *
   * ⚠️ 「CEO 派工 ⇒ 一次执行」是本项目的不变量（见 fix-39 plan §2.1 / I1）。
   */
  /** Employee switch command (only set by SwitchHandler) */
  command?: SwitchCommand;
  /** Scheduled task commands parsed from LLM reply (for task center) */
  scheduledTasks?: import('./ceo-chat-service').ScheduledTaskCommand[];
  /** Whether this result required an LLM API call */
  llmCalled?: boolean;
}

/**
 * Handler interface — every handler implements this.
 */
export interface Handler {
  handle(intent: IntentResult, context: HandlerContext): Promise<ClassifyIntentResult>;
}

// ---------------------------------------------------------------------------
// Dispatcher — routes IntentResults to the appropriate handler
// ---------------------------------------------------------------------------

/**
 * Stateless dispatcher that maps intent types to handlers.
 * Handlers are created per-request (lightweight, no state).
 */
export class Dispatcher {
  static dispatch(intent: IntentResult, context: HandlerContext): Promise<ClassifyIntentResult> {
    switch (intent.intentType) {
      case 'SWITCH_EMPLOYEE':
        return new SwitchHandler().handle(intent, context);
      case 'QUERY_STATUS':
        return new QueryHandler().handle(intent, context);
      case 'LLM_FALLBACK':
        return new LlmHandler().handle(intent, context);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Classify the user's intent and handle it.
 *
 * This is the CEO's primary input handler. It replaces direct calls to
 * processUserInput() for external consumers.
 *
 * @param text    The raw user input
 * @param context HandlerContext with employees, provider info, etc.
 *
 * @example
 * ```ts
 * const context: HandlerContext = {
 *   text: '切换到大壮',
 *   employees,
 *   ceo: getCeoEmployee(employees),
 *   llmEntries,
 *   activeProvider,
 *   providers,
 * };
 * const result = await classifyIntent(text, context);
 * // result.reply === '已切换到大壮'
 * ```
 */
export async function classifyIntent(
  text: string,
  context: HandlerContext,
): Promise<ClassifyIntentResult> {
  // 废弃规则匹配后，text 参数仅用于与 context.text 同步校验
  const effectiveText = text || context.text;
  if (effectiveText !== context.text) {
    context = { ...context, text: effectiveText };
  }

  // Guard: empty roster
  if (context.employees.length === 0) {
    return {
      type: 'LLM_FALLBACK',
      params: {},
      confidence: 0,
      reply: '当前没有可用的团队成员，请添加团队成员后再试。',
      llmCalled: false,
    };
  }

  // 废弃规则匹配，所有请求都走 LLM 调度
  const intent: IntentResult = {
    intentType: 'LLM_FALLBACK',
    confidence: 0,
    params: {},
  };

  return Dispatcher.dispatch(intent, context);
}
