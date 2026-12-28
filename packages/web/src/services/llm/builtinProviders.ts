/**
 * services/llm/builtinProviders.ts — static catalog of Pi's built-in LLM providers.
 *
 * Why this exists (Plan 006 follow-up):
 *   The renderer's ModelTab picker was loading providers via a runtime
 *   `GET /api/llm/providers` call against the agent-server sidecar. This
 *   had two problems:
 *
 *     1. Tauri CSP only allows `http://127.0.0.1:*` / `http://localhost:*`,
 *        so the sidecar MUST report its hostname as loopback. Easy to
 *        misconfigure — the rust side had a `RENDERER_HOSTNAME` constant
 *        added to force this. (See services/embedded.rs.)
 *
 *     2. Until the sidecar is fully up, the user sees an empty picker or a
 *        misleading "无法连接 Pi Gateway" error. The picker is the *first*
 *        thing the user opens when they install a fresh ClawDao — the
 *        sidecar startup race is visible to every user, on every boot.
 *
 *   The fix is to ship the Pi built-in provider list as a static
 *   TypeScript catalog. Pi's `@earendil-works/pi-ai` ships 30+ built-in
 *   providers with well-known baseUrls; we mirror them here so the
 *   picker is populated the moment React renders, with zero network
 *   round-trips. The live `/api/llm/providers` call is still made
 *   asynchronously, but only to enrich the static catalog with the
 *   current per-provider model list (Pi sometimes adds new models to
 *   existing providers faster than we update this file).
 *
 * Keeping the catalog in sync with pi-ai:
 *   - When pi-ai adds a new built-in, add a matching entry here.
 *   - When pi-ai renames a provider, add the new name and keep the
 *     old one as an alias (the renderer will see both).
 *   - When a baseUrl changes upstream, update the entry.
 *
 * ⭐ v1.0.40 / plan 196 P2-8 —— **本目录不再只是 pi-ai 的镜像**：
 *   `group: 'china-compat'` 的条目是 pi-ai **没有**、但国内主流且提供
 *   OpenAI 兼容端点的厂商（腾讯混元 / 华为云 MaaS / 硅基流动 / 百度千帆 /
 *   讯飞星火）。它们必须自带 `modelWindows`（出处写在条目注释里），
 *   否则用户会被 SDK 的 128k 兜底静默坑到。守卫：`builtinProviders.test.ts`。
 *
 * ponytail: we don't pull provider/model lists from `@earendil-works/pi-ai`
 * directly because that would require shipping ~700KB of model metadata
 * to the renderer bundle. The picker shows the *catalog* here; the
 * actual chat call still goes through pi-ai on the sidecar.
 */

