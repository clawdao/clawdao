/**
 * ollamaCapabilities.ts — v1.0.34：Ollama **每模型能力**探测与「是否可用于对话」判定。
 *
 * ## 要解决的问题（2026-11 用户实测）
 *
 * 用户把 CEO 的模型选成本地 Ollama 的 `x/flux2-klein:latest`（一个**图像生成**
 * 模型）。它混在 Ollama 条目的 `models: string[]` 里（条目 `type: 'llm'`），
 * 模型选择器直接展示、可点；选中后发消息收到裸 400：
 *
 * ```
 * LLM 请求失败: ollama API error (400):
 *   {"message":"\"x/flux2-klein:latest\" does not support chat"}
 * ```
 *
 * 根因不是「选择器写错了」，而是**能力信息从来没被采集过**：
 * Ollama 的 `/api/tags`（目录里唯一的探测）只回模型名，不回能力；
 * 真正带能力的是 `POST {root}/api/show`（`capabilities: ["image"]` /
 * `["completion","tools","thinking"]` …）。历史 `store.bin` 里的条目
 * 连 `modelMeta` 都没有 ⇒ 谁都不知道 flux2 不能聊天。
 *
 * ## 设计口径（三条，按优先级）
 *
 * 1. **已知非对话才隐藏**：只有 capabilities 全部命中 `image` / `embedding`
 *    这一类**非对话**词表时才判 false。包含 `completion|tools|vision|thinking`
 *    任一 ⇒ 对话可用。
 * 2. **未知一律 fail-open**：没有 `modelMeta`、capabilities 为空、探测超时/失败、
 *    Ollama 老版本不回 capabilities —— 全部按「可用」处理。**绝不因为探测
 *    不可达就把用户的本地模型藏光**。
 * 3. **只作用于 Ollama 系条目**：其它 provider 的模型 id 形态与能力语义都不同
 *    （`does not support chat` 是 Ollama 特有的 400），一律不碰。
 *
 * ## 持久化
 *
 * 探测结果写进 `entry.modelMeta[modelId].capabilities`（`ModelEntry` 既有字段的
 * 扩展，见 `catalog.ts`），由 `modelSlice.refreshModelCapabilities` 落盘到
 * `store.bin` ⇒ **历史条目加载后自动补齐**，用户不需要手动改。
 *
 * ⚠️ capabilities **不会**进 `~/.clawdao/models.json`：SDK 的 ProviderConfigSchema
 *   只认 `id/name/api/baseUrl/contextWindow/maxTokens`，多写的字段会被 schema
 *   丢掉（`providerSync.SyncedModel` 因此不加这个字段）。它只是渲染层的过滤依据。
 *
 * @module services/llm/ollamaCapabilities
 */

import type { ModelEntry } from './catalog';
import { providerIdFromDisplayName } from './providerId';

/** 单次 `/api/show` 的超时。与同一目录 `callOllamaTagsEndpoint` 的 5s 一致。 */
export const OLLAMA_SHOW_TIMEOUT_MS = 5_000;

/** `/api/show` 的并发上限（本地 Ollama 是单机服务，并发太高只会排队）。 */
export const OLLAMA_SHOW_CONCURRENCY = 4;

/**
 * 探测结果缓存 TTL。存在理由：`refreshModelCapabilities` 可能在「模型加载」与
 * 「用户点检查」两处被触发，没有缓存时同一模型会被反复 POST `/api/show`。
 * 10 分钟足够覆盖一次会话；用户换模型/重新 pull 后重启应用即可刷新。
 */
export const OLLAMA_CAPABILITY_CACHE_TTL_MS = 10 * 60_000;

/** 明确表示「可以对话」的能力词（Ollama 官方 capability 值）。 */
const CHAT_CAPABLE_CAPABILITIES = new Set(['completion', 'tools', 'vision', 'thinking']);

/** 明确表示「不能对话」的能力词。 */
const NON_CHAT_CAPABILITIES = new Set(['image', 'embedding']);

