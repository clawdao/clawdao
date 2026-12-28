/**
 * src/pi-chat-utils.ts — shared model synthesis helpers (Plan 037-B).
 *
 * Extracted from pi-chat.ts so both the chat path (`resolveModel` in
 * pi-chat.ts) and the session-pin path (`resolvePinnedModel` in
 * pi-runtime.ts) can synthesize a minimal Model for OpenAI-compatible
 * endpoints without duplicating the 32k/4096 defaults.
 */
import type { Api, Model } from '@earendil-works/pi-ai';

/**
 * Non-chat baseUrl guard — video / image / audio generation endpoints
 * must never override a chat model's baseUrl (a video-gen URL like
 * "https://api.minimaxi.com/v1/video_generation" used as the chat
 * endpoint causes 404/401 errors). Shared by pi-chat.resolveModel,
 * pi-runtime.resolvePinnedModel and needsModelRepin (§10 single
 * mechanism — keep the path list here only).
 */
const NON_CHAT_PATHS = ['/video_generation', '/image_generation', '/audio/generation'];

export function isNonChatBaseUrl(baseUrl: string): boolean {
  return NON_CHAT_PATHS.some((p) => baseUrl.includes(p));
}

/**
 * ⭐ 协议族 —— baseUrl 的**路径约定**按 wire format 分成两族，互不通用：
 *
 *  · openai 族：baseUrl 以 `/v1` 结尾 ⇒ SDK 再拼 `/chat/completions` 或 `/responses`
 *  · anthropic 族：baseUrl 以 `/anthropic` 结尾 ⇒ SDK 再拼 `/v1/messages`
 *
 * **为什么需要判族**（2026-10-21 用户实测修复）：
 *
 * 渲染层在用户**没显式选协议**时只下发 `baseUrl`（`entry.api` 是
 * undefined，见 `llm-handler.ts:154`），而 sidecar 的
 * `resolvePinnedModel` / `resolveModel` 过去会**独立地**把 baseUrl 盖到
 * 目录命中的模型上、**不动 api** ⇒ 产出「anthropic-messages 的 api
 * ＋ OpenAI 端点的 baseUrl」这种**混搭**：
 *
 * ```
 * https://api.minimax.cn/v1（OpenAI 端点）+ anthropic wire
 *   ⇒ SDK 拼出 https://api.minimax.cn/v1/messages
 *   ⇒ 上游 404 page not found（裸文本，无 JSON 错误体）
 * ```
 *
 * 实测受害模型：`minimax-cn/MiniMax-M3`（目录真值是
 * `anthropic-messages` @ `https://api.minimaxi.com/anthropic`，
 * 用真 key 实测 200 OK）。
 *
 * ⇒ **端点与协议必须成对**，换其中一半之前先验族。
 * 本模块是这道守卫的**唯一归属**（coding-standards §10 单一机制）——
 * `pi-runtime.resolvePinnedModel` / `pi-runtime.needsModelRepin` /
 * `pi-chat.resolveModel` 三个出口共用。
 */
export type ProtocolFamily = 'openai' | 'anthropic' | 'unknown';

/**
 * 从 baseUrl 推断它服务哪一族协议。
 * 识别不出时返回 `'unknown'` ⇒ 守卫**放行**（宁可放行，也不要因为
 * 猜不出来就拦住用户的显式配置）。
 */
export function baseUrlProtocolFamily(baseUrl: string | undefined): ProtocolFamily {
  const u = (baseUrl ?? '').trim().replace(/\/+$/, '').toLowerCase();
  if (!u) return 'unknown';
  if (u.endsWith('/anthropic')) return 'anthropic';
  if (/\/v\d+$/.test(u)) return 'openai';
  return 'unknown';
}