export interface BuiltinProvider {
  /** Pi's canonical provider id (what `/api/auth/get/:id` expects). */
  providerId: string;
  /** Display name in the picker. */
  displayName: string;
  /** Default upstream baseUrl. Renderer fills this into the form. */
  baseUrl: string;
  /** Logo asset under `/assets/providers/`. null = show letter avatar. */
  logo: string | null;
  /** Public docs URL. */
  docUrl: string;
  /** Public "live model list" URL (what the link opens). */
  modelListUrl: string;
  /** Vendor's home page. */
  officialUrl: string;
  /** Representative model ids shown in the picker. */
  models: string[];
  /**
   * Group for the picker sidebar — Pi's region/ecosystem.
   *
   * ⭐ v1.0.40 / plan 196 P2-8 —— 新增 `'china-compat'`：
   *   **pi-ai 目录里没有、但国内主流且提供 OpenAI 兼容端点**的厂商
   *   （腾讯混元 / 华为云 MaaS / 硅基流动 / 百度千帆 / 讯飞星火）。
   *   它们与 `'china'` 的区别是「pi-ai 内置 ⇒ 有真值元数据」vs
   *   「我们自带 ⇒ 必须自带窗口（见 `modelWindows`）」。
   */
  group: 'global' | 'china' | 'china-compat' | 'cloud' | 'local';
  /**
   * ⭐ v1.0.40 / plan 196 P2-8 —— **预置的 per-model 窗口 / 输出上限**。
   *
   * ## 为什么需要它
   *
   * 这些厂商不在 pi-ai 目录里 ⇒ sidecar 只能靠渲染层同步下去的
   * `models.json` 拿窗口；而 `providerSync` 只带 `entry.modelMeta[modelId]`
   * 里的**显式声明**（没有就标 `contextWindowSource: 'unknown'`
   * ⇒ 远程模型落 SDK 的 128k 兜底 / `pi-chat` 合成兜底的 32k）。
   * 用户手工加一个自定义厂商时**没人告诉他要填窗口** ⇒ 窗口错配。
   *
   * ⇒ 目录自带窗口，用户选中厂商即自动预填，**不需要手工填**。
   *
   * ## 纪律
   *
   * - **只给 pi-ai 目录里没有的厂商写**（`china-compat` 组）。pi-ai 认识的
   *   厂商一律不写：`providerSync` 的显式值优先级**高于**内置目录真值，
   *   写一个过期数字反而会覆盖真值。
   * - 每个值都必须有官方出处（写在条目注释里），不许凭印象。
   * - `contextWindow` / `maxTokens` 都是正整数，且 `maxTokens ≤ contextWindow`。
   *   守卫：`builtinProviders.test.ts`。
   */
  modelWindows?: Record<string, { contextWindow: number; maxTokens?: number }>;
  /**
   * v1.0.27-pi D — Default API protocol for this provider (e.g.
   * "anthropic-messages", "openai-completions"). The form pre-fills
   * the "API 协议" dropdown with this when the provider is picked;
   * the user can still override per-entry. Optional because some
   * providers (e.g. ollama) default to openai-completions and don't
   * need to advertise a special default.
   *
   * See `apps/desktop/src/components/model-management/ApiProviderConfigForm.tsx`
   * for the dropdown options and the per-model override path.
   */
  defaultApi?: string;
  /**
   * v1.0.27-pi D — Per-protocol baseUrl override. The form binds
   * "API 协议" → "API 地址": when the user picks a different protocol,
   * the form looks up the matching URL here and auto-fills the
   * "API 地址" input. Without this map the form would have to guess
   * per-protocol URLs from a global table — too brittle given how
   * different vendors (Anthropic vs. OpenAI vs. Google vs. Bedrock)
   * mount their protocol-specific endpoints.
   *
   * Format: `protocol → baseUrl`. Missing protocols fall back to the
   * provider's top-level `baseUrl`.
   */
  protocolEndpoints?: Record<string, string>;
  /** Whether this provider needs a special header / OAuth flow. */
  notes?: string;
}

/**
 * Pi Agent's 30+ built-in providers, mirrored from
 * @earendil-works/pi-ai (KnownProvider union, plan 006 §0).
 * Keep in sync — see file header for the rules.
 */
