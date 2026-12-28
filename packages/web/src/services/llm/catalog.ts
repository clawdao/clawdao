/**
 * Unified Model Catalog Service
 * Manages all AI model configurations (LLM, STT, TTS, Vision) in one place.
 * Supports four categories: api, cloud, remote, local.
 */

// v1.0.27-pi — Gut BUILTIN_MODEL_TEMPLATES (the 7-provider mini-set,
// drifted out of sync with pi-ai by v1.0.25). Single source of truth
// for built-in provider/model catalog is now apps/desktop/src/services/
// builtinProviders.ts (mirrors pi-ai KnownProvider union, 30+ providers).

import { CAPABILITY_CATALOG, isKnownCapability } from '../capabilities';
import { BUILTIN_PROVIDERS_BY_ID, builtinModelMeta } from './builtinProviders';
import {
  fetchOllamaModelCapabilities,
  isChatCapableOllamaCapabilities,
  ollamaRootFromBaseUrl,
} from './ollamaCapabilities';
import { getProviderApiKey } from './providerAuth';
import { providerIdFromDisplayName } from './providerId';

export type ModelType = 'llm' | 'stt' | 'tts' | 'vision' | 'image';
export type ModelCategory = 'api' | 'cloud' | 'remote' | 'local';
export type RuntimeMode = 'persistent-http' | 'one-shot-process' | 'remote-proxy' | 'direct-api';