/** 从 wire api 推断它需要哪一族端点。识别不出时返回 `'unknown'`（放行）。 */
export function apiProtocolFamily(api: string | undefined): ProtocolFamily {
  if (!api) return 'unknown';
  if (api === 'anthropic-messages') return 'anthropic';
  if (api.startsWith('openai-')) return 'openai';
  return 'unknown';
}

/**
 * 端点与协议是否配套。
 *
 * 认不出任一侧 ⇒ **放行**。只有「两边都认得出、且族不同」才判为不配套。
 * 传 `undefined` 等价于「认不出」⇒ 放行。
 */
export function isEndpointCompatibleWithApi(api: string | undefined, baseUrl: string | undefined): boolean {
  const a = apiProtocolFamily(api);
  const b = baseUrlProtocolFamily(baseUrl);
  if (a === 'unknown' || b === 'unknown') return true;
  return a === b;
}

/**
 * ⭐ v1.0.33 / fix-13 —— 把**不成对**的 (协议, 端点) 修正成成对的。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 * fix-11 给「目录命中」路径加了族校验，但它**漏掉了「目录 miss → 合成兜底」
 * 那条路径**（`resolvePinnedModel` 的 path 2）。而那条路径恰恰是**冷启动
 * 必然进入**的路径：
 *
 *   渲染层冷启动推空集 ⇒ sidecar 抹掉 models.json 里已同步的 provider
 *   ⇒ 目录 miss ⇒ 走合成兜底 ⇒ **原样拼**渲染层给的 (api, baseUrl)
 *   ⇒ 若这一对本身不成对（anthropic wire + `/v1` 端点）
 *   ⇒ SDK 拼出 `https://host/v1/v1/messages` ⇒ 上游 **404 page not found**
 *
 * 本机日志实测（2026-10-21）：`15:37:52 LLM 请求失败: 404 404 page not found`，
 * 而 `15:38:06` 重新同步目录（providers: 2）之后同一会话立刻成功。
 *
 * ── 判据：谁是地面真相 ──────────────────────────────────────────────────
 * **端点**是地面真相 —— 一台服务器只讲一种端点布局；「协议」是客户端的
 * 说法。所以冲突时**改协议、保留端点**：
 *
 *   端点 `/anthropic`  ⇒ 协议 `anthropic-messages`
 *   端点 `/v1`         ⇒ 协议 `openai-completions`（OpenAI 族里最通用的一种；
 *                         `openai-responses` 也是同族，但并非所有厂商都实现了它）
 *
 * 认不出任一侧（unknown）⇒ **不修改**（放行用户的显式配置）。
 */
export function reconcileProtocolWithEndpoint(
  api: string | undefined,
  baseUrl: string | undefined,
): { api: string | undefined; changed: boolean; reason?: string } {
  if (!baseUrl) return { api, changed: false };
  if (isEndpointCompatibleWithApi(api, baseUrl)) return { api, changed: false };
  const endpointFamily = baseUrlProtocolFamily(baseUrl);
  const apiFamily = apiProtocolFamily(api);
  // 认不出端点族 ⇒ 无从判断 ⇒ 放行（与 isEndpointCompatibleWithApi 同口径）。
  if (endpointFamily === 'unknown' || apiFamily === 'unknown') {
    return { api, changed: false };
  }
  const corrected = endpointFamily === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
  return {
    api: corrected,
    changed: true,
    reason:
      `协议 ${api}（${apiFamily} 族）与端点 ${baseUrl}（${endpointFamily} 族）不成对 ` +
      `⇒ 按端点族改用 ${corrected}，避免拼出 404 路径`,
  };
}

