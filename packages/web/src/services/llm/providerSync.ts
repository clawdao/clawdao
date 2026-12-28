/**
 * providerSync.ts — Plan 037-B §3.1 (renderer side)
 *
 * Pushes the renderer's ModelEntry list to the agent-server sidecar via
 * `POST /api/providers/sync`. The sidecar merges the payload into
 * `~/.clawdao/models.json` (SDK `ProviderConfigSchema`) and hot-reloads
 * its model runtime, so custom model ids added in ModelTab become
 * resolvable by `resolvePinnedModel()` without any per-request config
 * passthrough.
 *
 * Push policy (deliberately simple):
 *   - Always push the FULL syncable set — incremental pushes are too
 *     fragile; the sidecar diffs against its own sync-state file.
 *   - Failures never block the UI: warn + continue. The models.json
 *     bridge is a steady-state mechanism; the per-request
 *     `modelApi`/`modelBaseUrl` fallback (Plan 037-B §3.2) covers the
 *     race window while a push is in flight.
 *
 * Wired from two call sites:
 *   1. `modelSlice.persistModels` thunk — every entry save/edit/delete
 *      in the UI funnels through it.
 *   2. `App.tsx` gateway-startup effect — one full sync once the
 *      sidecar reports `running`, covering renderer restarts and
 *      earlier failed pushes.
 */

import type { ModelCategory, ModelEntry } from './catalog';
import { modelInputFromCapabilities } from './catalog';
import type { ModelInputModality } from './catalog';
import { isChatCapableModel } from './ollamaCapabilities';
import { providerIdFromDisplayName } from './providerId';

/**
 * ⭐ v1.0.39 / plan 171 D1① —— 「上下文窗口**不知道**」的显式标记。
 *
 * ## 为什么需要它
 *
 * 过去缺 `contextWindow` 时这里一律发**裸 `{ id }`** ⇒ 下游（sidecar →
 * SDK `modelFromJson`）会落到兜底 `contextWindow ?? 128000`
 * ⇒ 「不知道」被静默伪装成「这个模型有 128k」。
 *
 * ⇒ 本地模型（真实窗口常常只有 32k~64k）被当成 128k ⇒ 请求发出去才 400
 * ⇒ 170 §3 的「永久卡死」。
 *
 * ⇒ 现在**显式说「不知道」**：下游据此走「保守兜底」而不是「默认 128k」。
 */
export type ContextWindowSource = 'unknown';

/** Model shape accepted by `POST /api/providers/sync` (SDK ProviderConfigSchema). */
export interface SyncedModel {
  id: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  contextWindow?: number;
  maxTokens?: number;
  /**
   * ⭐ v1.0.39 / plan 171 D1① —— 窗口来源标记。
   *
   * 当前只有一种取值 `'unknown'` = **用户没有声明窗口**。
   * 有声明时**不带**这个字段（载荷逐字不变，见 `providerSync.test.ts`）。
   */
  contextWindowSource?: ContextWindowSource;
  /**
   * ⭐ 模型**输入模态**（pi-ai `Model.input`）—— 「模型能力标签」在同步边界上的落点。
   *
   * 真机 2026-12：用户给 `MiniMax-M4` 勾了「图片理解」
   * （`capabilities: ['image-understanding']`），但这条标签以前**只活在渲染层**
   * ⇒ `models.json` 里没有 `input` ⇒ SDK 用 `definition.input ?? ["text"]`
   * 伪造成「不支持图片」⇒ 用户附的图被**静默丢弃** ⇒ LLM 回「我看不到图」。
   *
   * ⇒ 现在把能力标签翻译成模态一并推下去（翻译口径见
   * `catalog.modelInputFromCapabilities`，本文件不另写一份）。
   *
   * ⚠️ **只在「知道」时带**：不知道就不带 ⇒ 下游（sidecar
   * `resolveSyncedModelInput`）自己继承内置目录真值 / fail-open，
   * 而不是把「没勾」当成「不支持」。
   * ⚠️ 只容许 `text` / `image` —— 写进未知值会让**整份** models.json 校验失败。
   */
  input?: ModelInputModality[];
}