export const BUILTIN_PROVIDERS: BuiltinProvider[] = [
  // ── global, top-tier ───────────────────────────────────────────────
  {
    providerId: 'anthropic',
    displayName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    logo: 'anthropic.png',
    docUrl: 'https://docs.anthropic.com',
    modelListUrl: 'https://docs.anthropic.com/en/docs/about-claude/models',
    officialUrl: 'https://anthropic.com',
    models: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5'],
    group: 'global',
    defaultApi: 'anthropic-messages',
  },
  {
    providerId: 'openai',
    displayName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    logo: 'openai.png',
    docUrl: 'https://platform.openai.com/docs',
    modelListUrl: 'https://platform.openai.com/docs/models',
    officialUrl: 'https://openai.com',
    models: ['gpt-4o', 'gpt-4o-mini', 'o3', 'o4-mini'],
    group: 'global',
  },
  {
    providerId: 'openai-codex',
    displayName: 'OpenAI Codex',
    baseUrl: 'https://api.openai.com/v1',
    logo: 'openai.png',
    docUrl: 'https://platform.openai.com/docs',
    modelListUrl: 'https://platform.openai.com/docs/models',
    officialUrl: 'https://openai.com',
    models: ['codex-mini-latest', 'gpt-5-codex'],
    group: 'global',
    notes: 'Requires ChatGPT subscription / OAuth',
  },
  {
    providerId: 'google',
    displayName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    logo: 'google.png',
    docUrl: 'https://ai.google.dev/gemini-api/docs',
    modelListUrl: 'https://ai.google.dev/gemini-api/docs/models',
    officialUrl: 'https://ai.google.dev',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    group: 'global',
  },
  {
    providerId: 'google-vertex',
    displayName: 'Google Vertex AI',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com',
    logo: 'google.png',
    docUrl: 'https://cloud.google.com/vertex-ai/generative-ai/docs',
    modelListUrl: 'https://cloud.google.com/vertex-ai/generative-ai/docs/learn/models',
    officialUrl: 'https://cloud.google.com/vertex-ai',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    group: 'cloud',
    notes: 'Requires Google Cloud project + service account JSON',
  },
  {
    providerId: 'azure-openai-responses',
    displayName: 'Azure OpenAI',
    baseUrl: 'https://YOUR-RESOURCE.openai.azure.com/openai/v1',
    logo: 'azure.png',
    docUrl: 'https://learn.microsoft.com/azure/ai-services/openai',
    modelListUrl: 'https://learn.microsoft.com/azure/ai-services/openai/concepts/models',
    officialUrl: 'https://azure.microsoft.com/products/ai-services/openai-service',
    models: ['gpt-4o', 'gpt-4o-mini'],
    group: 'cloud',
    notes: 'Set baseUrl to your Azure OpenAI resource endpoint',
  },
  {
    providerId: 'amazon-bedrock',
    displayName: 'AWS Bedrock',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    logo: 'aws.png',
    docUrl: 'https://docs.aws.amazon.com/bedrock',
    modelListUrl: 'https://docs.aws.amazon.com/bedrock/latest/userguide/models-supported.html',
    officialUrl: 'https://aws.amazon.com/bedrock',
    models: ['anthropic.claude-sonnet-4-20250514-v1:0'],
    group: 'cloud',
    notes: 'Uses AWS IAM credentials (env vars or instance profile)',
  },
  {
    providerId: 'xai',
    displayName: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    logo: 'xai.png',
    docUrl: 'https://docs.x.ai/docs',
    modelListUrl: 'https://docs.x.ai/docs/models',
    officialUrl: 'https://x.ai',
    models: ['grok-3', 'grok-3-mini'],
    group: 'global',
  },
  {
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    // ⭐ v1.0.36 —— 对齐 pi-ai 1.3.0 catalog（dist/providers/data/deepseek.json）：
    //   openai-completions @ https://api.deepseek.com（无 /v1）。
    baseUrl: 'https://api.deepseek.com',
    logo: 'deepseek.png',
    docUrl: 'https://api-docs.deepseek.com',
    modelListUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
    officialUrl: 'https://deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    group: 'china',
  },
  {
    providerId: 'groq',
    displayName: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    logo: 'groq.png',
    docUrl: 'https://console.groq.com/docs',
    modelListUrl: 'https://console.groq.com/docs/models',
    officialUrl: 'https://groq.com',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    group: 'global',
  },
  {
    providerId: 'cerebras',
    displayName: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    logo: 'cerebras.png',
    docUrl: 'https://inference-docs.cerebras.ai',
    modelListUrl: 'https://inference-docs.cerebras.ai/models/overview',
    officialUrl: 'https://cerebras.net',
    models: ['llama-3.3-70b'],
    group: 'global',
  },
  {
    providerId: 'mistral',
    displayName: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    logo: 'mistral.png',
    docUrl: 'https://docs.mistral.ai',
    modelListUrl: 'https://docs.mistral.ai/getting-started/models/models_overview',
    officialUrl: 'https://mistral.ai',
    models: ['mistral-large-latest', 'mistral-small-latest'],
    group: 'global',
  },
  {
    providerId: 'huggingface',
    displayName: 'Hugging Face',
    baseUrl: 'https://router.huggingface.co/v1',
    logo: 'huggingface.png',
    docUrl: 'https://huggingface.co/docs/inference-providers',
    modelListUrl: 'https://huggingface.co/models',
    officialUrl: 'https://huggingface.co',
    models: ['meta-llama/Llama-3.3-70B-Instruct'],
    group: 'global',
  },
  {
    providerId: 'fireworks',
    displayName: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    logo: 'fireworks.png',
    docUrl: 'https://docs.fireworks.ai',
    modelListUrl: 'https://docs.fireworks.ai/models',
    officialUrl: 'https://fireworks.ai',
    models: ['accounts/fireworks/models/llama-v3p3-70b-instruct'],
    group: 'global',
  },
  {
    providerId: 'together',
    displayName: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    logo: 'together.png',
    docUrl: 'https://docs.together.ai',
    modelListUrl: 'https://docs.together.ai/docs/chat-models',
    officialUrl: 'https://together.ai',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo'],
    group: 'global',
  },
  {
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    logo: 'openrouter.png',
    docUrl: 'https://openrouter.ai/docs',
    modelListUrl: 'https://openrouter.ai/models',
    officialUrl: 'https://openrouter.ai',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
    group: 'global',
  },
  {
    providerId: 'vercel-ai-gateway',
    displayName: 'Vercel AI Gateway',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    logo: 'vercel.png',
    docUrl: 'https://vercel.com/docs/ai-gateway',
    modelListUrl: 'https://vercel.com/docs/ai-gateway/models',
    officialUrl: 'https://vercel.com',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
    group: 'global',
  },
  {
    providerId: 'cloudflare-ai-gateway',
    displayName: 'Cloudflare AI Gateway',
    baseUrl: 'https://gateway.ai.cloudflare.com/v1/YOUR-ACCOUNT-ID/YOUR-GATEWAY/openai/v1',
    logo: 'cloudflare.png',
    docUrl: 'https://developers.cloudflare.com/ai-gateway',
    modelListUrl: 'https://developers.cloudflare.com/ai-gateway/models',
    officialUrl: 'https://cloudflare.com',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
    group: 'global',
    notes: 'Set baseUrl to your gateway endpoint',
  },
  {
    providerId: 'cloudflare-workers-ai',
    displayName: 'Cloudflare Workers AI',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/YOUR-ACCOUNT-ID/ai/v1',
    logo: 'cloudflare.png',
    docUrl: 'https://developers.cloudflare.com/workers-ai',
    modelListUrl: 'https://developers.cloudflare.com/workers-ai/models',
    officialUrl: 'https://cloudflare.com',
    models: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    group: 'global',
    notes: 'Set baseUrl to your account-scoped Workers AI endpoint',
  },
  {
    providerId: 'github-copilot',
    displayName: 'GitHub Copilot',
    baseUrl: 'https://api.githubcopilot.com',
    logo: 'githubcopilot.png',
    docUrl: 'https://docs.github.com/copilot',
    modelListUrl: 'https://docs.github.com/copilot/using-github-copilot/best-practices',
    officialUrl: 'https://github.com/features/copilot',
    models: ['gpt-4o', 'claude-3.5-sonnet'],
    group: 'global',
    notes: 'Requires GitHub Copilot subscription',
  },
  {
    providerId: 'opencode',
    displayName: 'OpenCode',
    baseUrl: 'https://opencode.ai/zen/v1',
    logo: 'opencode.png',
    docUrl: 'https://opencode.ai/docs',
    modelListUrl: 'https://opencode.ai/docs/models',
    officialUrl: 'https://opencode.ai',
    models: ['big-pickle', 'gpt-5', 'claude-sonnet-4-5'],
    group: 'global',
  },
  {
    providerId: 'opencode-go',
    displayName: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    logo: 'opencode.png',
    docUrl: 'https://opencode.ai/docs',
    modelListUrl: 'https://opencode.ai/docs/models',
    officialUrl: 'https://opencode.ai',
    models: ['gpt-5', 'claude-sonnet-4-5'],
    group: 'global',
  },
  // ── China ecosystem ────────────────────────────────────────────────
  {
    providerId: 'moonshotai',
    displayName: 'Moonshot AI (Kimi)',
    baseUrl: 'https://api.moonshot.ai/v1',
    logo: 'moonshot.png',
    docUrl: 'https://platform.moonshot.ai/docs',
    modelListUrl: 'https://platform.moonshot.ai/docs/pricing/chat',
    officialUrl: 'https://moonshot.ai',
    models: ['kimi-k2-0905-preview', 'moonshot-v1-128k'],
    group: 'china',
  },
  {
    providerId: 'moonshotai-cn',
    displayName: 'Moonshot AI (CN)',
    baseUrl: 'https://api.moonshot.cn/v1',
    logo: 'moonshot.png',
    docUrl: 'https://platform.moonshot.cn/docs',
    modelListUrl: 'https://platform.moonshot.cn/docs/pricing/chat',
    officialUrl: 'https://moonshot.cn',
    models: ['kimi-k2-0905-preview', 'moonshot-v1-128k'],
    group: 'china',
  },
  {
    providerId: 'kimi-coding',
    displayName: 'Kimi Coding',
    baseUrl: 'https://api.kimi.com/coding/v1',
    logo: 'kimi.svg',
    docUrl: 'https://kimi.com',
    modelListUrl: 'https://kimi.com',
    officialUrl: 'https://kimi.com',
    models: ['kimi-for-coding'],
    group: 'china',
    defaultApi: 'anthropic-messages',
    // kimi-coding mounts Anthropic Messages at /v1 (the baseUrl).
    // Falls back to baseUrl when the user picks another protocol.
    protocolEndpoints: {
      'anthropic-messages': 'https://api.kimi.com/coding/v1',
    },
  },
  {
    providerId: 'minimax',
    displayName: 'MiniMax',
    baseUrl: 'https://api.minimax.chat/v1',
    logo: 'minimax.png',
    docUrl: 'https://platform.minimax.io',
    modelListUrl: 'https://platform.minimax.io/docs/guides/quickstart',
    officialUrl: 'https://minimax.io',
    models: ['MiniMax-Text-01'],
    group: 'china',
    // MiniMax-M3 is served via Anthropic Messages on
    // https://api.minimax.io/anthropic — the picker shows the
    // OpenAI-compatible /v1 baseUrl as a fallback so the
    // form "API 协议" dropdown pre-fills anthropic-messages
    // and the user can switch to openai-completions if needed.
    defaultApi: 'anthropic-messages',
    // v1.0.27-pi D — drive "API 协议" → "API 地址"联动。MiniMax
    // 全球站把 Anthropic Messages 挂在 /anthropic，把 OpenAI
    // 兼容接口挂在 /v1；用户改协议时表单会从这里查 baseUrl。
    protocolEndpoints: {
      'anthropic-messages': 'https://api.minimax.io/anthropic',
      'openai-completions': 'https://api.minimax.chat/v1',
      'openai-responses': 'https://api.minimax.chat/v1',
    },
  },
  {
    providerId: 'minimax-cn',
    displayName: 'MiniMax (CN)',
    baseUrl: 'https://api.minimaxi.com/v1',
    logo: 'minimax.png',
    docUrl: 'https://platform.minimaxi.com',
    modelListUrl: 'https://platform.minimaxi.com/docs/guides/quickstart',
    officialUrl: 'https://minimaxi.com',
    models: ['MiniMax-Text-01'],
    group: 'china',
    // MiniMax-M3 / MiniMax-M2.7 on CN are served via Anthropic
    // Messages on https://api.minimaxi.com/anthropic. Without
    // this default the form would default to openai-completions
    // and the chat would 404 on the OpenAI endpoint.
    defaultApi: 'anthropic-messages',
    // 同 minimax 的国内站。协议切换时表单查这里。
    protocolEndpoints: {
      'anthropic-messages': 'https://api.minimaxi.com/anthropic',
      'openai-completions': 'https://api.minimaxi.com/v1',
      'openai-responses': 'https://api.minimaxi.com/v1',
    },
  },
  {
    providerId: 'zai',
    displayName: 'Z.AI (智谱 GLM)',
    baseUrl: 'https://api.z.ai/v1',
    // v1.0.27-pi D — use the existing zhipu.png asset (智谱 owns Z.AI's
    // GLM models under the same visual brand) instead of a missing
    // zai.png that would have rendered as a blank square.
    logo: 'zhipu.png',
    docUrl: 'https://docs.z.ai',
    modelListUrl: 'https://docs.z.ai/guides/overview/quick-start',
    officialUrl: 'https://z.ai',
    models: ['glm-4.6', 'glm-4.5', 'glm-4.5-air'],
    group: 'china',
  },
  {
    providerId: 'xiaomi',
    displayName: 'Xiaomi MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    // v1.0.27-pi D — bundled xiaomi.svg (Xiaomi orange #FF6700, "Mi"
    // wordmark) ships with the public assets; previously missing →
    // rendered as a blank square in the picker.
    logo: 'xiaomi.svg',
    docUrl: 'https://docs.xiaomimimo.com',
    modelListUrl: 'https://docs.xiaomimimo.com',
    officialUrl: 'https://xiaomimimo.com',
    models: ['mimo-v2-flash'],
    group: 'china',
  },
  {
    // ⭐ v1.0.40 / plan 196 P2-8 —— pi-ai 1.10.0 已内置（1.3.0 就有，只是我们
    // 没收录）⇒ 用户过去只能手工加一条 Aliyun 兼容端点，且丢掉
    // thinkingFormat: qwen / 窗口 / cost 元数据。收录后这些全部走目录真值。
    //
    // 真值来源：pi-ai 1.10.0 `dist/providers/data/qwen-token-plan-cn.json`
    //（19 个模型，api=openai-completions，baseUrl 见下）。
    // ⚠️ 这里**不写 `modelWindows`** —— pi-ai 认识的厂商一律走目录真值，
    //   写了反而会覆盖它（见 `modelWindows` 的纪律）。
    providerId: 'qwen-token-plan-cn',
    displayName: 'Qwen Token Plan (CN)',
    baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
    logo: null,
    docUrl: 'https://help.aliyun.com/zh/model-studio/',
    modelListUrl: 'https://help.aliyun.com/zh/model-studio/',
    officialUrl: 'https://bailian.console.aliyun.com',
    models: [
      'qwen4-max',
      'qwen3.8-max',
      'glm-5.3',
      'kimi-k3.1-pro',
      'deepseek-v4.1-flash-1017',
    ],
    group: 'china',
    defaultApi: 'openai-completions',
    notes: '阿里云百炼 Token Plan（团队版）—— 同一端点下同时提供 Qwen / GLM / Kimi / DeepSeek',
  },
  // ── 国内主流（OpenAI 兼容）────────────────────────────────────────
  // ⭐ v1.0.40 / plan 196 P2-8 —— pi-ai 1.10.0 **仍无**这些厂商（已核
  // `dist/providers/data/` 全量清单：只有 ant-ling / zai-coding-cn /
  // qwen-token-plan* / xiaomi-token-plan* 等），所以由我们自带
  // baseUrl + 常用模型 + 窗口，避免每个用户手工填。
  //
  // 共同口径：全部是 **OpenAI Chat Completions 兼容**（`defaultApi`），
  // Bearer 鉴权；sidecar 走「目录 miss → 按 baseUrl 合成」那条既有路径
  // （与用户手工加自定义厂商完全同一条），窗口靠 `modelWindows` 预填。
  {
    // 端点与模型出处：腾讯云《混元调用指南》
    // https://cloud.tencent.com/document/product/1823/132252
    //（hy4-preview：上下文 1024k / 最大输入 960k / 最大输出 64k；
    //  hy3：256k / 192k / 128k）。窗口取**保守值** 1,000,000（官方标 1024k），
    //  宁可略小也不要让 SDK 以为可以塞超过上游上限的上下文。
    providerId: 'tencent-hunyuan',
    displayName: '腾讯混元 (TokenHub)',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    logo: null,
    docUrl: 'https://cloud.tencent.com/document/product/1823/132252',
    modelListUrl: 'https://cloud.tencent.com/document/product/1823/132252',
    officialUrl: 'https://cloud.tencent.com/product/hunyuan',
    models: ['hy4-preview', 'hy3'],
    group: 'china-compat',
    defaultApi: 'openai-completions',
    modelWindows: {
      'hy4-preview': { contextWindow: 1_000_000, maxTokens: 64_000 },
      hy3: { contextWindow: 256_000, maxTokens: 128_000 },
    },
    notes:
      '密钥用 TokenHub 控制台的 API Key；旧版端点 api.hunyuan.cloud.tencent.com/v1（hunyuan-* 模型）需自行改「API 地址」',
  },
  {
    // 端点与模型出处：华为云《OpenAI 兼容接口》
    // https://support.huaweicloud.com/model-call-maas/model-call-021.html
    //（base_url = https://api.modelarts-maas.com/openai/v1，仅「西南-贵阳一」）；
    // 窗口出处：华为云 MaaS 产品页（DeepSeek-V4.1-Flash-1017 / GLM-5.3 均为 1M 上下文）。
    providerId: 'huawei-maas',
    displayName: '华为云 MaaS (ModelArts)',
    baseUrl: 'https://api.modelarts-maas.com/openai/v1',
    logo: null,
    docUrl: 'https://support.huaweicloud.com/model-call-maas/model-call-021.html',
    modelListUrl: 'https://support.huaweicloud.com/model-call-maas/model-call-021.html',
    officialUrl: 'https://www.huaweicloud.com/product/maas.html',
    models: ['deepseek-v4.1-flash-1017', 'glm-5.3'],
    group: 'china-compat',
    defaultApi: 'openai-completions',
    modelWindows: {
      'deepseek-v4.1-flash-1017': { contextWindow: 1_000_000 },
      'glm-5.3': { contextWindow: 1_000_000 },
    },
    notes: '仅「西南-贵阳一」区域；模型上下线频繁，可用 GET /v2/models 拉实时清单',
  },
  {
    // 端点出处：硅基流动官方文档（base_url 必须带末尾 /v1）。
    // 窗口出处：siliconflow.com 模型页（deepseek-ai/DeepSeek-V3：Context length
    // 164K / Max Tokens 164K）与官方 OpenClaw 接入文档（zai-org/GLM-4.6：200000 / 8192）。
    providerId: 'siliconflow',
    displayName: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    logo: null,
    docUrl: 'https://docs.siliconflow.cn/',
    modelListUrl: 'https://cloud.siliconflow.cn/models',
    officialUrl: 'https://siliconflow.cn',
    models: ['deepseek-ai/DeepSeek-V3', 'zai-org/GLM-4.6'],
    group: 'china-compat',
    defaultApi: 'openai-completions',
    modelWindows: {
      'deepseek-ai/DeepSeek-V3': { contextWindow: 164_000, maxTokens: 164_000 },
      'zai-org/GLM-4.6': { contextWindow: 200_000, maxTokens: 8_192 },
    },
    notes: '模型 id 形如「厂商/模型名」，以模型广场为准；这里只预置两个常用模型',
  },
  {
    // 端点与模型出处：百度《千帆 ModelBuilder 快速开始》
    // https://ai.baidu.com/ai-doc/WENXINWORKSHOP/wm9cvs292
    //（base_url = https://qianfan.baidubce.com/v2，v2 对齐 OpenAI 协议，
    //  鉴权 Bearer bce-v3/ALTAK-…）。窗口按官方模型名里的 8k / 128k 档位。
    providerId: 'baidu-qianfan',
    displayName: '百度千帆 (ERNIE)',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    logo: null,
    docUrl: 'https://ai.baidu.com/ai-doc/WENXINWORKSHOP/wm9cvs292',
    modelListUrl: 'https://ai.baidu.com/ai-doc/WENXINWORKSHOP/wm9cvs292',
    officialUrl: 'https://console.bce.baidu.com/qianfan/ais/console/apiKey',
    models: ['ernie-4.0-turbo-128k', 'ernie-4.0-turbo-8k'],
    group: 'china-compat',
    defaultApi: 'openai-completions',
    modelWindows: {
      'ernie-4.0-turbo-128k': { contextWindow: 131_072 },
      'ernie-4.0-turbo-8k': { contextWindow: 8_192 },
    },
    notes: '密钥形如 bce-v3/ALTAK-…（Bearer）；预置服务与定制服务的模型名不同',
  },
  {
    // 端点与模型出处：讯飞《星火认知大模型 http 接口文档》
    // https://www.xfyun.cn/doc/spark/HTTP调用文档.html
    //（base_url = https://spark-api-open.xf-yun.com/v1；4.0Ultra 最大输入/输出
    //  各 32K，Pro-128K 输入 128K / 输出 4K，Lite 输入 8K / 输出 4K）。
    // ⚠️ Max 套餐（generalv3.5 / max-32k）已于 2026-03-10 下线 ⇒ 不预置。
    providerId: 'iflytek-spark',
    displayName: '讯飞星火 (Spark)',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    logo: null,
    docUrl: 'https://www.xfyun.cn/doc/spark/HTTP%E8%B0%83%E7%94%A8%E6%96%87%E6%A1%A3.html',
    modelListUrl: 'https://www.xfyun.cn/doc/spark/HTTP%E8%B0%83%E7%94%A8%E6%96%87%E6%A1%A3.html',
    officialUrl: 'https://xinghuo.xfyun.cn',
    models: ['4.0Ultra', 'pro-128k', 'lite'],
    group: 'china-compat',
    defaultApi: 'openai-completions',
    modelWindows: {
      '4.0Ultra': { contextWindow: 32_768, maxTokens: 32_768 },
      'pro-128k': { contextWindow: 131_072, maxTokens: 4_096 },
      lite: { contextWindow: 8_192, maxTokens: 4_096 },
    },
    notes: '密钥用控制台「HTTP 服务接口认证信息」里的 APIPassword（每个模型版本各一个）',
  },
  // ── Local OpenAI-compatible servers (no API key, baseUrl only) ────
  {
    providerId: 'ollama',
    displayName: 'Ollama (local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    logo: 'ollama.png',
    docUrl: 'https://github.com/ollama/ollama/blob/main/docs/api.md',
    modelListUrl: 'https://ollama.com/library',
    officialUrl: 'https://ollama.com',
    models: [],
    group: 'local',
    notes: 'Local server, no API key',
  },
  {
    providerId: 'lmstudio',
    displayName: 'LM Studio (local)',
    baseUrl: 'http://127.0.0.1:1234/v1',
    logo: 'lmstudio.png',
    docUrl: 'https://lmstudio.ai/docs',
    modelListUrl: 'https://lmstudio.ai/models',
    officialUrl: 'https://lmstudio.ai',
    models: [],
    group: 'local',
    notes: 'Local server, no API key',
  },
  {
    providerId: 'vllm',
    displayName: 'vLLM (local)',
    baseUrl: 'http://127.0.0.1:8000/v1',
    logo: 'vllm.png',
    docUrl: 'https://docs.vllm.ai',
    modelListUrl: 'https://docs.vllm.ai/en/latest/models/supported_models.html',
    officialUrl: 'https://vllm.ai',
    models: [],
    group: 'local',
    notes: 'Local server, no API key',
  },
];