/**
 * baseUrl 缺失时的 Ollama 默认地址（仅用于**探测**，不改任何请求路由）。
 *
 * 为什么需要：历史 `store.bin` 条目可能只有 `name: "Ollama"` 而 baseUrl 走的是
 * 内置模板默认值（`findBuiltinTemplateByPiId` 的 `http://127.0.0.1:11434/v1`）——
 * 如果条目里没有落 baseUrl，探测会直接跳过 ⇒ 历史条目永远补不齐能力。
 * 探测是只读的、失败 fail-open，猜错端口没有副作用。
 */
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/**
 * 这个条目是不是 Ollama 系（决定要不要做能力过滤 / 探测）。
 *
 * 判据按可靠性排序：显式 validation 策略 → 显式 providerId → 显示名规范化 →
 * baseUrl 端口 11434。任一命中即可 —— 历史条目可能只有一个字段。
 */
export function isOllamaFamilyEntry(
  entry: Pick<ModelEntry, 'name' | 'providerId' | 'validation' | 'baseUrl'>,
): boolean {
  if (!entry) return false;
  if (entry.validation?.strategy === 'ollama-tags') return true;
  if (entry.providerId === 'ollama') return true;
  if (entry.name && providerIdFromDisplayName(entry.name) === 'ollama') return true;
  const url = entry.validation?.url || entry.baseUrl || '';
  return /(^|\/\/)(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):11434(?:\/|$)/.test(url);
}

/**
 * 把 Ollama 的 `capabilities` 数组判定成「能不能用来对话」。
 *
 * 规则（**顺序有意义**）：
 *   - 含任一 `completion|tools|vision|thinking` ⇒ 可用；
 *   - 全部命中 `image|embedding`（至少一个）⇒ 不可用；
 *   - 空数组 / 缺字段 / 只有未知词 ⇒ 可用（fail-open：老 Ollama 不回这个字段）。
 *
 * 注意「只有未知词」也算可用：Ollama 未来新增的能力词（例如 `audio`）不应该
 * 导致一个今天还能聊天的模型被我们藏起来。**宁可多显示一个，也不要少显示。**
 */
export function isChatCapableOllamaCapabilities(
  capabilities: readonly string[] | null | undefined,
): boolean {
  if (!Array.isArray(capabilities) || capabilities.length === 0) return true;

  const normalized = capabilities
    .filter((cap): cap is string => typeof cap === 'string')
    .map((cap) => cap.trim().toLowerCase())
    .filter(Boolean);

  if (normalized.length === 0) return true;
  if (normalized.some((cap) => CHAT_CAPABLE_CAPABILITIES.has(cap))) return true;

  const allKnownNonChat = normalized.every((cap) => NON_CHAT_CAPABILITIES.has(cap));
  if (allKnownNonChat) return false;

  // 含未知能力词 ⇒ fail-open。
  return true;
}

/**
 * 单个模型是否可用于对话。
 *
 * 非 Ollama 条目恒 true；Ollama 条目读 `modelMeta[modelId].capabilities`，
 * 读不到（历史条目 / 探测失败）⇒ true（fail-open）。
 */
export function isChatCapableModel(entry: ModelEntry, modelId: string): boolean {
  if (!entry || !modelId) return true;
  if (!isOllamaFamilyEntry(entry)) return true;
  return isChatCapableOllamaCapabilities(entry.modelMeta?.[modelId]?.capabilities);
}

/** 该条目里**可用于对话**的模型 id（保持原顺序）。 */
export function chatCapableModelIds(entry: ModelEntry): string[] {
  return (entry.models ?? []).filter((modelId) => Boolean(modelId) && isChatCapableModel(entry, modelId));
}

/**
 * 剔除「已知非对话」模型后的条目列表。
 *
 * - 没有任何剔除时**返回原数组引用**（避免无谓的 re-render）；
 * - 非 Ollama 条目原样返回（`isChatCapableModel` 恒 true）；
 * - 剔除后 `models` 为空的条目**保留**（空数组），由消费方决定是否展示
 *   （`ModelPickerPopover` 会滤掉无模型的组 —— 那正是期望行为）。
 *
 * 这是**唯一**的过滤实现：模型选择器（`ModelPickerPopover`）与
 * `providerSync.collectSyncableProviders` 都调用它，不允许再抄一份。
 */
