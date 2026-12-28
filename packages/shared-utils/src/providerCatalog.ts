/**
 * v1.0.23 — Provider 4 capabilities (omni / embedding / tts / asr)
 *
 * Extends the legacy LLM-only Provider with a `capabilities` array so that a
 * single provider entry can declare which of the 5 capabilities it supports:
 *   - llm        (chat completion)
 *   - omni       (full-duplex realtime audio/video)
 *   - embedding  (text -> vector)
 *   - tts        (text -> speech)
 *   - asr        (speech -> text)
 *
 * Routing rules (see `selectProviderFor`):
 *   - The providerSlice holds a `selection[cap]` for each capability.
 *   - When the user picks a provider for `tts`, we look up `selection.tts`
 *     first; if that provider no longer declares `tts` we fall back to the
 *     first catalog entry that does.
 *   - When a capability has no matching provider (and no Web Speech fallback),
 *     `selectProviderFor` returns `null` so callers can decide whether to
 *     disable the feature or fall back.
 *
 * Why not introduce a new "Capability" enum? Per the v1.0 constraints in
 * AGENTS.md, we extend the existing `Provider` shape and avoid adding new
 * enums/union members.
 */

export type ProviderCapability = 'llm' | 'omni' | 'embedding' | 'tts' | 'asr'

export interface ModelRef {
  id: string
  displayName: string
  /** Free-form metadata (e.g. context window, languages). */
  meta?: Record<string, unknown>
}

export interface Provider {
  id: string
  displayName: string
  apiKeyEnv: string
  baseUrl?: string
  /** Capabilities this provider supports. Empty = legacy LLM-only. */
  capabilities: ProviderCapability[]
  /** Per-capability model catalog. Missing key = no models selectable. */
  models: Partial<Record<ProviderCapability, ModelRef[]>>
  /** Optional per-capability default model id. */
  defaultModel?: Partial<Record<ProviderCapability, string>>
}

export interface ProviderSelection {
  llm: string
  omni: string
  embedding: string
  tts: string
  asr: string
}

export const EMPTY_PROVIDER_SELECTION: ProviderSelection = {
  llm: '',
  omni: '',
  embedding: '',
  tts: '',
  asr: '',
}

export const ALL_CAPABILITIES: readonly ProviderCapability[] = [
  'llm',
  'omni',
  'embedding',
  'tts',
  'asr',
]

/**
 * Built-in catalog. v1.0.23 sets the 7 LLM providers' capabilities and adds
 * Volcengine Doubao (omni-only). Volcengine has no LLM direct-connect path —
 * it's only reachable via the omni realtime API.
 */