/** Quick lookup: providerId → provider entry. */
export const BUILTIN_PROVIDERS_BY_ID: Record<string, BuiltinProvider> =
  Object.fromEntries(BUILTIN_PROVIDERS.map((p) => [p.providerId, p]));

/**
 * Quick lookup: displayName → provider entry.
 *
 * 2026-08-20 — Plan 36 follow-up. `displayName` → `providerId` resolution
 * lives in `providerId` so all renderer modules route through one
 * normalizer (instead of the three different mangling recipes we had).
 * `builtinProviders` only owns the catalog data and the entries
 * themselves; the by-displayName map is a thin lookup kept here for
 * in-package callers that want the full BuiltinProvider object.
 *
 * For the *id* alone, prefer:
 *
 *   import { providerIdFromDisplayName } from './providerId';
 *
 * Pairs with the aliasMap in `apps/desktop/src-tauri/resources/embedded/
 * agent-server/src/pi-runtime.ts::resolvePinnedModel` (defense in depth).
 */
export const BUILTIN_PROVIDERS_BY_DISPLAY_NAME: Record<string, BuiltinProvider> =
  Object.fromEntries(BUILTIN_PROVIDERS.map((p) => [p.displayName, p]));

/**
 * Group labels for the picker sidebar.
 */
export const PROVIDER_GROUP_LABELS: Record<BuiltinProvider['group'], string> = {
  global: 'Global',
  china: '国内',
  'china-compat': '国内主流（OpenAI 兼容）',
  cloud: 'Cloud',
  local: 'Local',
};