export function filterChatCapableEntries(entries: readonly ModelEntry[]): ModelEntry[] {
  let changed = false;
  const next = entries.map((entry) => {
    const before = entry.models ?? [];
    const after = chatCapableModelIds(entry);
    if (after.length === before.length) return entry;
    changed = true;
    return { ...entry, models: after };
  });
  return changed ? next : (entries as ModelEntry[]);
}

/**
 * Ollama 原生 API root：把目录里保存的 OpenAI 兼容 baseUrl
 * （`http://127.0.0.1:11434/v1`）还原成 `http://127.0.0.1:11434`。
 *
 * 与 `catalog.callOllamaTagsEndpoint` 里剥 `/v1` 的规则保持同一条 —— 否则会有
 * 两个「Ollama root 怎么算」的实现（本仓最忌讳的那种漂移）。
 */
export function ollamaRootFromBaseUrl(baseUrl: string | undefined | null): string {
  if (!baseUrl) return '';
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/, '')
    .replace(/\/+$/, '');
}

/** 探测参数（测试与调用方可覆盖）。 */
export interface FetchOllamaCapabilitiesOptions {
  /** 单模型超时，默认 {@link OLLAMA_SHOW_TIMEOUT_MS}。 */
  timeoutMs?: number;
  /** 并发上限，默认 {@link OLLAMA_SHOW_CONCURRENCY}。 */
  concurrency?: number;
  /** 缓存 TTL，默认 {@link OLLAMA_CAPABILITY_CACHE_TTL_MS}。 */
  cacheTtlMs?: number;
  /** 注入 fetch（测试用；默认取调用时的 `globalThis.fetch`）。 */
  fetchImpl?: typeof fetch;
  /** 注入时钟（测试用）。 */
  now?: () => number;
}

interface CapabilityCacheEntry {
  capabilities: string[] | null;
  at: number;
}

/** 成功探测结果的进程级缓存（key = `${root}::${modelId}`）。失败不缓存。 */
const capabilityCache = new Map<string, CapabilityCacheEntry>();

/** 同一 (root, model) 的并发请求合并 —— 两次 refresh 同时触发时只打一次网络。 */
const inFlightProbes = new Map<string, Promise<string[] | null>>();

/** 仅供测试：清空探测缓存。 */
export function __clearOllamaCapabilityCache(): void {
  capabilityCache.clear();
  inFlightProbes.clear();
}