/** Provider shape accepted by `POST /api/providers/sync`. */
export interface SyncedProvider {
  /** Canonical pi-ai provider id (providerIdFromDisplayName-normalized). */
  id: string;
  name?: string;
  baseUrl?: string;
  /** Protocol override from `ModelEntry.api`. */
  api?: string;
  /**
   * ⭐ v1.0.39 / plan 171 D1① —— **provider 是本地还是远程**（传输路径）。
   *
   * ## 为什么必须传
   *
   * D1 的「保守兜底」**只允许作用于本地模型** —— 远程模型今天走同一条
   * `?? 128000` 兜底路径，把它一并保守化属于功能回退。
   *
   * ⇒ sidecar 必须知道 provider 的类别才能分支 ⇒ 而类别只存在于渲染层的
   * `ModelEntry.category` ⇒ 必须显式传过去（原 plan 只写了函数签名，
   * 没写这条传输路径 —— 真缺）。
   *
   * ⚠️ 缺省（老渲染层 / 手写 models.json）⇒ 按**远程**处理 ⇒ 与今天逐字一致。
   */
  category?: ModelCategory;
  models: SyncedModel[];
  /**
   * ⭐ v1.0.33 / fix-52 —— 映射到该 provider 的**模型条目 id**。
   *
   * 历史落库的 `employees.model_provider` 可能是条目 id（`api-llm-…`）
   * ⇒ sidecar 用它建别名表，把条目 id 归一成 wire id
   * （`server/model-ref.ts`），**不需要数据迁移**。
   */
  entryIds?: string[];
  /** 该 provider 下所有条目的显示名（容忍括号/空格差异）。 */
  names?: string[];
}

/** Categories whose entries are meaningful to the sidecar's model catalog. */
const SYNCABLE_CATEGORIES = new Set(['api', 'remote', 'local']);

/**
 * Collect the entries that need to be projected into models.json.
 *
 * An entry qualifies when its category is `api` / `remote` / `local` and
 * it is enabled. Entries that share a normalized provider id (e.g. a
 * builtin plus a user clone of the same display name) are merged into a
 * single provider — model ids are unioned and deduped; provider-level
 * fields take the first non-empty value.
 *
 * Only fields actually present on the entry are emitted — the sidecar
 * schema has optional model-level `api` / `baseUrl` / `contextWindow` /
 * `maxTokens`.
 *
 * v1.0.33 / plan 072 A2 — `contextWindow` / `maxTokens` 来自
 * `entry.modelMeta[modelId]`（用户在模型管理页显式指定）。
 * 之前这里一律发裸 `{ id }`，而 SDK 的 `applyModelsJson` 是**整条替换**
 * 内置模型 + `modelFromJson` 恒用 128000/16384 兜底 ⇒ 内置模型的真实
 * 窗口被抹掉。sidecar 侧 plan 072 A1 另有「按同 id 从纯内置目录继承」的
 * 兜底；本处是**显式值**，优先级更高。
 */
