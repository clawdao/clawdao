/**
 * src/pi-chat.ts — Unified LLM chat via pi-ai
 *
 * Replaces the per-provider hand-rolled HTTP calls in pi-runtime.ts
 * (callAnthropic / callOpenAI / callDeepSeek / callGemini / callOllama).
 *
 * Strategy:
 *   1. pi-ai's `getModel(provider, modelId)` returns a Model<Api> with the
 *      correct `api` field ("anthropic-messages" / "openai-completions" / etc.)
 *      and the provider's official baseUrl.
 *   2. `getApiProvider(api).streamSimple()` runs the unified streaming call.
 *   3. For OpenAI-compatible local servers (ollama / lmstudio / vllm /
 *      custom), we synthesize a Model<"openai-completions"> with the
 *      user-supplied baseUrl and run it through the same code path.
 *   4. Custom providers (user-added in ModelTab UI, not in pi-ai's catalog)
 *      are treated the same way — model is synthesized with the user baseUrl.
 *
 * No provider-specific fetch code lives here. All HTTP, retries, streaming,
 * cache-control, thinking, and tool-call handling come from pi-ai.
 */

import { registerBuiltInApiProviders } from '@earendil-works/pi-ai/compat';
import {
  getModel,
  getModels,
  getApiProvider,
} from '@earendil-works/pi-ai/compat';
import {
  // v1.0.33 / plan 072 B2 —— pi-ai 1.3.0 起，provider 的入参从
  // `Context` 改成了 `TranscriptContext`：**系统提示词与工具声明改由
  // messages 承载**（`Context` 顶层字段不再被 provider 读取）。
  //
  // ⭐ 不做这次归一化的后果不是「类型报错」而是**运行时静默丢系统提示词**
  // —— CEO 的人设 / 规则全部消失，而请求照常 200。
  //
  // `normalizeContext()` 是 pi-ai 唯一允许产出 `TranscriptContext` 的入口
  // （见 pi-ai `dist/utils/transcript.ts`）。
  normalizeContext,
} from '@earendil-works/pi-ai';
import type {
  Api,
  AssistantMessageEvent,
  Context,
  ImageContent,
  Message,
  Model,
  TextContent,
} from '@earendil-works/pi-ai';
// Plan 037-B — synthesizer + non-chat baseUrl guard extracted to
// pi-chat-utils.ts so pi-runtime.resolvePinnedModel can share them.
// v1.0.30 — +patchModelInputCapability for catalog drift (MiniMax-M2.x).
import {
  apiProtocolFamily,
  baseUrlProtocolFamily,
  isEndpointCompatibleWithApi,
  isNonChatBaseUrl,
  patchModelInputCapability,
  synthesizeModel,
} from './pi-chat-utils';

// One-shot registration of built-in providers (Anthropic, OpenAI, Google,
// Mistral, Azure, OpenAI-Codex, OpenAI-Responses, Google-Vertex).
let _builtInsRegistered = false;
function ensureBuiltInsRegistered(): void {
  if (_builtInsRegistered) return;
  registerBuiltInApiProviders();
  _builtInsRegistered = true;
}

// ── public types ───────────────────────────────────────────────────────

/**
 * v1.0.30 — onion refactor. Wire `messages[].content` 扩为
 * `string | (TextContent | ImageContent)[]`，与 pi-ai `UserMessage.content`
 * 形状一致。任何中途"拍扁 image part 为文本占位符"的代码都视为 onion
 * 违规，已删除。renderer 端用 `services/llm/contentBlock.ts::ContentBlock`
 * （形状与本联合完全相同）构造，最终在这里原样喂给 pi-ai。
 */
