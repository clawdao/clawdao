/**
 * LLM Service Types
 * Unified type definitions for the ai-sdk-based LLM layer.
 */

import type { ProviderConfig, ModelEntry } from './catalog.js';
import type { ContentBlock } from './contentBlock';

/**
 * Supported message content parts for multi-modal conversations.
 *
 * v1.0.30 — onion refactor. `ContentPart` 重新指向 pi-ai 真值源
 * `ContentBlock`（裸 base64 + mimeType）,旧版 data URL 形状彻底作废。
 * 旧名 `TextContentPart` / `ImageContentPart` / `ContentPart` 保留作
 * 兼容 alias,只在新代码里用 `ContentBlock`。
 * 详见 `services/llm/contentBlock.ts`。
 */
export type {
  TextContentBlock as TextContentPart,
  ImageContentBlock as ImageContentPart,
  ContentBlock as ContentPart,
} from './contentBlock';
// self-re-export 不允许,直接 import 后再 re-export 给下游
export type { ContentBlock };

/**
 * Chat message compatible with pi-ai UserMessage format.
 *
 * `content` 扩为 `string | ContentBlock[]` 后,wire 层不再拍扁,直接
 * 透传到 pi-ai SDK；任何中途把 image part 转成字符串占位符的代码（如
 * 旧 `flattenContent`）都视为 bug,应删除。
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentBlock[];
  /**
   * Optional tool-call id (for 'tool' role messages from LLM-driven
   * function calling — matches the LLM-side tool_call_id).
   */
  toolCallId?: string;
  /** Optional tool name (for 'tool' role messages). */
  toolName?: string;
}

/** LLM-side tool definition for native function calling (forward-compat). */
export interface LLMToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** Native LLM tool call (returned by sidecar when it supports tools). */
export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** JSON-encoded arguments string. */
    arguments: string;
  };
}

/**
 * Options for a single chat completion call.
 */
export interface ChatOptions {
  /** Provider configuration (from Redux providerSlice) */
  provider: ProviderConfig;
  /**
   * v1.0.27-pi D — Explicit API protocol override (e.g. "anthropic-messages",
   * "openai-completions", "google-generative-ai"). When set, this is
   * forwarded to the agent-server with the chat request so pi-ai's
   * `getModel()` lookup uses the right protocol regardless of what the
   * catalog model entry would default to. Falls back to the model's
   * canonical `api` (from pi-ai) when unset.
   *
   * Why: a model like MiniMax-M3 is served via Anthropic Messages on
   * the CN endpoint (https://api.minimaxi.com/anthropic) but the
   * OpenAI-compatible /v1 baseUrl is what the picker shows by default.
   * Without an explicit override, the chat would be routed to the
   * wrong protocol and fail with a confusing 404. The form now
   * surfaces this as a dropdown next to the baseUrl field.
   */
  api?: string;
  /** Model ID to use */
  model: string;
  /** Conversation messages */
  messages: ChatMessage[];
  /**
   * Sampling temperature (0-2).
   *
   * v1.0.25 fix-llm-chat-params: kept on the top-level ChatOptions for
   * backwards compatibility with existing callers. Internally `buildRequest`
   * moves this into the `chatParams` map and runs it through
   * `resolveChatParams()` so per-model `chatParams.temperature` (e.g.
   * Kimi Coding's hard `1`) can override user-supplied values via
   * adaptive retry. New code should prefer `chatParams.temperature`.
   */
  temperature?: number;
  /**
   * Maximum tokens to generate. Same migration story as `temperature` —
   * prefer `chatParams.max_tokens`.
   */
  maxTokens?: number;
  /**
   * Optional list of tools the LLM can invoke via native function calling
   * (OpenAI / Anthropic / Qwen / DeepSeek all support this). When the
   * sidecar (Pi Gateway) has been upgraded to forward `tools` to the
   * provider, the LLM may return `tool_calls` in its response.
   *
   * Until the sidecar supports this, callers should rely on the text-tag
   * fallback (`<<tool:server.tool args={...}>>`) via `chatWithToolLoop`.
   */
  tools?: LLMToolDefinition[];