export interface ModelEntry {
  id: string;
  name: string;
  version?: string;
  type: ModelType;
  category: ModelCategory;
  /** Controlled-vocabulary capability strings from CAPABILITY_CATALOG */
  capabilities?: string[];
  /** Cloud API endpoint */
  baseUrl?: string;
  /**
   * Cloud API key.
   *
   * @deprecated Plan 037 v3 §3.2 (D-1) — auth.json (via the sidecar
   * `/api/auth/*` endpoints, mirrored by the providerAuth cache) is the
   * single persistent source for apiKeys. This field is kept only so
   * pre-migration store.bin data can still be read; new code must NOT
   * write it (the modelSlice persist path strips it) and should read
   * keys via `resolveEntryApiKey()` instead.
   */
  apiKey?: string;
  /**
   * v1.0.27-pi D — API protocol for this model (e.g. "anthropic-messages",
   * "openai-completions"). Forwarded to the agent-server with every chat
   * request so pi-ai getModel() lookup uses the right protocol. Falls
   * back to the model canonical api (from pi-ai catalog) when unset.
   *
   * Why explicit: a model like MiniMax-M3 is served via Anthropic
   * Messages protocol on the CN endpoint
   * (https://api.minimaxi.com/anthropic) but the OpenAI-compatible
   * /v1 baseUrl is what shows up by default. Without an explicit
   * override the chat would be routed to the wrong protocol and
   * fail with a confusing 404.
   */
  api?: string;
  /** Local model file path or directory */
  localPath?: string;
  /** Local service URL (e.g. http://localhost:8000) */
  localUrl?: string;
  /** Installation status for local models */
  installStatus?: 'not_installed' | 'installing' | 'installed' | 'error';
  /** Installation guide markdown or external doc URL */
  installGuide?: string;
  /** Available model IDs for this entry */
  models: string[];
  /**
   * v1.0.33 / plan 072 A2 — **per-model** 的窗口 / 输出上限真值。
   *
   * key = 模型 id；value = `{ contextWindow?, maxTokens? }`。
   *
   * ## 为什么需要它
   *
   * sidecar 侧的模型定义来自本文件的 `models` 列表，经 `providerSync` 写进
   * `~/.clawdao/models.json`。而 SDK 的合并语义
   * （`pi-coding-agent/core/provider-composer.js::applyModelsJson`）是
   * **整条替换**内置模型：
   *
   * ```js
   * if (existingIndex >= 0) models[existingIndex] = model;   // ← 替换
   * ```
   *
   * 替换用的 `modelFromJson` 恒用兜底值 `128000 / 16384` ⇒ 内置模型一旦
   * 被写进 models.json，它在 pi-ai 目录里的真值（例：
   * `minimax-cn/MiniMax-M3` 的 1,000,000 / 512,000）就被抹掉 ⇒
   * 压缩阈值从 800k 掉到 102k、token 药丸的分母也显示成 128k。
   *
   * sidecar 侧已在 plan 072 A1 补了「按同 id 从纯内置目录继承」的兜底；
   * 本字段是**用户显式指定**的入口 —— 优先级高于继承，用来覆盖
   * 「目录里没有 / 目录里过期」的情况（典型：官方网关的模型、代理网关
   * 的自定义模型）。
   */
  modelMeta?: Record<
    string,
    {
      contextWindow?: number;
      maxTokens?: number;
      /**
       * v1.0.34 —— Ollama `/api/show` 探测到的**模型能力**原文
       * （`completion` / `tools` / `vision` / `thinking` / `image` / `embedding` …）。
       *
       * 用途：渲染层据此把「图像生成 / 嵌入」这类**不能对话**的模型从模型
       * 选择器与 `models.json` 同步里剔除（历史 store.bin 条目加载后由
       * `modelSlice.refreshModelCapabilities` 自动补齐）。
       *
       * ⚠️ **不落 `~/.clawdao/models.json`**：SDK 的 ProviderConfigSchema 只认
       *   `id/name/api/baseUrl/contextWindow/maxTokens`，未知字段会被丢弃
       *   （`providerSync.SyncedModel` 因此不带它）。
       */
      capabilities?: string[];
    }
  >;
  /** Default model ID to use */
  defaultModel?: string;
  enabled: boolean;
  // === Provider metadata ===
  /** Provider documentation URL */
  docUrl?: string;
  /** Provider model list URL */
  modelListUrl?: string;
  /** Provider official website URL */
  officialUrl?: string;
  /** Provider logo filename (in /assets/providers/) */
  logo?: string;
  /** Whether this is a system built-in provider (not deletable) */
  isSystem?: boolean;
  /**
   * Explicit wire provider id, bypassing display-name mangling.
   *
   * `providerIdFromDisplayName` strips everything outside `[a-z0-9-]`, so a
   * Chinese display name mangles to the empty string ("官方算力" → "").
   * That was harmless while every provider was an ASCII-named pi-ai
   * builtin; the official DDN gateway (display name "DDN 官方算力") needs a
   * stable, unique wire id, so it declares one here.
   *
   * Leave unset for pi-ai builtins — the name-derived id is correct for
   * those and must keep matching the sidecar's auth.json keys.
   */
  providerId?: string;
  // === Local model config.json fields ===
  /** Display title from config.json */
  title?: string;
  /** Description from config.json */
  description?: string;
  /** Hardware requirements */
  deviceDescription?: string;
  /** Target platform name */
  platformName?: string;
  /** Target platform arch */
  platformArch?: string;
  /** Required app version */
  serverRequire?: string;
  /** Entry type from config.json */
  entry?: string;
  /** Functions from config.json */
  functions?: string[];
  /** Raw config.json content */
  configJson?: Record<string, any>;
  /** Runtime mode — auto-detected or manually set */
  runtimeMode?: RuntimeMode;
  /** Local proxy port (for remote-proxy mode) */
  proxyPort?: number;
  /** Whether to use local proxy for direct-api */
  useLocalProxy?: boolean;
  /** Remote model proxy configuration */
  remoteConfig?: RemoteModelConfig;
  /** Declared validation strategy — overrides name-based switch detection */
  validation?: {
    strategy: string;
    /** Custom URL override (e.g., for v1-models with non-standard path) */
    url?: string;
  };
  /**
   * v1.0.25 fix-llm-chat-params — Per-entry LLM chat parameter defaults.
   *
   * Vendor-neutral container: keys are the canonical param names we
   * normalize across vendors (temperature, top_p, max_tokens,
   * reasoning.effort, thinking.budget_tokens, etc.). Values are typed
   * loosely because each vendor accepts different shapes.
   *
   * Why a free-form map (not a typed interface):
   *   - New vendor params don't require schema changes
   *   - Sidecar (pi-ai) already uses `samplingParams: Record<string, unknown>`
   *     — we mirror that for consistency
   *   - UI rendering driven by `CHAT_PARAM_META` (separate file), not by TS types
   *
   * Merged into final request via `resolveChatParams()` at call time, with
   * priority per-call > user-overrides > these model defaults.
   *
   * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
   * @see apps/desktop/src/services/llm/chatParams.ts
   * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
   */
  chatParams?: Record<string, unknown>;
}

