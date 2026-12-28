/**
 * `known-model-windows.ts` —— **已知模型的上下文窗口真值表**。
 *
 * ── 它解决什么（2026-11-17 真机取证）────────────────────────────────
 *
 * 同一个 `MiniMax-M3.1-Flash`，在两个地方被报成**两个不同的窗口**：
 *
 * | 口径 | 值 | 来源 |
 * |---|---|---|
 * | **sidecar 运行时**（`entry.session.model.contextWindow`） | **128,000** | SDK 兜底 `definition.contextWindow ?? 128000` |
 * | **前端药丸**（`DEFAULT_FALLBACK_CONTEXT_WINDOW`） | 1,000,000 | 前端「不知道就兜 1M」 |
 *
 * ⇒ 真实占用 136,590 / 窗口 128,000 = **107%**（已超窗），
 *   而药丸显示成「12%（1000k）」⇒ **危险信号被掩盖了**。
 *
 * ## 为什么 SDK 兜底成了 128k（根因，不是「配置没填」）
 *
 * `syncModelsJson()` 有一段「从**纯内置目录**按「同 provider + 同 model id」
 * 继承 `contextWindow` / `maxTokens`」的逻辑（plan 072 A1）——
 * 本意是补回被同步抹掉的目录真值。
 *
 * 但实测（`packages/clawdao/scripts/tmp` 复现）：
 *
 *   ```ts
 *   catalog.lookup('minimax-cn', 'MiniMax-M3.1-Flash')  // ⇒ undefined
 *   catalog.lookup('minimax-cn', 'MiniMax-M3')           // ⇒ {contextWindow:1000000,…}
 *   ```
 *
 * ⇒ **因为 pi-ai 的内置目录数据文件里根本没有 `MiniMax-M3.1-Flash`**：
 * `node_modules/@earendil-works/pi-ai/dist/providers/data/minimax-cn.json`
 * 只有 `MiniMax-M2.7` / `MiniMax-M2.7-highspeed` / `MiniMax-M3`。
 *
 * ⇒ 继承必然 miss ⇒ 落 SDK 兜底 128,000 ⇒ **真实窗口被低估了 8 倍**。
 *
 * ⚠️ 顺带暴露的第二层问题：**继承的判据是「同 provider + 同 id」**，
 * 而 `minimax-cn` 是 ClawDao 的**自定义 provider id**（不是 pi-ai 内置的
 * `minimax`）⇒ 就算内置目录里有这个模型，按 provider 过滤也会 miss。
 *
 * ## 真值从哪来（权威来源）
 *
 * `MiniMax-M3.1-Flash` 的上下文窗口 = **1,000,000**：
 *
 * - MiniMax 官方 API 文档（platform.minimax.io）：*1M context window*；
 * - 官方 HuggingFace 模型卡：*context window of up to 1M tokens*；
 * - OpenRouter：*1,048,576 token context window*。
 *
 * ⇒ 本表**只登记「内置目录查不到、但窗口已被权威来源确认」的模型**。
 *
 * ## 为什么用表而不是改 SDK 目录
 *
 * 与 `pi-chat-utils.ts` 的 `VISION_CAPABILITY_PATCH` **同款纪律**：
 * 表驱动、不 hardcode 业务规则、加新模型只需扩表；
 * 等 pi-ai 上游把 catalog 修对后，本表变成 no-op（`lookup` 先命中就不查表）。
 *
 * @module server/known-model-windows
 */

/** 一条已知模型的窗口真值。 */
export interface KnownModelWindow {
  /** provider id（`minimax-cn` / `minimax` / …）。 */
  provider: string;
  /** 模型 id **精确匹配**（不用前缀 —— 前缀会把 M2.7 误伤成 M3）。 */
  modelId: string;
  /** 上下文窗口（tokens）。 */
  contextWindow: number;
  /** 单次输出上限（tokens）。 */
  maxTokens?: number;
}

/**
 * 已知模型窗口真值表。
 *
 * ⚠️ 判据 = **provider + 精确 model id**。
 * ⚠️ 故意**不**用 `idPrefix`：本表登记的是「目录里没有的**具体**模型」，
 *    用前缀会让 `MiniMax-M3.1-Flash` 顺带匹配到别的模型 ⇒ 拿错窗口。
 */