export interface ChatOptions {
  /** Provider id — known to pi-ai (e.g. "anthropic", "openai", "deepseek")
   *  OR a user-defined id for OpenAI-compatible servers (e.g. "ollama"). */
  provider: string;
  model: string;
  messages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string | (TextContent | ImageContent)[];
  }>;
  /** Optional API key override; if absent, pi-ai falls back to env vars. */
  apiKey?: string;
  /** Optional baseUrl override; required for ollama/lmstudio/custom. */
  baseUrl?: string;
  /**
   * v1.0.27-pi D — explicit API protocol override. When set,
   * `resolveModel` synthesizes the model with this `api` instead of
   * the catalog default. Optional; falls back to pi-ai's catalog
   * lookup. Used by the renderer's "API 协议" dropdown so a model
   * like MiniMax-M3 (served via Anthropic Messages on the CN
   * endpoint https://api.minimaxi.com/anthropic) can be routed
   * correctly when the OpenAI-compatible /v1 baseUrl is what the
   * picker shows by default.
   */
  api?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * plan 065 §0.0 Δ37 — 官方网关的**幂等键**（turn/调用级 UUID）。
   *
   * 走 **`x-idempotency-key` 请求头**而不是 body 字段，两个原因：
   *   1. pi-ai 的 `StreamOptions.headers` 原生支持自定义头
   *      （`ProviderHeaders = Record<string, string | null>`，
   *      「与厂商默认头合并，调用方值覆盖默认」），**不需要改 pi-ai**；
   *   2. 语义上幂等键就属于头（body 留给模型参数）。
   *
   * 服务端 `app/controller/ai/openaiCompat.js` 两个渠道都读：
   * `body.idempotency_key || x-idempotency-key || requestId`。
   *
   * ⚠️ **只对官方网关有意义**。发给第三方厂商（OpenAI / Anthropic / …）
   * 会把我们的内部调用 id 泄露给它们，所以调用方（渲染层）负责按 provider 判断，
   * 这里不做判断 —— sidecar 对「谁是官方网关」零认知（那是渲染层的 ModelEntry 概念）。
   */
  idempotencyKey?: string;

  /**
   * plan 065 G-11「按会话」—— 一段对话的 id。
   *
   * ⭐ **为什么必须走请求头、而不是 body**：这条是 ClawDao 的**主**聊天路径
   *   （Pi SDK → `apiProvider.streamSimple`），OpenAI 兼容的请求体由 pi-ai
   *   构造并序列化，我们**加不进自定义字段**。而 `streamSimple` 支持
   *   `headers`（幂等键正是这么发的），所以会话 id 走 `x-clawdao-session-id`。
   *
   * 服务端 `app/controller/ai/openaiCompat.js` 会把这个头归一到 body.sessionId，
   * 于是「AI 会话续接」与「权益账本按会话分桶」**共用同一个值**，
   * 不会出现两处各读一个字段、只覆盖一半的情况。
   *
   * 与 idempotencyKey 同样的纪律：**空值绝不能发**。
   * 发 `''` 等于宣称「这是个空会话 id」，而服务端会把空白归一成 `null`（= 匿名）——
   * 行为正确，但白白引入一个「看起来发了、实际没生效」的状态。
   *
   * ⚠️ 同样**只对官方网关有意义**：第三方厂商既不需要这个内部标识，
   *   收到也只会当成未知头丢掉。调用方（渲染层）负责按 provider 判断。
   */
  sessionId?: string;
}

export interface ChatResult {
  success: boolean;
  text?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  error?: string;
}

// ── known local-OpenAI-compatible providers ───────────────────────────

/** Default baseUrls for local-OpenAI-compatible servers when the user
 *  doesn't specify one. Users can override per-provider in the UI. */
const LOCAL_OPENAI_DEFAULTS: Record<string, string> = {
  ollama: 'http://localhost:11434/v1',
  lmstudio: 'http://localhost:1234/v1',
  vllm: 'http://localhost:8000/v1',
};

function isLocalOpenAIProvider(provider: string): boolean {
  return normalizeProvider(provider) in LOCAL_OPENAI_DEFAULTS;
}

/**
 * Normalize provider names from the UI (display strings like "OpenAI",
 * "Anthropic", "LM Studio", "硅基流动") to ids pi-ai recognizes
 * ("openai", "anthropic", "lmstudio", or pass-through for custom).
 */