export interface RemoteModelConfig {
  useLocalProxy: boolean;
  proxyPort?: number;
  retryMaxAttempts: number;
  retryTimeout: number;
  healthCheckInterval: number;
  healthCheckPath: string;
  circuitBreakerEnabled: boolean;
  circuitBreakerThreshold: number;
  circuitBreakerTimeout: number;
  nodes: Array<{
    url: string;
    weight: number;
    enabled: boolean;
  }>;
}


export function createModelEntry(
  template: Omit<ModelEntry, 'id' | 'enabled' | 'capabilities'> & { enabled?: boolean; capabilities?: string[] }
): ModelEntry {
  return {
    ...template,
    id: `${template.category}-${template.type}-${template.name.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`,
    enabled: template.enabled ?? true,
    capabilities: template.capabilities ?? typeToDefaultCapability(template.type),
  };
}

/**
 * Map a ModelType to its default capability string.
 * This is the 1-to-1 mapping used by the capability migration (U3).
 * Exported for use in modelSlice.ts migration and tests.
 */
export function typeToDefaultCapability(type: ModelType): string[] {
  switch (type) {
    case 'llm': return ['text-generation'];
    case 'stt': return ['speech-recognition'];
    case 'tts': return ['speech-synthesis'];
    case 'vision': return ['image-understanding'];
    case 'image': return ['image-generation'];
  }
}

/**
 * pi-ai `Model.input` 允许的输入模态（SDK `Type.Enum(["text","image"])`）。
 *
 * ⚠️ 只有这两个值可以写进 `~/.clawdao/models.json`：写进别的值会让
 * `ModelConfig.load` 的 typebox **整体校验失败** ⇒ 整份 models.json 作废
 * ⇒ 所有 provider 一起消失。
 */
export type ModelInputModality = 'text' | 'image';

/**
 * ⭐ 把「**模型能力标签**」翻译成「**模型输入模态**」（`Model.input`）。
 *
 * ## 为什么必须有这条翻译（真机 2026-12）
 *
 * 用户给 `MiniMax-M4` 勾了「图片理解」（`capabilities: ['text-generation',
 * 'image-understanding']`）—— 这条标签的**唯一用途**就是「告诉程序
 * 这个模型能理解图片」。但这条标签过去**只活在渲染层**：
 *
 * ```
 * ModelEntry.capabilities  ──(providerSync 不带 input)──▶  ~/.clawdao/models.json
 *                                                          （无 input 字段）
 *   ⇒ SDK modelFromJson: input ?? ["text"]
 *   ⇒ SDK transformMessages → downgradeUnsupportedImages()
 *   ⇒ 用户附的图片被**静默替换**成「(image omitted: model does not support images)」
 *   ⇒ read 工具返回 "[Current model does not support images…]"
 *   ⇒ LLM 回「我看不到图」／转头去试 python 视觉脚本
 * ```
 *
 * ⇒ 现在这条翻译是**唯一**的「标签 → 模态」口径：标签不是技能、也不该
 *   变成技能，它就是模型的输入模态声明。
 *
 * ## 判据（零模型名硬编码）
 *
 * - `capabilities` 含 `image-understanding` ⇒ `['text','image']`
 * - 条目 `type === 'vision'` ⇒ `['text','image']`（`typeToDefaultCapability` 的逆映射）
 * - 探测能力含 `vision`（Ollama `/api/show` 的 `capabilities`）⇒ `['text','image']`
 *
 * ⚠️ **其余情况返回 `undefined`（= 不知道）**，绝不返回 `['text']`：
 *   「用户没勾那一项」≠「模型不能看图」。留空交给下游的 fail-open 兜底，
 *   而不是在这里凭空断言「仅文本」。
 */
export function modelInputFromCapabilities(input: {
  /** 条目级能力标签（`ModelEntry.capabilities`）。 */
  capabilities?: readonly string[];
  /** 条目类型（`ModelEntry.type`）。 */
  type?: ModelType;
  /** 探测到的能力原文（`ModelEntry.modelMeta[id].capabilities`，Ollama `/api/show`）。 */
  probedCapabilities?: readonly string[];
}): ModelInputModality[] | undefined {
  if (input.type === 'vision') return ['text', 'image'];
  const caps = input.capabilities ?? [];
  if (caps.includes('image-understanding')) return ['text', 'image'];
  // Ollama `/api/show` 的能力词：`vision` 才是「能读图」，`image` 是「图像生成」。
  const probed = input.probedCapabilities ?? [];
  if (probed.includes('vision')) return ['text', 'image'];
  return undefined;
}