/**
 * ⭐ v1.0.40 / plan 196 P2-8 —— 分组的**渲染顺序**（唯一真值）。
 *
 * 过去 `ApiProviderConfigForm` 里硬编码了 `['global','china','cloud','local']`
 * ⇒ 新增分组会**静默不显示**（条目还在，只是没有分组头、整组消失）。
 * 现在顺序由这里给出，UI 只消费它；守卫见 `builtinProviders.test.ts`。
 */
export const PROVIDER_GROUP_ORDER: ReadonlyArray<BuiltinProvider['group']> = [
  'global',
  'china',
  'china-compat',
  'cloud',
  'local',
];

/**
 * ⭐ v1.0.40 / plan 196 P2-8 —— 把目录自带的窗口翻译成 `ModelEntry.modelMeta`。
 *
 * 单一翻译点（coding-standards §10）：`catalog.findBuiltinTemplateByPiId` 与
 * `ApiProviderConfigForm` 都从这里取，**不要各自再写一份映射**。
 *
 * @returns 没有预置窗口时返回 `undefined`（= 「不知道」，下游按既有口径处理，
 *          绝不返回空对象冒充「声明过」）。
 */
export function builtinModelMeta(
  provider: BuiltinProvider,
): Record<string, { contextWindow: number; maxTokens?: number }> | undefined {
  if (!provider.modelWindows) return undefined;
  const out: Record<string, { contextWindow: number; maxTokens?: number }> = {};
  for (const [modelId, win] of Object.entries(provider.modelWindows)) {
    out[modelId] = { ...win };
  }
  return out;
}