export function collectSyncableProviders(entries: ModelEntry[]): SyncedProvider[] {
  const byProviderId = new Map<string, SyncedProvider & { _modelIds: Set<string>; _entryIds: Set<string>; _names: Set<string> }>();

  for (const entry of entries) {
    if (!entry.enabled) continue;
    if (!SYNCABLE_CATEGORIES.has(entry.category)) continue;

    // ⚠️ plan 065 Δ281：**显式 `providerId` 优先**，否则按显示名推导。
    //
    //   官方算力条目的显示名是 `亿检链官方算力`，而
    //   `providerIdFromDisplayName` 的规范化链最后一步是
    //   `.replace(/[^a-z0-9-]/g, '')` ⇒ 非 ASCII 的「官方算力」被整个剥掉，
    //   实测产出 **`''`**（非 ASCII 被整个剥掉）；而所有消费方（`resolvePinnedModel` /
    //   `resolveChatCall` / `isOfficialGatewayEntry`）用的是
    //   `OFFICIAL_GATEWAY_PROVIDER_ID = 'ddn-official'`。
    //   ⇒ 注册名与消费名对不上 ⇒ sidecar 的 models.json 里根本没有那个
    //     provider，员工路每次 `getModel()` 都落空、只能靠合成兜底，
    //     `contextWindow` / `maxTokens` / `api` 全部取不到真值。
    //
    //   这**不是新规则**：`catalog.ts:272` 早就写明「auth.json 的查找
    //   **优先**用显式 `providerId`」—— 本条只是把同一条优先级补到
    //   同步路径上（§10 单一机制）。
    //
    //   ⚠️ 用 `||` 而不是 `??`：`providerId: ''` 是「没填」而不是
    //   「显式地要一个空 id」，必须回落到显示名（守卫第 ④ 条钉住）。
    const providerId = entry.providerId || providerIdFromDisplayName(entry.name);
    if (!providerId) continue;

    let provider = byProviderId.get(providerId);
    if (!provider) {
      provider = { id: providerId, models: [], _modelIds: new Set(), _entryIds: new Set(), _names: new Set() };
      byProviderId.set(providerId, provider);
    }

    // ⭐ fix-52：别名（条目 id + 显示名）一起推给 sidecar
    provider._entryIds.add(entry.id);
    if (entry.name) provider._names.add(entry.name);

    // First non-empty wins for provider-level fields.
    if (!provider.name && entry.name) provider.name = entry.name;
    if (!provider.baseUrl && entry.baseUrl) provider.baseUrl = entry.baseUrl;
    if (!provider.api && entry.api) provider.api = entry.api;
    // ⭐ v1.0.39 / plan 171 D1① —— 类别也走同一条「先到先得」规则。
    // （同一个 provider id 下混了本地与远程条目时，以**第一条**为准 ⇒
    //  可预期、不随 Map 遍历顺序漂移。）
    if (!provider.category && entry.category) provider.category = entry.category;

    for (const modelId of entry.models ?? []) {
      if (!modelId || provider._modelIds.has(modelId)) continue;
      // ⭐ v1.0.34 —— Ollama 的**非对话模型**（图像生成 / 嵌入）不写进
      // models.json：sidecar 的模型目录是给 `getModel()` 用的，写进去只会让
      // 「能解析到」的集合里混进一个聊天必 400 的模型。判据只看
      // `modelMeta[modelId].capabilities`（探测结果），未知能力 fail-open
      // （`isChatCapableModel` 对非 Ollama 条目恒 true，不会误伤别的 provider）。
      if (!isChatCapableModel(entry, modelId)) continue;
      provider._modelIds.add(modelId);
      // v1.0.33 / plan 072 A2 —— 带出用户在模型管理页**显式指定**的
      // per-model 窗口 / 输出上限。
      //
      // ⚠️ 之前这里一律发裸 `{ id }` ⇒ sidecar 写进 models.json 的定义
      // 会**整条替换**内置模型，而 SDK 的 `modelFromJson` 恒用
      // 128000/16384 兜底 ⇒ 内置模型的真实窗口被抹掉。
      // sidecar 侧 plan 072 A1 已补「按同 id 从纯内置目录继承」的兜底；
      // 本处是**用户显式值**，优先级更高。
      const meta = entry.modelMeta?.[modelId];
      const synced: SyncedModel = { id: modelId };
      if (meta && typeof meta.contextWindow === 'number' && meta.contextWindow > 0) {
        synced.contextWindow = meta.contextWindow;
      } else {
        // ⭐ v1.0.39 / plan 171 D1① —— **没有声明窗口 ≠ 窗口是 128k**。
        //   显式标「不知道」⇒ 下游据此走保守兜底（本地）或保持原样（远程）。
        //   ⚠️ 只有「缺窗口」才带这个标记；有窗口时载荷逐字不变。
        synced.contextWindowSource = 'unknown';
      }
      if (meta && typeof meta.maxTokens === 'number' && meta.maxTokens > 0) {
        synced.maxTokens = meta.maxTokens;
      }
      // ⭐ 「模型能力标签」→「模型输入模态」的**唯一**翻译点（见
      // `catalog.modelInputFromCapabilities`）：条目级标签 / `type:'vision'` /
      // Ollama 探测到的 `vision` 任一成立 ⇒ 带 `['text','image']`；
      // 不知道 ⇒ **不带**（不凭空断言「仅文本」）。
      const declaredInput = modelInputFromCapabilities({
        capabilities: entry.capabilities,
        type: entry.type,
        probedCapabilities: meta?.capabilities,
      });
      if (declaredInput) synced.input = declaredInput;
      provider.models.push(synced);
    }
  }

  return [...byProviderId.values()].map(({ _modelIds, _entryIds, _names, ...provider }) => {
    void _modelIds; // merge bookkeeping only — not part of the wire shape
    return {
      ...provider,
      entryIds: [..._entryIds],
      names: [..._names],
    };
  });
}