/**
 * Look up display metadata (logo, docUrl, modelListUrl, officialUrl,
 * display name) for a pi-ai provider id. Used by ModelTab to enrich the
 * dynamic provider list returned by `/api/llm/providers` (which only
 * carries id + baseUrl + models). Returns null when the id has no
 * curated entry — caller should fall back to id-derived defaults.
 */
/**
 * Look up display metadata (logo, docUrl, modelListUrl, officialUrl,
 * display name) for a pi-ai provider id. Used by ModelTab to enrich the
 * dynamic provider list returned by `/api/llm/providers` (which only
 * carries id + baseUrl + models). Returns null when the id has no
 * curated entry — caller should fall back to id-derived defaults.
 *
 * 2026-08-20 — Plan 36 deep refactor. The legacy implementation
 * scanned a hardcoded BUILTIN_MODEL_TEMPLATES table (7 providers,
 * mostly stale by v1.0.25). It is now backed by the canonical
 * BUILTIN_PROVIDERS catalog (mirrors pi-ai KnownProvider union
 * with 30+ providers, kept in sync at file scope). Returns a
 * ModelEntry-shaped view that callers can drop straight into the
 * existing form state.
 */
export function findBuiltinTemplateByPiId(providerId: string): Omit<ModelEntry, 'id' | 'enabled'> | null {
  const builtin = BUILTIN_PROVIDERS_BY_ID[providerId];
  if (!builtin) return null;
  return {
    name: builtin.displayName,
    type: 'llm',
    category: 'api',
    baseUrl: builtin.baseUrl,
    capabilities: ['text-generation', 'text-understanding'],
    models: builtin.models,
    defaultModel: builtin.models[0],
    logo: builtin.logo ?? undefined,
    docUrl: builtin.docUrl,
    modelListUrl: builtin.modelListUrl,
    officialUrl: builtin.officialUrl,
    isSystem: true,
    // ⭐ v1.0.40 / plan 196 P2-8 —— 目录自带的窗口（只对 pi-ai 目录里
    // 没有的厂商存在，见 `BuiltinProvider.modelWindows` 的纪律）。
    // 没有预置窗口时为 `undefined` = 「不知道」，下游按既有口径处理。
    modelMeta: builtinModelMeta(builtin),
  };
}

/**
 * Provider configuration shape consumed by the LLM factory.
 * Previously defined in providerCatalog.ts; migrated here as the single source.
 */
export interface ProviderConfig {
  id: string;
  name: string;
  category: 'llm' | 'stt' | 'tts' | 'image';
  baseUrl?: string;
  apiKey?: string;
  /**
   * API protocol override copied from `ModelEntry.api` (e.g.
   * "anthropic-messages", "openai-completions"). Plan 037-B: previously
   * dropped by `toProviderConfig()`, so the protocol the user picked in
   * the form never reached the promptEmployee chain.
   */
  api?: string;
  models: string[];
  defaultModel?: string;
  enabled: boolean;
  /** ai-sdk provider identifier (inferred from name if absent) */
  providerId?: string;
}

/**
 * Resolve the effective apiKey for an entry.
 *
 * Plan 037 v3 §3.2 (D-1) — lookup order:
 *   1. modelRegistry cache (auth.json mirror) — the single persistent
 *      source, keyed by the pi-normalized provider id.
 *   2. `entry.apiKey` — legacy pre-migration store.bin data (the field
 *      is @deprecated; still present on entries loaded before the D-1
 *      migration ran, and in form state before persist strips it).
 *
 * Returns undefined when neither source has a key. Never throws — the
 * registry may not be initialized yet on early call paths.
 *
 * ⚠️ The auth.json key is looked up under the **explicit `providerId` first**.
 * `providerIdFromDisplayName` strips everything outside [a-z0-9-], so a
 * non-ASCII display name collapses to '' or to a stub ('DDN 官方算力' → 'ddn')
 * and every lookup under it misses. An entry that declares `providerId` is
 * saying exactly "this is the id my credentials are filed under" — which is
 * why `resolveProviderRoute` (client.ts) has always preferred it. The two
 * functions resolving the same entry to two different keys is not a subtle
 * inconsistency: a key written to auth.json under the right id is still
 * invisible here. Builtins leave `providerId` unset, so they keep the
 * derived-id lookup untouched.
 */