function normalizeProvider(provider: string): string {
  const slug = provider.toLowerCase().replace(/\s+/g, '');
  // Hard-coded UI-name → pi-ai id mappings.
  const aliasMap: Record<string, string> = {
    openai: 'openai',
    anthropic: 'anthropic',
    claude: 'anthropic',
    deepseek: 'deepseek',
    gemini: 'google',
    google: 'google',
    qwen: 'openai',  // dashscope-compatible — handled via baseUrl override
    openrouter: 'openrouter',
    ollama: 'ollama',
    lmstudio: 'lmstudio',
    'lm-studio': 'lmstudio',
    vllm: 'vllm',
    moonshotai: 'moonshotai',
    moonshot: 'moonshotai',
    mistral: 'mistral',
    xai: 'xai',
    groq: 'groq',
    cerebras: 'cerebras',
    fireworks: 'fireworks',
    together: 'together',
    huggingface: 'huggingface',
    minimax: 'minimax',
    'minimax-cn': 'minimax-cn',
    zai: 'zai',
  };
  return aliasMap[slug] ?? slug;
}

// ── model resolution ───────────────────────────────────────────────────

/**
 * Resolve a Model<Api> for the chat call. Three paths:
 *   1. Provider is known to pi-ai and the model id matches: use getModel().
 *      Optionally override the baseUrl when the user has configured one.
 *   2. Provider is a local-OpenAI-compatible server: synthesize a
 *      Model<"openai-completions"> with the user's baseUrl.
 *   3. Provider is fully custom (user-added): synthesize a
 *      Model<"openai-completions"> with the user's baseUrl.
 */
function resolveModel(opts: ChatOptions): Model<Api> {
  const { provider, model: modelId, baseUrl, api: apiOverride } = opts;
  const normalized = normalizeProvider(provider);

  // Path 1: pi-ai catalog hit.
  try {
    const piModel = getModel(normalized as Parameters<typeof getModel>[0], modelId as never);
    if (piModel) {
      // Honor user-supplied baseUrl (e.g. proxy or self-hosted endpoint).
      // BUT skip the override when the user's baseUrl is clearly for a
      // non-chat API (e.g., video generation or image generation endpoints).
      // This prevents video-gen URLs like "https://api.minimaxi.com/v1/video_generation"
      // from being used as the chat endpoint, which would cause 404/401 errors.
      let resolved: Model<Api> = piModel as Model<Api>;
      // ── ⭐ v1.0.33 / 2026-10-21 用户实测：端点与协议必须**成对** ──────
      //
      // 过去 baseUrl 与 api 是**独立**覆盖的 ⇒ 只带 baseUrl 时会产出
      // 「anthropic wire ＋ OpenAI 端点」的混搭 ⇒ SDK 拼出
      // `https://<host>/v1/messages` ⇒ 上游 404 page not found。
      // 判据与 `pi-runtime.resolvePinnedModel` 完全一致（同一守卫，
      // coding-standards §10 单一机制）。
      if (baseUrl && baseUrl !== resolved.baseUrl) {
        if (!isNonChatBaseUrl(baseUrl)) {
          if (apiOverride || isEndpointCompatibleWithApi(resolved.api, baseUrl)) {
            resolved = { ...resolved, baseUrl };
          } else {
            console.warn(
              `[pi-chat] 忽略不配套的 baseUrl 覆盖：${normalized}/${modelId} 的协议是 ` +
              `${resolved.api}（需 ${apiProtocolFamily(resolved.api)} 族端点），而给的是 ` +
              `${baseUrl}（${baseUrlProtocolFamily(baseUrl)} 族）⇒ 混搭会拼出 404 路径。` +
              `保留目录端点 ${resolved.baseUrl}。`,
            );
          }
        }
      }
      // v1.0.27-pi D — explicit API protocol override from the
      // renderer's "API 协议" dropdown. Synthesize a copy of the
      // model with the requested `api` so pi-ai uses the right
      // wire format. Falls back to the catalog default when unset.
      if (apiOverride && apiOverride !== resolved.api) {
        if (baseUrl || isEndpointCompatibleWithApi(apiOverride, resolved.baseUrl)) {
          resolved = { ...resolved, api: apiOverride as Api };
        } else {
          console.warn(
            `[pi-chat] 忽略不配套的 api 覆盖：${normalized}/${modelId} 的端点 ` +
            `${resolved.baseUrl} 是 ${baseUrlProtocolFamily(resolved.baseUrl)} 族，而给的协议是 ` +
            `${apiOverride}（需 ${apiProtocolFamily(apiOverride)} 族端点）⇒ 混搭会拼出 404 路径。` +
            `保留目录协议 ${resolved.api}。`,
          );
        }
      }
      // v1.0.30 — catalog drift patch (see pi-chat-utils.patchModelInputCapability).
      return patchModelInputCapability(resolved);
    }
  } catch {
    // Fall through to synthesized model.
  }

  // Path 2 + 3: synthesize as OpenAI-compatible.
  const effectiveBaseUrl =
    baseUrl ||
    LOCAL_OPENAI_DEFAULTS[normalized] ||
    (() => {
      throw new Error(
        `Provider "${provider}" is not in pi-ai's catalog and no baseUrl was provided. ` +
          `Configure baseUrl in Settings → 模型管理.`,
      );
    })();

  return synthesizeModel(normalized, modelId, { baseUrl: effectiveBaseUrl });
}