export const KNOWN_MODEL_WINDOWS: ReadonlyArray<KnownModelWindow> = [
  // MiniMax-M3.1-Flash —— pi-ai 内置目录（providers/data/minimax-cn.json）
  // 里没有它 ⇒ `catalog.lookup` 必然 miss ⇒ 落 128k 兜底（真值被低估 8 倍）。
  //
  // 官方窗口 = 1M（platform.minimax.io / 官方 HF 模型卡 / OpenRouter 均一致）。
  // maxTokens = 512,000 —— 与同族 `MiniMax-M3` 的内置目录值一致
  // （M3.1 是 M3 的迭代，官方推荐输出上限同为 131,072，SDK 侧沿用同族真值）。
  { provider: 'minimax-cn', modelId: 'MiniMax-M3.1-Flash', contextWindow: 1_000_000, maxTokens: 512_000 },
  { provider: 'minimax',    modelId: 'MiniMax-M3.1-Flash', contextWindow: 1_000_000, maxTokens: 512_000 },

  // DeepSeek-V4.1-Flash-1214 —— 同端点内置目录 `qwen-token-plan-cn.json`
  // 收录到 -1017 为止（-1017 与 `deepseek-v4.1-flash` 均为 1,000,000 / 384,000），
  // -1214 是更新版 ⇒ 精确 id 查目录必然 miss ⇒ 落 128k 兜底（低估 ~8 倍）。
  // 窗口与输出上限沿用同族真值（DeepSeek V4.1 Flash 官方 1M 上下文窗口）。
  { provider: 'aliyun',             modelId: 'deepseek-v4.1-flash-1214', contextWindow: 1_000_000, maxTokens: 384_000 },
  { provider: 'qwen-token-plan-cn', modelId: 'deepseek-v4.1-flash-1214', contextWindow: 1_000_000, maxTokens: 384_000 },
];

/**
 * ClawDao 自定义 provider id → pi-ai 内置目录 provider id 的**端点别名**。
 *
 * ## 为什么需要它（2026-12-27 真机取证）
 *
 * 用户模型管理页里把 `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`
 * 配成 provider id `aliyun`，而 pi-ai 内置目录里同一个 baseUrl 叫
 * `qwen-token-plan-cn`（含 `qwen4-max`=1M、`glm-5.4`=1,048,576、
 * `deepseek-v4.1-flash`=1M 等 20 个模型）。
 *
 * `syncModelsJson` 的 `catalog.lookup(p.id, m.id)` 按「provider id + 精确 model id」
 * 查目录 ⇒ `aliyun` 必然 miss ⇒ 这一整组模型全部落 SDK 128k 兜底
 * ⇒ 药丸、70% 裁剪水位、自动压缩阈值全算在错的分母上。
 *
 * ⚠️ **必须同时校验 baseUrl 前缀**：同样是 `aliyun` 这个名字，如果用户以后配的是
 * 别的端点（如 DashScope），绝不能借 `qwen-token-plan-cn` 的窗口真值。
 */
export interface ProviderCatalogAlias {
  /** ClawDao 自定义 provider id（精确匹配，不区分大小写）。 */
  provider: string;
  /** pi-ai 内置目录里的 provider id。 */
  catalogProvider: string;
  /** 只有 baseUrl 以此开头时才允许借用目录真值。 */
  baseUrlPrefix: string;
}

export const PROVIDER_CATALOG_ALIASES: ReadonlyArray<ProviderCatalogAlias> = [
  {
    provider: 'aliyun',
    catalogProvider: 'qwen-token-plan-cn',
    baseUrlPrefix: 'https://token-plan.maas.qianwenaiapi.com',
  },
];

/** 内置目录最小查询接口（与 `pi-runtime.ts::BuiltinModelCatalog` 同形）。 */
export interface BuiltinCatalogLookup {
  lookup(
    providerId: string,
    modelId: string,
  ): { contextWindow?: number; maxTokens?: number; input?: readonly string[] } | undefined;
}

/**
 * 查内置目录真值，必要时按 `PROVIDER_CATALOG_ALIASES` 借同端点目录。
 *
 * 优先级：直接命中 → 端点别名命中 → `undefined`（交回 `resolveContextWindow`）。
 */
export function lookupBuiltinCatalogTruth(
  catalog: BuiltinCatalogLookup,
  providerId: string,
  modelId: string,
  baseUrl?: string,
): ReturnType<BuiltinCatalogLookup['lookup']> {
  const direct = catalog.lookup(providerId, modelId);
  if (direct) return direct;
  if (!providerId || !baseUrl) return undefined;
  const alias = PROVIDER_CATALOG_ALIASES.find(
    (a) => a.provider.toLowerCase() === providerId.toLowerCase() &&
      baseUrl.toLowerCase().startsWith(a.baseUrlPrefix.toLowerCase()),
  );
  return alias ? catalog.lookup(alias.catalogProvider, modelId) : undefined;
}

/**
 * 查已知模型窗口真值。
 *
 * @param providerId provider id（**不区分大小写**）
 * @param modelId 模型 id（**精确匹配**）
 * @returns 命中则返回真值；未命中返回 `undefined`
 */
export function lookupKnownModelWindow(
  providerId: string,
  modelId: string,
): { contextWindow?: number; maxTokens?: number } | undefined {
  if (!providerId || !modelId) return undefined;
  const hit = KNOWN_MODEL_WINDOWS.find(
    (r) => r.provider.toLowerCase() === providerId.toLowerCase() && r.modelId === modelId,
  );
  if (!hit) return undefined;
  const out: { contextWindow?: number; maxTokens?: number } = {};
  if (typeof hit.contextWindow === 'number' && hit.contextWindow > 0) {
    out.contextWindow = hit.contextWindow;
  }
  if (typeof hit.maxTokens === 'number' && hit.maxTokens > 0) {
    out.maxTokens = hit.maxTokens;
  }
  return Object.keys(out).length ? out : undefined;
}