export function resolveEntryApiKey(
  entry: Pick<ModelEntry, 'name' | 'apiKey'> & Partial<Pick<ModelEntry, 'providerId'>>
): string | undefined {
  const ids = [
    entry.providerId,
    entry.name ? providerIdFromDisplayName(entry.name) : '',
  ].filter((id): id is string => Boolean(id));

  for (const id of ids) {
    const hit = getProviderApiKey(id);
    if (hit) return hit;
  }
  return entry.apiKey ?? undefined;
}

export function toProviderConfig(entry: ModelEntry): ProviderConfig {
  return {
    id: entry.id,
    name: entry.name,
    category: entry.type === 'vision' ? 'llm' : entry.type,
    baseUrl: entry.baseUrl,
    apiKey: resolveEntryApiKey(entry),
    api: entry.api,
    providerId: entry.providerId,
    models: entry.models,
    defaultModel: entry.defaultModel,
    enabled: entry.enabled,
  };
}

export async function validateModel(
  entry: ModelEntry
): Promise<{ valid: boolean; error?: string; models?: string[] }> {
  try {
    if (entry.category === 'local') {
      // For config.json-based local models (VideoPanel style), skip URL check if no localUrl
      // These models are started via launcher and managed by aigcSlice lifecycle
      if (entry.configJson && !entry.localUrl) {
        // Basic validation: check if localPath exists would require fs access,
        // so we just return valid for config-based models without URL
        return { valid: true, models: entry.functions || entry.models };
      }

      // For local models, check if the service is reachable
      if (!entry.localUrl) {
        return { valid: false, error: 'Local URL not configured' };
      }
      const res = await fetch(entry.localUrl, {
        signal: AbortSignal.timeout(5000),
      });
      return {
        valid: res.ok || res.status === 401 || res.status === 404,
      };
    }

    // API / cloud / remote validation — all use baseUrl
    if (!entry.baseUrl) {
      return { valid: false, error: 'Base URL not configured' };
    }

    // Plan 037 v3 §3.2 (D-1) — the entry may no longer carry an apiKey
    // (persist strips it; auth.json is the source of truth). Resolve the
    // effective key from the registry cache with the legacy field as
    // fallback, and use it for all checks below.
    const apiKey = resolveEntryApiKey(entry);
    const entryWithKey: ModelEntry = apiKey === entry.apiKey ? entry : { ...entry, apiKey };

    // For video-generation capabilities, require apiKey regardless of type
    if (entry.capabilities?.includes('video-generation') && !apiKey?.trim()) {
      return { valid: false, error: 'API Key 未配置 — video-generation 模型需要 API 密钥' };
    }

    // For LLM providers, use llmClient to validate by sending a minimal chat request.
    // This ensures correct URL paths per provider (e.g. DeepSeek has no /v1 prefix).
    if (entry.type === 'llm' || entry.type === 'vision') {
      if (!apiKey?.trim()) {
        return { valid: false, error: 'API Key 未配置' };
      }
      try {
        const { llmClient } = await import('./client');
        await llmClient.chat({
          provider: toProviderConfig(entryWithKey),
          model: entry.defaultModel || entry.models[0] || 'default',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 1,
          // plan 065 Δ118 — 这条探活**本来完全没有超时**，而同一个 `validateModel`
          // 里其它所有验证都有：local 5s / ollama 5s / v1-models 10s / health-ping …
          // ⇒ 厂商侧一卡，设置里的这个弹窗就永远转下去；而厂商那边仍在生成、账照扣
          // （`pi-chat.ts` 里 timeout 零匹配，sidecar 侧没有第二道防线）。
          // 取 10_000：与本文件 `v1-models` 策略一致（同为「打厂商 HTTP API」），
          // 不是新造的数。
          timeoutMs: 10_000,
        });
        return { valid: true };
      } catch (err) {
        return {
          valid: false,
          error: err instanceof Error ? err.message : 'Validation failed',
        };
      }
    }

    // Try declared validation strategy first (if the entry carries one)
    if (entry.validation?.strategy) {
      if (entry.validation.strategy === 'v1-models') {
        return await callOpenAiModelsEndpoint(entryWithKey);
      }
      if (entry.validation.strategy === 'ollama-tags') {
        return await callOllamaTagsEndpoint(entryWithKey);
      }
      if (entry.validation.strategy === 'health-ping') {
        return await callHealthPing(entryWithKey);
      }
      // Unknown strategy — fall through to name-based detection
    }

    // Name-based fallback for entries without a declared strategy
    switch (entry.name.toLowerCase()) {
      case 'ollama':
        return await callOllamaTagsEndpoint(entryWithKey);
      case 'openai':
      case 'openai whisper':
      case 'openai tts':
        return await callOpenAiModelsEndpoint(entryWithKey);
      default:
        return await callHealthPing(entryWithKey);
    }
  } catch (e) {
    return {
      valid: false,
      error: e instanceof Error ? e.message : 'Validation failed',
    };
  }
}