/**
 * Push the syncable provider set to the sidecar. No-op (silent) when the
 * sidecar is not running; warns on HTTP/network failure. Never throws —
 * callers fire-and-forget.
 *
 * ⚠️ v1.0.33 / fix-13：**条目还没加载完时不推**。
 *
 * 本机日志实测（2026-10-21）：冷启动后 sidecar 就绪那一刻，`loadModelsThunk`
 * 往往还没跑完 ⇒ `entries` 是空的 ⇒ 这里推了一个**空集** ⇒
 * sidecar 的 `syncModelsJson` 把 models.json 里已同步的 provider **全删了**
 * ⇒ 用户自己配的端点/协议从目录里消失 ⇒ 解析落进「目录 miss → 合成兜底」
 * ⇒ 404 page not found。
 *
 * 而 sidecar 侧现在也把「空 push」当成「我不知道」（不删除），
 * 两边同一口径 —— **空集不是「全删」，是「还没准备好」**。
 *
 * 判据用 `loaded` 标志（loadModelsThunk 落地的时刻）而不是 `entries.length`：
 * 用户**真的**一条模型都没有时，`loaded` 也是 true ⇒ 那种情况仍然会推空集
 * （那是「确实清空了」的意思，与「还没加载完」不是一回事）。
 */
export async function syncProvidersToSidecar(
  entries: ModelEntry[],
  opts?: { loaded?: boolean },
): Promise<void> {
  try {
    // Skip if sidecar is not running (same guard as
    // modelRegistry.notifySidecarAuthReload — avoids 404 console spam).
    const { getGatewayStatus, fetchWithAuth } = await import('../http/gatewayService');
    const status = await getGatewayStatus();
    if (status?.status !== 'running') return;

    // 还没加载完 ⇒ 推空集 = 把 sidecar 的目录抹掉 ⇒ 不推。
    if (opts?.loaded === false) return;

    const providers = collectSyncableProviders(entries);
    const res = await fetchWithAuth('/api/providers/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providers }),
    });
    if (!res.ok) {
      console.warn('[providerSync] POST /api/providers/sync failed:', res.status);
    }
  } catch (err) {
    // Sidecar unreachable or mid-restart — steady state recovers on the
    // next persistModels / app start. The per-request fallback covers
    // the gap in the meantime.
    console.warn('[providerSync] sync skipped:', err instanceof Error ? err.message : err);
  }
}

/**
 * v1.0.33 / fix-13 —— **等模型条目加载完再推**，然后推一次。
 *
 * 存在的理由（用户实测：「必须打开模型管理页，配置才生效」）：
 * 目录同步原先有两个触发点 —— 保存条目（persistModels）与
 * 「模型管理」页挂载（ModelTab 的 init 效果）。**冷启动那一轮同步**
 * 因为读到的 entries 还是空的，等于把 sidecar 的目录清空了；
 * 而真正把配置推回去的动作，恰好只挂在「打开模型管理页」上。
 *
 * 这里把「等条目加载完」做成机制的一部分：`loaded` 一变 true 就推一次。
 * 于是**配置不再依赖用户去开那个页面**。
 *
 * @param getModelState 取当前 model slice（避免本模块 import store 造成环）。
 * @param timeoutMs     等多久算超时（超时后按当前状态推一次，不无限等）。
 */
export async function syncProvidersWhenReady(
  getModelState: () => { entries: ModelEntry[]; loaded: boolean },
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: { entries: ModelEntry[]; loaded: boolean } | null = null;
  while (Date.now() < deadline) {
    const state = getModelState();
    last = state;
    if (state.loaded) {
      await syncProvidersToSidecar(state.entries, { loaded: state.loaded });
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  // 超时：按最后一次看到的状态推一次（loaded 仍为 false 时 push 会跳过）。
  if (last) await syncProvidersToSidecar(last.entries, { loaded: last.loaded });
}