// ── message conversion ────────────────────────────────────────────────

function toPiMessages(
  msgs: ChatOptions['messages'],
): { systemPrompt?: string; messages: Message[] } {
  let systemPrompt: string | undefined;
  const messages: Message[] = [];

  for (const m of msgs) {
    if (m.role === 'system') {
      // pi-ai accepts at most one systemPrompt at the Context level.
      // Concatenate multiple system messages.
      // 系统消息不支持 ContentPart[]（pi-ai AssistantMessage 也只接受
      // systemPrompt string），如果传了非法类型,降级成 JSON dump。
      systemPrompt = systemPrompt
        ? `${systemPrompt}\n\n${stringifyContentForSystem(m.content)}`
        : stringifyContentForSystem(m.content);
      continue;
    }
    if (m.role === 'user') {
      // v1.0.30 — onion 透传。`m.content` 直接给 pi-ai `UserMessage.content`
      // （类型 `string | (TextContent | ImageContent)[]`，与 ContentBlock
      // 形状一致）。中途不拍扁。
      messages.push({ role: 'user', content: m.content, timestamp: 0 });
    } else {
      // assistant 消息走 stream 重新拼装,这里只放占位以满足
      // `Message` 联合类型。LLM 真正返回的 AssistantMessage 由
      // pi-ai 自己产生,这个 placeholder 不会被 wire（chat/streamSimple
      // 只用 user/system + 历史 assistant；本函数当前 caller 不传
      // assistant 进 messages,所以这个分支实际是防御性的）。
      const text = typeof m.content === 'string' ? m.content : '';
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text }],
        api: 'openai-completions',
        provider: 'unknown',
        model: '',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: 0,
      });
    }
  }
  return { systemPrompt, messages };
}

/**
 * system prompt 只接受 string。如果上游传了 ContentPart[]（不规范用法,
 * 因为 system 消息本就不该带图），降级成 JSON dump 防止整轮崩溃。
 * 正常路径下 system 消息的 content 都是 string，零开销。
 */
function stringifyContentForSystem(
  content: string | (TextContent | ImageContent)[],
): string {
  if (typeof content === 'string') return content;
  // 仅在异常路径执行；image blocks 不会出现在 system 消息里
  return JSON.stringify(content);
}

// ── public chat() ─────────────────────────────────────────────────────

/**
 * Non-streaming chat call: drains the pi-ai event stream and returns
 * the assembled final text + usage. Errors map to {success: false, error}.
 */
/**
 * 组装发往官方网关的自定义请求头（plan 065 Δ130 / G-11）。
 *
 * 两个调用点（`chat` 与 `chatStream`）**共用**这一个函数 ——
 * 它们曾经各自内联同一份 `idempotencyKey ? {...} : undefined`，
 * 两份拷贝迟早会只改一处。加上 `sessionId` 让这个风险从「可能」变成「必然」，
 * 所以先抽出来。
 *
 * ⚠️ 空值一律**不发**（不是发空串）：
 *   `undefined` = 这个 provider 不需要这个头；
 *   发 `''` 则是「宣称这是个空值」，服务端会把它归一成匿名 ——
 *   行为其实也对，但引入了「看起来发了、实际没生效」的中间状态。
 *
 * @returns 没有任何可发头时返回 `undefined`（而不是空对象），
 *          免得 pi-ai 收到一个空的 `headers` 覆盖掉它自己的默认头。
 */