async function probeOneModel(
  root: string,
  modelId: string,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
  now: () => number,
): Promise<string[] | null> {
  const key = `${root}::${modelId}`;
  const cached = capabilityCache.get(key);
  if (cached) return cached.capabilities;

  const existing = inFlightProbes.get(key);
  if (existing) return existing;

  const fn = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fn) return null;

  const promise = (async (): Promise<string[] | null> => {
    try {
      const res = await fn(`${root}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res || !res.ok) return null;
      const data = (await res.json()) as { capabilities?: unknown };
      const caps = Array.isArray(data?.capabilities)
        ? data.capabilities.filter((cap): cap is string => typeof cap === 'string')
        : null;
      // 老版本 Ollama 不回 capabilities ⇒ 当作「未知」而不是「非对话」。
      if (!caps || caps.length === 0) return null;
      capabilityCache.set(key, { capabilities: caps, at: now() });
      return caps;
    } catch {
      // 超时 / 连接失败 / JSON 解析失败 —— 一律 null（fail-open）。
      return null;
    } finally {
      inFlightProbes.delete(key);
    }
  })();

  inFlightProbes.set(key, promise);
  return promise;
}

/**
 * 批量探测 Ollama 模型的 capabilities。
 *
 * @param baseUrl  条目里的 baseUrl（带不带 `/v1` 都行）。
 * @param modelIds 模型 id 列表。
 * @returns modelId → capabilities；**探测失败的模型值为 `null`**（fail-open，
 *          调用方不得把 null 当成「非对话」）。
 *
 * 行为：
 *   - baseUrl 为空 / 模型列表为空 ⇒ 不请求，全部 null；
 *   - 5s 超时（`AbortSignal.timeout`）、并发 ≤4、单模型失败不影响其它模型；
 *   - 成功的探测结果缓存 {@link OLLAMA_CAPABILITY_CACHE_TTL_MS}。
 */
export async function fetchOllamaModelCapabilities(
  baseUrl: string | undefined | null,
  modelIds: readonly string[],
  opts: FetchOllamaCapabilitiesOptions = {},
): Promise<Record<string, string[] | null>> {
  const result: Record<string, string[] | null> = {};
  const unique = [...new Set((modelIds ?? []).filter((m): m is string => Boolean(m)))];
  for (const modelId of unique) result[modelId] = null;

  const root = ollamaRootFromBaseUrl(baseUrl);
  if (!root || unique.length === 0) return result;

  const timeoutMs = opts.timeoutMs ?? OLLAMA_SHOW_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? OLLAMA_SHOW_CONCURRENCY));
  const now = opts.now ?? Date.now;

  let cursor = 0;
  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < Math.min(concurrency, unique.length); w += 1) {
    workers.push(
      (async () => {
        while (cursor < unique.length) {
          const index = cursor;
          cursor += 1;
          const modelId = unique[index];
          if (!modelId) continue;
          result[modelId] = await probeOneModel(root, modelId, timeoutMs, opts.fetchImpl, now);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return result;
}

/** 一条条目的探测结果（只含**探测成功**的模型）。 */
export interface OllamaEntryCapabilityProbe {
  entryId: string;
  /** modelId → capabilities（非 null）。 */
  capabilities: Record<string, string[]>;
}

/**
 * 对一批模型条目做能力探测，只挑**需要探测**的 Ollama 条目。
 *
 * 跳过条件：不是 Ollama 系 / 不是 llm 类型 / 没有 baseUrl / 所有模型都已有
 * capabilities（幂等：已经补齐过的条目不再发请求）。
 *
 * @returns 仅包含至少探测成功一个模型的条目；失败条目不会出现在结果里
 *          （⇒ 调用方不会用 null 覆盖已有数据，也不会隐藏模型）。
 */
export async function probeOllamaCapabilities(
  entries: readonly ModelEntry[],
  opts: FetchOllamaCapabilitiesOptions = {},
): Promise<OllamaEntryCapabilityProbe[]> {
  const targets = entries.filter(
    (entry) => entry.type === 'llm' && isOllamaFamilyEntry(entry),
  );

  const perEntry = await Promise.all(
    targets.map(async (entry): Promise<OllamaEntryCapabilityProbe | null> => {
      const baseUrl = entry.validation?.url || entry.baseUrl || DEFAULT_OLLAMA_BASE_URL;
      const root = ollamaRootFromBaseUrl(baseUrl);
      if (!root) return null;

      const missing = (entry.models ?? []).filter(
        (modelId) => Boolean(modelId) && !entry.modelMeta?.[modelId]?.capabilities,
      );
      if (missing.length === 0) return null;

      const probed = await fetchOllamaModelCapabilities(root, missing, opts);
      const capabilities: Record<string, string[]> = {};
      for (const [modelId, caps] of Object.entries(probed)) {
        if (caps && caps.length > 0) capabilities[modelId] = caps;
      }
      if (Object.keys(capabilities).length === 0) return null;
      return { entryId: entry.id, capabilities };
    }),
  );

  return perEntry.filter((probe): probe is OllamaEntryCapabilityProbe => probe !== null);
}

function sameCapabilities(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every((cap, i) => cap === b[i]);
}

/**
 * 把探测结果合进条目（写入 `modelMeta[modelId].capabilities`）。
 *
 * - 保留 `modelMeta` 里已有的 `contextWindow` / `maxTokens`（那是用户在模型
 *   管理页显式设的，不能被探测覆盖）；
 * - 没有变化时返回 `null`（调用方据此判断是否要落盘）。
 */
export function mergeCapabilitiesIntoEntry(
  entry: ModelEntry,
  capabilities: Record<string, string[]>,
): ModelEntry | null {
  const modelMeta = { ...(entry.modelMeta ?? {}) };
  let changed = false;

  for (const [modelId, caps] of Object.entries(capabilities)) {
    if (!caps || caps.length === 0) continue;
    const previous = modelMeta[modelId] ?? {};
    if (sameCapabilities(previous.capabilities, caps)) continue;
    modelMeta[modelId] = { ...previous, capabilities: [...caps] };
    changed = true;
  }

  return changed ? { ...entry, modelMeta } : null;
}