/**
 * Build a minimal Model for custom / local servers. `api` defaults to
 * 'openai-completions' (the OpenAI-compatible wire format ollama /
 * lmstudio / vLLM / custom endpoints speak); pass an explicit `api`
 * (e.g. 'anthropic-messages') when the endpoint uses another protocol.
 * contextWindow / maxTokens stay at the historical 32k / 4096 defaults.
 *
 * ⭐⭐ v1.0.39 / 用户批注 #1 —— **`input` 不再写死 `['text']`**。
 *
 * 这里原本是 `input: ['text']`，也就是和 `syncModelsJson` 的老毛病同一个
 * 错误：「**我们不知道这个模型支不支持图片**」被伪造成「**它不支持图片**」。
 *
 * 真机链路（2026-12）：当前模型 `minimax-cn/MiniMax-M4` 既不在 pi-ai 内置
 * 目录里（1.3.0 只到 M3），也没被渲染层同步进 `models.json` ⇒
 *
 * ```
 * resolvePinnedModel → _modelRuntime.getModel() 返回 undefined（不抛错！）
 *   ⇒ path 2 合成兜底 → synthesizeModel(input: ['text'])
 *   ⇒ patch 表（M2* / M3）接不住 M4
 *   ⇒ SDK modelFromJson 收到 ['text'] ⇒ downgradeUnsupportedImages()
 *   ⇒ 用户附的图被静默换成「(image omitted: model does not support images)」
 *   ⇒ read 工具回「[Current model does not support images…]」
 *   ⇒ LLM 回「我的模型不能直接看图」
 * ```
 *
 * ⇒ 现在**和 `syncModelsJson` 走同一条判定**（`resolveSyncedModelInput`，
 *   coding-standards §10 单一机制）：声明值 → （无声明）fail-open
 *   `['text','image']`。**「不知道」≠「不支持」**：宁可让上游显式报
 *   400（可诊断），也不要静默丢用户的图。
 *
 * `opts.input` 供调用方带上**已知真值**（渲染层声明的模态）；不给即
 * 「无元数据」⇒ fail-open。
 */
export function synthesizeModel(
  provider: string,
  modelId: string,
  opts: { api?: string; baseUrl: string; input?: readonly string[] },
): Model<Api> {
  return patchModelInputCapability({
    id: modelId,
    name: modelId,
    api: (opts.api ?? 'openai-completions') as Api,
    provider,
    baseUrl: opts.baseUrl,
    reasoning: false,
    input: resolveSyncedModelInput({ declaredInput: opts.input }).input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
    maxTokens: 4_096,
  });
}

/**
 * v1.0.30 — Catalog drift patch.
 *
 * pi-ai 的 auto-generated catalog 把 `MiniMax-M2` / `MiniMax-M2.7` /
 * `MiniMax-M2.7-highspeed` 标成 `input: ['text']`（缺 'image'），但
 * MiniMax M2 系列实际上原生支持 vision（同 M3 一样能在 Anthropic
 * Messages wire 上传 `image` content block）。这个 catalog 错误让
 * ClawDao 端即便把 image blocks 透传到 SDK，SDK 也会**静默丢弃**——
 * LLM 收到 prompt 里的"[图片: xxx]"占位符但收不到图数据，回复"我
 * 看不到图"。
 *
 * 修法：在 resolvePinnedModel / resolveModel / synthesizeModel **三
 * 个出口**都强制 union 上 'image'。表驱动、不 hardcode 业务规则，
 * 加新 model 只需扩表。
 *
 * 关联 P0 测试：`__tests__/resolvePinnedModel.test.ts:50-60`（M3）
 * + `__tests__/modelCapabilityPatch.test.ts`（M2 / M2.7 family）。
 *
 * 跟上游修复并存：等 pi-ai catalog 修对后，本函数变成 no-op。
 */