function buildGatewayHeaders(opts: ChatOptions): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  if (opts.idempotencyKey) headers['x-idempotency-key'] = opts.idempotencyKey;
  const sessionId = opts.sessionId?.trim();
  if (sessionId) headers['x-clawdao-session-id'] = sessionId;
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export async function chat(opts: ChatOptions): Promise<ChatResult> {
  ensureBuiltInsRegistered();

  let model: Model<Api>;
  try {
    model = resolveModel(opts);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }

  console.log(`[pi-chat] resolved model: id=${model.id}, api=${model.api}, provider=${model.provider}, baseUrl=${model.baseUrl}`);

  const apiProvider = getApiProvider(model.api);
  if (!apiProvider) {
    return {
      success: false,
      error: `pi-ai has no registered provider for api "${model.api}". ` +
        `Call registerBuiltInApiProviders() at startup.`,
    };
  }

  const { systemPrompt, messages } = toPiMessages(opts.messages);
  const context: Context = { systemPrompt, messages };
  // v1.0.33 / plan 072 B2 —— 归一化成 `TranscriptContext`（系统提示词
  // 变成首条 system message）。见 import 处的说明。
  const transcript = normalizeContext(context);

  try {
    const stream = apiProvider.streamSimple(model, transcript, {
      apiKey: opts.apiKey,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      signal: opts.signal,
      // plan 065 Δ37 — 官方网关幂等键（chat 与 chatStream 共用同一个 opts）。
      // 空串/undefined 都要**完全不发这个头**：发空值等于宣称「这是个合法的空幂等键」，
      // 而网关那边 `String(x || requestId)` 会退化成随机 requestId ——
      // 行为正确，但白白引入一个「看起来有、实际没生效」的状态。
      headers: buildGatewayHeaders(opts),
    });

    let text = '';
    let finalEvent: AssistantMessageEvent | null = null;

    for await (const event of stream) {
      if (event.type === 'text_delta') {
        text += event.delta;
      } else if (event.type === 'done' || event.type === 'error') {
        finalEvent = event;
      }
    }

    if (!finalEvent) {
      return { success: false, error: 'Stream ended without a done/error event' };
    }

    if (finalEvent.type === 'error') {
      return {
        success: false,
        error: finalEvent.error.errorMessage || 'Unknown error from pi-ai',
      };
    }

    const usage = finalEvent.message.usage;
    return {
      success: true,
      text,
      usage: {
        promptTokens: usage.input,
        completionTokens: usage.output,
        totalTokens: usage.totalTokens,
      },
    };
  } catch (err) {
    return mapError(err);
  }
}

/**
 * Streaming variant. Each text delta is sent via onChunk; the final
 * ChatResult is returned when the stream completes.
 */
export async function streamChat(
  opts: ChatOptions,
  onChunk: (delta: string) => void,
): Promise<ChatResult> {
  ensureBuiltInsRegistered();

  let model: Model<Api>;
  try {
    model = resolveModel(opts);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }

  const apiProvider = getApiProvider(model.api);
  if (!apiProvider) {
    return { success: false, error: `No provider registered for api "${model.api}"` };
  }

  const { systemPrompt, messages } = toPiMessages(opts.messages);
  const context: Context = { systemPrompt, messages };
  // v1.0.33 / plan 072 B2 —— 归一化成 `TranscriptContext`（系统提示词
  // 变成首条 system message）。见 import 处的说明。
  const transcript = normalizeContext(context);

  try {
    const stream = apiProvider.streamSimple(model, transcript, {
      apiKey: opts.apiKey,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      signal: opts.signal,
      // plan 065 Δ37 — 官方网关幂等键（chat 与 chatStream 共用同一个 opts）。
      // 空串/undefined 都要**完全不发这个头**：发空值等于宣称「这是个合法的空幂等键」，
      // 而网关那边 `String(x || requestId)` 会退化成随机 requestId ——
      // 行为正确，但白白引入一个「看起来有、实际没生效」的状态。
      headers: buildGatewayHeaders(opts),
    });

    let text = '';
    let finalEvent: AssistantMessageEvent | null = null;

    for await (const event of stream) {
      if (event.type === 'text_delta') {
        text += event.delta;
        onChunk(event.delta);
      } else if (event.type === 'done' || event.type === 'error') {
        finalEvent = event;
      }
    }

    if (!finalEvent) {
      return { success: false, error: 'Stream ended without a done/error event' };
    }
    if (finalEvent.type === 'error') {
      return { success: false, error: finalEvent.error.errorMessage || 'Unknown error' };
    }

    const usage = finalEvent.message.usage;
    return {
      success: true,
      text,
      usage: {
        promptTokens: usage.input,
        completionTokens: usage.output,
        totalTokens: usage.totalTokens,
      },
    };
  } catch (err) {
    return mapError(err);
  }
}