export const PROVIDER_CATALOG: Provider[] = [
  {
    id: 'qwen',
    displayName: 'Qwen (DashScope)',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    capabilities: ['llm', 'omni', 'embedding', 'tts', 'asr'],
    models: {
      llm: [
        { id: 'qwen-max', displayName: 'Qwen Max' },
        { id: 'qwen-plus', displayName: 'Qwen Plus' },
        { id: 'qwen-turbo', displayName: 'Qwen Turbo' },
      ],
      omni: [{ id: 'qwen-omni-turbo', displayName: 'Qwen Omni Turbo' }],
      embedding: [{ id: 'text-embedding-v3', displayName: 'Text Embedding v3' }],
      tts: [{ id: 'qwen-tts', displayName: 'Qwen TTS' }],
      asr: [{ id: 'qwen-asr', displayName: 'Qwen ASR' }],
    },
    defaultModel: {
      llm: 'qwen-plus',
      omni: 'qwen-omni-turbo',
      embedding: 'text-embedding-v3',
      tts: 'qwen-tts',
      asr: 'qwen-asr',
    },
  },
  {
    id: 'openai',
    displayName: 'OpenAI',
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrl: 'https://api.openai.com/v1',
    capabilities: ['llm', 'tts', 'asr', 'embedding'],
    models: {
      llm: [
        { id: 'gpt-4o', displayName: 'GPT-4o' },
        { id: 'gpt-4o-mini', displayName: 'GPT-4o Mini' },
        { id: 'o1-preview', displayName: 'o1 Preview' },
      ],
      embedding: [{ id: 'text-embedding-3-small', displayName: 'Text Embedding 3 Small' }],
      tts: [
        { id: 'tts-1', displayName: 'TTS-1' },
        { id: 'tts-1-hd', displayName: 'TTS-1 HD' },
      ],
      asr: [{ id: 'whisper-1', displayName: 'Whisper-1' }],
    },
    defaultModel: {
      llm: 'gpt-4o',
      embedding: 'text-embedding-3-small',
      tts: 'tts-1',
      asr: 'whisper-1',
    },
  },
  {
    id: 'anthropic',
    displayName: 'Anthropic',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    baseUrl: 'https://api.anthropic.com',
    capabilities: ['llm'],
    models: {
      llm: [
        { id: 'claude-3-5-sonnet-latest', displayName: 'Claude 3.5 Sonnet' },
        { id: 'claude-3-5-haiku-latest', displayName: 'Claude 3.5 Haiku' },
      ],
    },
    defaultModel: { llm: 'claude-3-5-sonnet-latest' },
  },
  {
    id: 'gemini',
    displayName: 'Google Gemini',
    apiKeyEnv: 'GEMINI_API_KEY',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    capabilities: ['llm', 'omni', 'embedding'],
    models: {
      llm: [
        { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash' },
        { id: 'gemini-1.5-pro', displayName: 'Gemini 1.5 Pro' },
      ],
      omni: [{ id: 'gemini-2.0-flash-live', displayName: 'Gemini 2.0 Flash Live' }],
      embedding: [{ id: 'text-embedding-004', displayName: 'Text Embedding 004' }],
    },
    defaultModel: {
      llm: 'gemini-2.0-flash',
      omni: 'gemini-2.0-flash-live',
      embedding: 'text-embedding-004',
    },
  },
  {
    id: 'volcengine',
    displayName: 'Volcengine Doubao',
    apiKeyEnv: 'VOLCENGINE_API_KEY',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    capabilities: ['omni', 'tts', 'asr'],
    models: {
      omni: [{ id: 'doubao-lite-realtime', displayName: 'Doubao Lite Realtime' }],
      tts: [{ id: 'doubao-tts', displayName: 'Doubao TTS' }],
      asr: [{ id: 'doubao-asr', displayName: 'Doubao ASR' }],
    },
    defaultModel: {
      omni: 'doubao-lite-realtime',
      tts: 'doubao-tts',
      asr: 'doubao-asr',
    },
  },
  {
    id: 'deepseek',
    displayName: 'DeepSeek',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    // ⭐ v1.0.36 —— 对齐 pi-ai 1.3.0 catalog（dist/providers/data/deepseek.json）。
    baseUrl: 'https://api.deepseek.com',
    capabilities: ['llm'],
    models: {
      llm: [
        { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash' },
        { id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro' },
      ],
    },
    defaultModel: { llm: 'deepseek-flash' },
  },
  {
    id: 'ollama',
    displayName: 'Ollama (Local)',
    apiKeyEnv: '',
    baseUrl: 'http://127.0.0.1:11434/v1',
    capabilities: ['llm'],
    models: {
      llm: [{ id: 'llama3.2', displayName: 'Llama 3.2 (local)' }],
    },
    defaultModel: { llm: 'llama3.2' },
  },
  {
    id: 'openrouter',
    displayName: 'OpenRouter',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
    capabilities: ['llm'],
    models: {
      llm: [{ id: 'anthropic/claude-3.5-sonnet', displayName: 'Claude 3.5 (via OpenRouter)' }],
    },
    defaultModel: { llm: 'anthropic/claude-3.5-sonnet' },
  },
]

export function findProvider(id: string): Provider | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === id)
}

/**
 * Resolve which provider handles `cap` given the user's selection.
 * Routing order: explicit selection -> first catalog provider claiming cap -> null.
 */
export function selectProviderFor(
  selection: ProviderSelection,
  cap: ProviderCapability,
): Provider | null {
  const explicit = findProvider(selection[cap])
  if (explicit && explicit.capabilities.includes(cap)) {
    return explicit
  }
  const fallback = PROVIDER_CATALOG.find((p) => p.capabilities.includes(cap))
  return fallback ?? null
}

/**
 * Auto-fill selection from env. Used by the "Recommend" button in SettingsPanel.
 */
export function detectCapabilitiesFromEnv(
  env: Record<string, string | undefined>,
): ProviderSelection {
  const next: ProviderSelection = { ...EMPTY_PROVIDER_SELECTION }
  for (const cap of ALL_CAPABILITIES) {
    const provider = PROVIDER_CATALOG.find(
      (p) => p.capabilities.includes(cap) && p.apiKeyEnv && env[p.apiKeyEnv],
    )
    if (provider) next[cap] = provider.id
  }
  return next
}

/**
 * Returns the default model id for `cap` on `provider`, or empty string if
 * the provider does not declare one.
 */
export function defaultModelFor(provider: Provider | null, cap: ProviderCapability): string {
  if (!provider) return ''
  return provider.defaultModel?.[cap] ?? provider.models[cap]?.[0]?.id ?? ''
}

/**
 * List providers that claim the given capability (used by SettingsPanel tabs).
 */
export function providersForCapability(cap: ProviderCapability): Provider[] {
  return PROVIDER_CATALOG.filter((p) => p.capabilities.includes(cap))
}