const VISION_CAPABILITY_PATCH: ReadonlyArray<{
  provider: string;
  idPrefix?: string;
  /** Add these to model.input if missing. */
  addInputs: ReadonlyArray<'image' | 'audio' | 'pdf'>;
}> = [
  // MiniMax M2 family — pi-ai catalog drift, M2.x all support vision
  { provider: 'minimax-cn', idPrefix: 'MiniMax-M2', addInputs: ['image'] },
  { provider: 'minimax',    idPrefix: 'MiniMax-M2', addInputs: ['image'] },
  // v1.0.31 (plan 064) — MiniMax-M3 catalog is currently correct (input
  // already includes 'image' in pi-ai 0.80.10), but `synthesizeModel`
  // path 2 (catalog miss + fallback.baseUrl) starts from `input: ['text']`
  // and the patch loop has no rule for M3 — so a sync-race / proxy
  // rebuild / drift to a third-party endpoint would silently drop
  // vision. Add the patch explicitly so all three resolution paths
  // converge to the same capability declaration. The pi-ai upstream
  // catalog fix supersedes this once it lands.
  { provider: 'minimax-cn', idPrefix: 'MiniMax-M3', addInputs: ['image'] },
  { provider: 'minimax',    idPrefix: 'MiniMax-M3', addInputs: ['image'] },
];

export function patchModelInputCapability<M extends { provider: string; id: string; input: readonly string[] }>(model: M): M {
  for (const rule of VISION_CAPABILITY_PATCH) {
    if (model.provider !== rule.provider) continue;
    if (rule.idPrefix && !model.id.startsWith(rule.idPrefix)) continue;
    const merged = new Set(model.input);
    for (const cap of rule.addInputs) merged.add(cap);
    if (merged.size === model.input.length) return model; // already correct
    return { ...model, input: Array.from(merged) };
  }
  return model;
}

/**
 * ⭐ 落 `~/.clawdao/models.json` 的 `input`（模型输入模态）解析。
 *
 * ## 为什么必须**显式**写（不能留空）
 *
 * SDK 的 `modelFromJson`（`core/provider-composer.js`）对未声明的输入
 * 模态**兜底成纯文本**：
 *
 * ```js
 * input: (definition.input ?? ["text"]),
 * ```
 *
 * 而 `syncModelsJson` 过去写进 models.json 的模型定义**只有**
 * `id / name / api / baseUrl / contextWindow / maxTokens` —— **从不带
 * `input`**。于是「**我们不知道这个模型支不支持图片**」被 SDK 伪造成
 * 「**它不支持图片**」，后果不是报错而是**静默丢弃**：
 *
 * ```
 * 用户附图 → session.prompt(prompt, { images }) ✅ 真的传了
 *         → 模型解析结果 input=['text'] ⇒ SDK 把 image blocks 丢掉
 *         → LLM 只收到文字 ⇒ 回复「我看不到图」
 * ```
 *
 * 实测（2026-12 本机 `~/.clawdao/models.json`）：`minimax-cn/MiniMax-M4`
 * 同步后无 `input` 字段 ⇒ 落进这条路径。pi-ai 内置目录里当时还没有
 * M4（只有 M2.7 / M2.7-highspeed / M3），所以 `VISION_CAPABILITY_PATCH`
 * 那张**按模型名前缀**的表也接不住它。
 *
 * ## 判据（全部来自真实能力元数据，**不含任何模型名硬编码**）
 *
 * 0. ⭐ **渲染层声明的真值**（`models.json` 的 `models[].input`，由
 *    `providerSync` 从「模型能力标签」翻译而来 —— `image-understanding` ⇒
 *    `['text','image']`，见 web 侧 `catalog.modelInputFromCapabilities`）。
 *    这是**用户亲手配置的、最可信的一条**：标签的唯一用途就是「告诉程序
 *    这个模型能理解图片」，所以它优先于任何目录。
 * 1. **内置目录真值**（同 provider + **精确** id）—— pi-ai catalog 里
 *    该模型自己声明的 `input`（例：`MiniMax-M3` = `['text','image']`、
 *    `deepseek-v4-pro` = `['text']`）。继承，保证**同步不再抹掉
 *    真实能力元数据**（与 plan 072 A1 对 contextWindow 的做法同款）。
 * 2. **没有任何元数据**（目录 miss）—— **不臆断「仅文本」**：给
 *    `['text','image']`，把最终裁决交给上游。
 *
 *    理由：**「不知道」≠「不支持」**。当前行为把「不知道」当成「不
 *    支持」，代价是**静默**丢弃用户的图片、LLM 谎称自己看不见；而
 *    fail-open 的代价是「模型真不支持时上游显式报错」—— 显式失败比
 *    静默丢数据更可诊断，且只影响**没有任何元数据**的模型（凡 pi-ai
 *    认识的模型一律走 ① 的真值，行为逐字不变）。
 *
 * ## ⚠️ 白名单净化（安全边界）
 *
 * `ModelConfig.load` 用 typebox **整体校验** models.json（`ModelDefinition
 * Schema` 的 `input` 是 `Type.Enum(["text","image"])`）。写进一个未知的
 * 模态值 ⇒ **整份 models.json 校验失败 ⇒ 所有 provider 一起消失**。
 * ⇒ 这里只放行已知模态（当前 SDK 版本不认的一律丢弃）；`text` 是对话模型
 * 的前提，缺失时补上。
 *
 * 关联测试：`__tests__/syncedModelInput.test.ts`。
 */