// ── error normalization ───────────────────────────────────────────────
//
// Pass-through: return the raw `err.message` so the renderer can see
// whatever pi-ai/pi-mono produced. Earlier we decorated with "认证失败",
// "请求过于频繁", etc., but those prefixes obscured the real cause and
// made it impossible to know whether a "not configured" complaint came
// from pi-ai's auth check, the user's typed key, or a missing model id.

function mapError(err: unknown): ChatResult {
  const msg = err instanceof Error ? err.message : String(err);
  return { success: false, error: msg };
}

// ── provider catalog (for UI dropdowns) ───────────────────────────────

export interface ProviderInfo {
  id: string;
  isLocal: boolean;
  defaultBaseUrl?: string;
  models: Array<{ id: string; name: string; contextWindow: number }>;
}

/**
 * List all providers known to pi-ai plus the predefined local-OpenAI
 * providers. The ModelTab UI uses this to render the provider picker
 * instead of maintaining its own BUILTIN_MODEL_TEMPLATES table.
 *
 * ponytail: the KnownProvider union in @earendil-works/pi-ai ships 30+
 * providers. Rather than maintain a separate hardcoded list here (which
 * drifts out of sync whenever Pi adds a new built-in), we enumerate the
 * live union at runtime by reading the registered api-provider list and
 * matching it against `getEnvApiKey`. The hardcoded fallback below is
 * only used if the runtime probe returns nothing (e.g. the bundled pi-ai
 * version doesn't expose getApiProviders for some reason).
 */
export function listProviders(): ProviderInfo[] {
  ensureBuiltInsRegistered();
  const out: ProviderInfo[] = [];
  const seen = new Set<string>();

  // 1. Live probe — iterate the union of every provider id pi-ai knows.
  //    `getEnvApiKey` accepts the full KnownProvider union; calling it
  //    with each candidate id is cheap (no I/O — just an env lookup).
  //    We probe with both the canonical id and the lowercase form so we
  //    don't miss any case-variant from pi-ai's internal registry.
  const KNOWN_FALLBACK: string[] = [
    'amazon-bedrock', 'anthropic', 'azure-openai-responses', 'cerebras',
    'cloudflare-ai-gateway', 'cloudflare-workers-ai', 'deepseek', 'fireworks',
    'github-copilot', 'google', 'google-vertex', 'groq', 'huggingface',
    'kimi-coding', 'minimax', 'minimax-cn', 'mistral', 'moonshotai',
    'moonshotai-cn', 'openai', 'openai-codex', 'opencode', 'opencode-go',
    'openrouter', 'together', 'vercel-ai-gateway', 'xai', 'zai',
    'xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-ams',
    'xiaomi-token-plan-sgp',
    // v1.0.40 / plan 196 P2-8 —— pi-ai 1.10.0 内置（1.3.0 起就有，只是
    // 渲染层没收录）。收录后 `/api/llm/providers` 才带得出它的 19 个模型，
    // 否则 picker 只能靠渲染层静态表里的 5 个代表模型。
    'qwen-token-plan-cn',
  ];
  for (const id of KNOWN_FALLBACK) {
    if (seen.has(id)) continue;
    seen.add(id);
    try {
      const models = getModels(id as Parameters<typeof getModels>[0]);
      if (models && models.length > 0) {
        out.push({
          id,
          isLocal: false,
          models: models.map((m) => ({
            id: m.id,
            name: m.name,
            contextWindow: m.contextWindow,
          })),
        });
      }
    } catch {
      // provider has no models registered; skip
    }
  }

  // 2. Local OpenAI-compatible providers
  for (const [id, defaultBaseUrl] of Object.entries(LOCAL_OPENAI_DEFAULTS)) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      isLocal: true,
      defaultBaseUrl,
      models: [], // discovered dynamically via /v1/models endpoint
    });
  }

  return out;
}

export { isLocalOpenAIProvider, LOCAL_OPENAI_DEFAULTS };