  /**
   * v1.0.25 fix-llm-chat-params — Per-call chat params (highest priority
   * in the 3-layer merge). Use this for business intent (e.g. cron
   * classifier wants `temperature: 0`) without going through the model
   * defaults layer.
   *
   * Keys: see `CHAT_PARAM_KEYS` in `services/chatParams.ts`. Undefined
   * defers to the next layer; explicit `false` / `0` / `""` does override.
   */
  chatParams?: Record<string, unknown>;
  /**
   * v1.0.25 fix-llm-chat-params — ModelEntry used for resolution. When
   * supplied, the entry's `chatParams` provide per-model safety defaults
   * (lowest priority). Optional for backwards compatibility — when missing,
   * only the `chatParams` field on `ChatOptions` is used.
   */
  modelEntry?: ModelEntry;
  /**
   * v1.0.25 fix-llm-chat-params — User settings overrides (middle priority).
   * Persisted in Redux/SQLite from the ModelTab UI. Typically the result
   * of `selectEffectiveChatParams(state, entryId)`.
   */
  userOverrides?: Record<string, unknown>;
  /**
   * Plan 037-A — per-call timeout (ms) for the sidecar `/api/llm/chat`
   * round-trip, implemented via `AbortSignal.timeout`. When unset the
   * call has no explicit timeout (legacy behavior). A timeout surfaces
   * as an error whose message contains 「超时」 (see retry.ts).
   */
  timeoutMs?: number;
  /**
   * 用户**主动**取消（点「停止」）的信号。
   *
   * plan 065 W3.5 / Δ117：这一项**必须挂在 `ChatOptions` 而不是
   * `StreamChatOptions`** —— `streamChat` 的降级支 `streamViaNonStreaming()`
   * 会转调 `chat()`，而 signal 在那一跳原本被整个丢掉（`callGatewayOnce`
   * 只造自己的 `AbortSignal.timeout`），于是「停止」在降级模式下完全无效：
   * 连接不断、sidecar 继续生成、**上游继续烧 token**。
   *
   * 链路：`abort()` ⇒ fetch 断连 ⇒ sidecar `c.req.raw.signal` 触发
   * ⇒ `createSseResponse` 中止上游 provider 调用（`llm-sse.ts`）。
   *
   * ⚠️ 刻意**不**用 `AbortSignal.any([timeout, caller])`：它要 Safari 17.4+，
   * 而本仓已经背着 Safari 16 兼容欠账（Δ102），不该再叠一个运行时门槛。
   * `retry.ts` 的 `composeAttemptSignal` 手写合成，顺带保住**错误归因**
   * （超时 = `TimeoutError`，用户取消 = `AbortError` —— 这两者必须分得开，
   * 否则「取消」会被报成「超时」，而按那条提示用户会合理地再点一次重试）。
   */
  signal?: AbortSignal;
  /**
   * plan 065 §0.0 Δ37 — 官方网关幂等键（调用级 UUID）。
   *
   * 不传时由 buildRoutedRequest 自动生成（仅官方网关）；
   * 传了就用你的——同一逻辑动作里的多次 chat() 调用
   * 要共用一个键（上层自己做了重试时就必须这样）。
   *
   * 粒度是**一次模型调用**，不是「一个用户回合」：CEO 编排下一个回合
   * 会展开成很多次模型调用，它们本来就应该各记一笔。
   */
  idempotencyKey?: string;
  /**
   * plan 065 G-11「按会话」—— 当前对话的 session key（`clawdao:ceo:*` 等）。
   *
   * 只对**官方网关**有意义：它会被透传成 `x-clawdao-session-id` 头，
   * 服务端据此按会话聚合算力消耗。第三方厂商**不接收**这个头
   * （那是我们的内部标识，发出去等于泄露内部结构）。
   */
  sessionId?: string;
}

/**
 * Plan 037-A — options for a single embeddings call (OpenAI-compatible
 * `POST {baseUrl}/embeddings`). Shares the same provider/baseUrl/apiKey
 * resolution path as chat (`resolveProviderRoute` in client.ts).
 */
export interface EmbedOptions {
  /** Provider configuration (same source as ChatOptions.provider) */
  provider: ProviderConfig;
  /** Embedding model ID (resolved entry model — never hardcoded) */
  model: string;
  /** Inputs to embed (one vector per input, order preserved) */
  input: string[];
  /** Per-call timeout (ms); see ChatOptions.timeoutMs */
  timeoutMs?: number;
}

/** Result of an embeddings call. */
export interface EmbedResult {
  vectors: number[][];
  usage?: {
    promptTokens: number;
    totalTokens: number;
  };
}

/**
 * Options for streaming chat completion.
 */
export interface StreamChatOptions extends ChatOptions {
  // ⚠️ `signal` **刻意不在这里重复声明**（Δ117）：它现在住在 `ChatOptions` 上。
  //   之前只声明在这里，于是 `streamChat` 用得上、`chat()` 拿不到 ——
  //   而 `streamChat` 的降级支正是转调 `chat()`，断点就在两者的差集里。
  //   一份声明 = 单一机制：谁调 `ChatOptions` 都自带取消能力。
  //
  //   历史备注（仍成立，解释「为什么以前不需要」）：非流式是一次往返，
  //   点「停止」时请求反正很快自己结束；流式下一段长回答可能跑上一分钟 ——
  //   只置 flag 不真正断连，**上游会继续生成、token 会继续烧**。
  /** Callback invoked on each text chunk */
  onChunk: (text: string) => void;
  /** Callback invoked when stream finishes */
  onFinish?: (fullText: string) => void;
  /** Callback invoked on error */
  onError?: (error: Error) => void;
}

/**
 * Result of a chat completion.
 */
export interface ChatResult {
  text: string;
  /**
   * Native tool calls returned by the LLM (only when sidecar supports
   * function calling AND ChatOptions.tools was passed). Empty array means
   * no tool calls in this response.
   */
  toolCalls?: LLMToolCall[];
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}
// Vite/esbuild returns empty content when a .ts file is 100% types, breaking
// ESM imports downstream (the browser fails to parse Content-Length: 0 with
// a "module is empty" SyntaxError, and the whole app stalls on splash).
// This runtime marker keeps the file as a valid ES module. See AGENTS.md
// for the broader "100%-types-file workaround" — for now this single line
// fixes the regression. A cleaner fix (move types to a .d.ts file) is
// tracked separately.
export const __TYPES_MODULE_MARKER = true;