// --- Extracted validation strategy helpers (used by validateModel and callable standalone) ---

/**
 * Validate via OpenAI-compatible /v1/models endpoint.
 * Used by entries with validation.strategy === 'v1-models' and by name-based
 * openai / openai whisper / openai tts entries.
 */
async function callOpenAiModelsEndpoint(
  entry: Pick<ModelEntry, 'baseUrl' | 'apiKey' | 'validation'>
): Promise<{ valid: boolean; error?: string; models?: string[] }> {
  const baseUrl = entry.validation?.url || entry.baseUrl;
  if (!baseUrl) return { valid: false, error: 'Base URL not configured' };
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/models`, {
    headers: entry.apiKey ? { Authorization: `Bearer ${entry.apiKey}` } : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  const data = await res.json();
  const models = data.data?.map((m: any) => m.id) || [];
  return { valid: true, models };
}

/**
 * Validate via Ollama /api/tags endpoint.
 * Used by entries with validation.strategy === 'ollama-tags' and by name-based ollama entries.
 *
 * The catalog stores Ollama's OpenAI-compatible baseUrl (`/v1` suffix) so
 * LLM chat completions work via the OpenAI client. The native `/api/tags`
 * probe lives at the server root, so we strip a trailing `/v1` before
 * appending `/api/tags` — otherwise we'd hit `/v1/api/tags` (404).
 *
 * ⭐ v1.0.34 —— `/api/tags` 只回模型名，**不回能力**：图像生成 / 嵌入模型
 * （如 `x/flux2-klein:latest`，`capabilities: ["image"]`）同样会出现在这里。
 * 「添加模型」列表若把它们当对话模型列出来，用户选中后必然收到裸 400
 * `does not support chat` ⇒ 这里补一次 `/api/show` 能力探测，把**已知非对话**
 * 的模型剔掉。探测失败 / 老 Ollama 不回 capabilities ⇒ **原样保留**（fail-open，
 * 见 `ollamaCapabilities.ts`）。
 */
async function callOllamaTagsEndpoint(
  entry: Pick<ModelEntry, 'baseUrl' | 'validation'>
): Promise<{ valid: boolean; error?: string; models?: string[] }> {
  const baseUrl = entry.validation?.url || entry.baseUrl;
  if (!baseUrl) return { valid: false, error: 'Base URL not configured' };
  // Strip the OpenAI-compat `/v1` suffix so we hit Ollama's native API root.
  const ollamaRoot = ollamaRootFromBaseUrl(baseUrl);
  const res = await fetch(`${ollamaRoot}/api/tags`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error('Ollama not reachable');
  const data = await res.json();
  const models = data.models?.map((m: any) => m.name) || [];

  // ⭐ v1.0.34 —— 剔除已知非对话模型（image / embedding）。
  // 探测本身**不抛**（内部全捕获），任何失败都退化成「不过滤」。
  try {
    const caps = await fetchOllamaModelCapabilities(ollamaRoot, models);
    const chatModels = models.filter((modelId: string) =>
      isChatCapableOllamaCapabilities(caps[modelId])
    );
    return { valid: true, models: chatModels };
  } catch {
    return { valid: true, models };
  }
}

/**
 * Generic HTTP health-ping validation.
 * Used by entries with validation.strategy === 'health-ping' and by the default fallback.
 */
async function callHealthPing(
  entry: Pick<ModelEntry, 'baseUrl' | 'validation'>
): Promise<{ valid: boolean; error?: string }> {
  const baseUrl = entry.validation?.url || entry.baseUrl;
  if (!baseUrl) return { valid: false, error: 'URL not configured' };
  const res = await fetch(baseUrl, {
    signal: AbortSignal.timeout(5000),
  });
  return {
    valid: res.ok || res.status === 401 || res.status === 403 || res.status === 404,
  };
}