export interface SyncedModelInputTruth {
  /**
   * 渲染层声明的输入模态（`models.json` 的 `models[].input`）。
   * `undefined` / 空数组 = 渲染层没有声明（**不知道**）。
   */
  declaredInput?: readonly string[];
  /**
   * 内置目录里该模型（同 provider + 精确 id）声明的 `input`。
   * `undefined` = 目录里没有这个模型（**无元数据**）。
   */
  builtinInput?: readonly string[];
}

export interface ResolvedSyncedModelInput {
  /** 落 models.json 的 `input`；**永远显式给出**，绝不留给 SDK 兜底。 */
  input: Array<'text' | 'image'>;
  /** 判定来源（测试与日志用）。 */
  source: 'declared' | 'builtin' | 'unknown-fail-open';
}

/** SDK `ModelInputModalitySchema` 当前允许的取值（`pi-ai/providers/model-schema`）。 */
const SUPPORTED_INPUT_MODALITIES = ['text', 'image'] as const;

/**
 * 把一份「模态声明」规范成 SDK 认的取值。
 *
 * @returns 规范化后的数组；**声明为空**或一个已知模态都没有时返回 `undefined`
 *   （后者例：`['audio']` ⇒ 不能凭空给视觉，也不能算「不知道」，见下面注释）。
 */
function normalizeDeclaredInput(
  raw: readonly string[] | undefined,
): Array<'text' | 'image'> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const normalized = SUPPORTED_INPUT_MODALITIES.filter((m) => raw.includes(m));
  // `text` 是所有对话模型的前提；只声明 image 时补上。
  if (!normalized.includes('text')) normalized.unshift('text');
  return normalized;
}

export function resolveSyncedModelInput(
  truth: SyncedModelInputTruth,
): ResolvedSyncedModelInput {
  // ① 渲染层声明的真值优先 —— 「用户勾了图片理解」比任何目录都可信。
  const declared = normalizeDeclaredInput(truth.declaredInput);
  if (declared) return { input: declared, source: 'declared' };
  // ② 目录真值。
  // ⚠️ 空数组 = 「目录什么都没声明」= **无元数据**（⇒ fail-open）；
  //    非空但一个已知模态都没有（如 ['audio']）= **有元数据且不含 image**
  //    （⇒ 保持纯文本，不凭空给视觉）。两者不能混为一谈。
  if (Array.isArray(truth.builtinInput) && truth.builtinInput.length > 0) {
    const normalized = normalizeDeclaredInput(truth.builtinInput);
    if (normalized) return { input: normalized, source: 'builtin' };
    return { input: ['text'], source: 'builtin' };
  }
  // ③ 什么都不知道 ⇒ fail-open。
  return { input: ['text', 'image'], source: 'unknown-fail-open' };
}
