import type { ModelEntry, ModelType, ModelCategory } from './catalog';
import type { ModelState } from '../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';
import { providerIdFromDisplayName } from './providerId';
import { OFFICIAL_GATEWAY_ENTRY_ID } from './officialGateway';

export interface ResolvedModelConfig {
  entry: ModelEntry;
  model: string;
  category: ModelCategory;
}

/**
 * P1 fix — match a renderer-supplied provider reference to a ModelEntry.
 *
 * The employee detail form stores `modelProvider` as free text, which may be
 * the entry id (`api-llm-deepseek-…`), the provider display name
 * (`DeepSeek（云端）`), or the pi-ai wire id (`deepseek`). The old logic only
 * compared `entry.id === providerRef`, so any non-id text (e.g. the display
 * name a user actually sees in the picker) silently failed to match, and the
 * resolver fell through to `activeModelIds` / the first enabled entry — the
 * "UI 配了 deepseek 实际却跑 minimax" inconsistency.
 *
 * ⚠️ v1.0.33 / fix-37 —— **已导出**：`services/llm/employeeLlm.ts`（员工模型解析）
 *   需要同一套匹配口径 ⇒ 共用这一份，**不许再写第二份**（匹配规则一漂移，
 *   「员工设置里选的那个模型」和「实际跑的那个模型」就又对不上了）。
 */
export function providerMatchesEntry(entry: ModelEntry, providerRef: string | undefined): boolean {
  if (!providerRef) return false;
  if (entry.id === providerRef) return true;
  if (entry.name === providerRef) return true;
  // ⭐ v1.0.33 / fix-52 —— **显式 providerId 优先**：自定义条目（如官方算力
  //   `亿检链官方算力` → `ddn-official`）的显示名归一化后是空串，
  //   只按 name 推导永远匹配不上已经落库的 wire id ⇒ 设置页会误报「引擎已删除」。
  if (entry.providerId && entry.providerId === providerRef) return true;
  try {
    if (providerIdFromDisplayName(entry.name) === providerIdFromDisplayName(providerRef)) {
      return true;
    }
  } catch {
    /* fall through to the strict compare below */
  }
  // Last resort: normalize parens/spacing so "minimax(cn)" == "MiniMax (CN)".
  const normRef = providerRef.toLowerCase().replace(/[()]/g, '').replace(/\s+/g, '');
  const normEntry = (entry.name ?? '').toLowerCase().replace(/[()]/g, '').replace(/\s+/g, '');
  return normRef.length > 0 && normRef === normEntry;
}

/**
 * ⭐ 全仓唯一的「模型名是否属于该条目」判据。
 *
 * v1.0.36 —— 历史上这份规则被抄成三份（resolver 的 `ceoModelValid`、
 * SessionPanel 的 `requestedValid`、employeeLlm 的 `pickModelForEntry`），
 * 任何一份漏掉都会把陈旧/已下线的模型名钉给 sidecar ⇒
 * `Pinned model not found`。统一到这里，**不许再写第二份**。
 *
 * 兼容两种合法形态：`entry.models` 里的 id，或 `entry.defaultModel`
 * （老条目可能只有 defaultModel 而没有 models 数组）。
 */
export function isModelOfEntry(entry: ModelEntry, model: string | undefined): boolean {
  return !!model && ((entry.models ?? []).includes(model) || model === entry.defaultModel);
}

/**
 * 从一条 ModelEntry 里挑模型名 —— 归属校验 + 默认回落的唯一实现。
 *
 * 显式值合法就用它；否则 fallback → defaultModel → models[0] → ''。
 * 「显式值非法时该回落到哪个上游结果」属于各调用方的优先级语义
 * （例如 SessionPanel 有 resolver 给的 fallbackModel），那种情况请
 * 直接复用 `isModelOfEntry` 保留自己的优先级链，不要绕过本函数的校验。
 */
export function modelForEntry(entry: ModelEntry, requested?: string): string {
  const valid = isModelOfEntry(entry, requested);
  return (valid ? requested : undefined) || entry.defaultModel || entry.models?.[0] || '';
}

export interface ResolveModelConfigOptions {
  /**
   * v1.0.27-pi D — restrict the fallback chain to a whitelist of
   * categories. **Omit it (or pass `undefined`) to get the per-type
   * default** — for `llm` that default is `'all'`, which **includes
   * `local`** (see `DEFAULT_CATEGORIES` below and plan 037 §5 决策 #4 /
   * commit `efcb40f1`: 本地 LLM 必须能同时服务应用 project 与 CEO/员工聊天)。
   *
   * ⚠️⚠️ Δ184：这段注释**曾经**写着「Default for 'llm' is
   * `['api','cloud','remote']`（excludes 'local'）」，并把 `undefined`
   * 说成「legacy 行为」—— **两处都与代码相反**（`llm: 'all'`），而
   * 紧邻的下一段 `DEFAULT_CATEGORIES` 注释恰好写着「排除 local 是
   * 基于 pre-v1.0.27 aigc-as-subprocess 模型的错误假设」。
   * ⭐ **它不是无害的措辞问题**：照着旧注释「显式」写
   * `allowedCategories: ['api','cloud','remote']` 的调用方，会**静默**
   * 重新引入决策 #4 明令禁止的排除，而且**没有任何测试会红**
   * （`resolver.test.ts` 反而断言「传了这个列表就会排除 local」——那是正确的
   * 行为，所以加调用方不会破坏它）。守卫见 `localLlmDefault.test.ts`。
   *
   * **只在特性本身按规格就是云端专属时才传显式列表**（例如某个明确
   * 只支持云端的功能）。传了就必须在守卫的登记表里写明为什么。
   */
  allowedCategories?: ModelCategory[];
}

/**
 * Default category whitelist per capability. v1.0.27-pi D.
 *
 * v1.0.28 update: `local` is back in the LLM chain. aigc has been
 * refactored to project runtime, and a local LLM is now expected to
 * serve BOTH (a) individual app projects that bind to it via project
 * runtime, and (b) the CEO / employee chat via `/api/llm/chat` (the
 * local server exposes an OpenAI-compatible HTTP endpoint, e.g.
 * llama.cpp / ollama / vllm, so the standard chat path Just Works).
 * Excluding it from the LLM resolver was a wrong assumption based on
 * the pre-v1.0.27 aigc-as-subprocess model. All other capability
 * types stay at 'all' (local STT/TTS are first-class since v1.0.0).
 */
const DEFAULT_CATEGORIES: Record<ModelType, ModelCategory[] | 'all'> = {
  llm: 'all',   // api + cloud + remote + local
  stt: 'all',
  tts: 'all',
  vision: 'all',
  image: 'all',
};

/**
 * Unified model configuration resolver.
 *
 * ⭐ 第 0 步（2026-10-10 新增，优先于下面 4 步）：**官方算力总开关**。
 *   当 `activeModelIds.llm` 指向官方网关条目时，它直接胜出，
 *   不再走 CEO / 员工的 per-employee 绑定。原因见函数体内注释 ——
 *   员工的 `modelProvider` 会被每一次 `fetchEmployees` 打回自有 Key，
 *   而 Step 1 又是 CEO 优先，两害叠加会让「已开启」变成一句空话。
 *
 * Returns the best matching ModelEntry for the requested type using a fallback chain:
 * 0. official-gateway entry, if the global switch points at it  ← 2026-10-10
 * 1. CEO's modelProvider -> matching entry of the requested type
 * 2. Any employee with a configured provider (e.g. spotlight member)
 * 3. modelState.activeModelIds[type]
 * 4. First enabled entry of the requested type
 * 5. null
 *
 * Model selection: ceo.modelName (only if it belongs to the resolved
 * entry) > entry.defaultModel > entry.models[0] > ''.
 *
 * The ceo.modelName guard matters: after a provider switch the CEO
 * record can carry a stale modelName from the previous entry (e.g.
 * "k3-256k" pinned onto a minimax entry). Forwarding that invalid pair
 * to the sidecar produces a pin its catalog cannot resolve.
 *
 * v1.0.27-pi D — the fallback chain is filtered by
 * `options.allowedCategories` (or the per-type default) BEFORE the
 * chain runs. ⭐ Δ184：原文在这里写「This prevents a `local` entry
 * from being selected as the LLM and then 404'ing when the chat tries
 * to call it. Pass `options.allowedCategories: undefined` for legacy
 * 'all categories' behavior」—— **两处都与代码相反**：
 * `llm` 的默认就是 `'all'`（`undefined` **就是**默认，不是「legacy」）；
 * 而「选中 local 然后 404」正是 v1.0.28 要**修掉**的那个假设
 * （本地服务器暴露 OpenAI 兼容端点，标准聊天路径直接可用）。
 *
 * Pure function — no side effects, no Redux dependency.
 */
export function resolveModelConfig(
  type: ModelType,
  context: {
    ceo: Employee | null;
    employees: Employee[];
    modelState: ModelState;
  },
  options: ResolveModelConfigOptions = {}
): ResolvedModelConfig | null {
  const { ceo, employees, modelState } = context;
  const entries = modelState.entries;

  // v1.0.27-pi D — apply category whitelist up front so all 4 chain
  // steps see the same filtered pool. ⭐ Δ184 更正：本行原先断言
  // 「LLM 的默认类别**排除** local」—— 与紧接其下的代码**相反**
  // （`llm` 的 DEFAULT_CATEGORIES 是 `'all'`，含 local；决策 #4 / efcb40f1）。
  // ⚠️ 约定：更正注释**不要逐字引用**被推翻的原句，否则
  //   `localLlmDefault.test.ts` 的注释一致性守卫会把自己的更正当成违规。
  const allowed = options.allowedCategories
    ? new Set(options.allowedCategories)
    : DEFAULT_CATEGORIES[type] === 'all'
      ? null  // null = "no filter"
      : new Set(DEFAULT_CATEGORIES[type] as ModelCategory[]);
  const matchesType = (e: ModelEntry) =>
    e.type === type && e.enabled && (allowed === null || allowed.has(e.category));

  // ⚠️⚠️ 2026-10-10：官方算力**总开关**必须排在下面 4 步之前。
  //
  // ── 真实缺陷（第一版修错地方了，这里是第二版）────────────────────────
  //   第一版把这一步挂在 `matchesType()` 上，而它含 `e.enabled` 守卫。
  //   实测本机持久化（`store.bin → clawdao.models.v1`）：
  //
  //     api-llm-ddn-official  enabled=False
  //     clawdao.activeModels.v1.llm = "api-llm-ddn-official"   ← 开关显示已开启
  //
  //   ⇒ `e.enabled === false` 让第 0 步**静默不触发**，聊天照旧走 CEO →
  //     MiniMax，而界面上「已开启」依旧为真。
  //
  //   为什么 enabled 停在 false：`setOfficialGatewayEnabled` 只 dispatch
  //   `updateModel`（`officialGatewayThunks.ts:223`），**从不 persistModels**；
  //   而 `ModelTab.tsx` 的网关分支 `return` 掉了后面那行 `dispatch(persistModels())`
  //   ⇒ 这个 `enabled` 只活在内存，重启即回落。
  //
  // ── 所以这里**不能**用 entry.enabled 当门槛 ──────────────────────────────
  //   官方网关的「开/关」真值就是 `activeModelIds.llm` 指向它 ——
  //   这正是 `OfficialGatewaySwitch.tsx` 自己用的判据（「前者才是实际生效了的真相」）。
  //   ⇒ resolver 与开关必须用**同一个谓词**（coding-standards §10）；
  //     用一个「只活在内存、且与开关显示不同步」的字段当门槛，
  //     就是把同一个开关做成了两个真相源 —— 第一版正是这么错的。
  //   其余约束（type / category 白名单）照旧走 `matchesType`，不放宽。
  const activeLlmId = modelState.activeModelIds?.llm;
  const gatewayEntry = type === 'llm' && activeLlmId === OFFICIAL_GATEWAY_ENTRY_ID
    ? entries.find((e) => e.id === activeLlmId)
    : undefined;
  if (gatewayEntry) {
    const allowedForCategory = allowed === null || allowed.has(gatewayEntry.category);
    if (gatewayEntry.type === 'llm' && allowedForCategory) {
      // 刻意**不**沿用 CEO/员工的 modelName：那是上一个 provider 的模型名，
      // 网关条目上不存在，resolver 本身也把「陈旧 modelName」当作回落理由。
      const model = gatewayEntry.defaultModel || gatewayEntry.models[0] || '';
      return { entry: gatewayEntry, model, category: gatewayEntry.category };
    }
  }

  // Step 1: CEO's configured modelProvider matches an entry of the requested type
  const ceoEntry = ceo?.modelProvider
    ? entries.find((e) => matchesType(e) && providerMatchesEntry(e, ceo.modelProvider)) || null
    : null;

  // Step 2: Any employee with a configured provider (e.g. spotlight member)
  const employeeEntry = !ceoEntry
    ? entries.find(
        (e) =>
          matchesType(e) &&
          employees.some((emp) => providerMatchesEntry(e, emp.modelProvider))
      ) || null
    : null;

  // Step 3: activeModelIds[type]
  const activeId = modelState.activeModelIds[type];
  const activeEntry = activeId && !ceoEntry && !employeeEntry
    ? entries.find((e) => e.id === activeId && matchesType(e)) || null
    : null;

  // Step 4: first enabled entry of the requested type
  const firstEntry = !ceoEntry && !employeeEntry && !activeEntry
    ? entries.find(matchesType) || null
    : null;

  const entry = ceoEntry || employeeEntry || activeEntry || firstEntry;
  if (!entry) return null;

  // ⭐ v1.0.36 —— 归属校验统一走 modelForEntry（不再本地抄一份 ceoModelValid）。
  const model = modelForEntry(entry, ceo?.modelName);

  return { entry, model, category: entry.category };
}

/**
 * Build a `ModelState`-shaped view from a bare `entries` array.
 *
 * Why this exists. `resolveModelConfig` takes the whole `ModelState`
 * (entries + activeModelIds) because the fallback chain consults
 * `activeModelIds`. Plenty of call sites, though, only have `entries`
 * in scope — a component that already selected `state.model.entries`,
 * or a test fixture. Before this helper each of them hand-rolled the
 * same `{ llm: null, stt: null, ... }` literal, which is a second copy
 * of the resolver's input shape that silently drifts whenever
 * `ModelState` gains a field.
 *
 * `activeModelIds` defaults to all-null, which is NOT a lossy choice:
 * `resolveModelConfig` step 3 (`activeModelIds[type]`) then finds
 * nothing and falls through to step 4 — "first enabled entry of the
 * requested type" — which is exactly the "no explicit selection"
 * outcome a caller with only `entries` wants.
 *
 * Pass `activeModelIds` explicitly when the caller does have one and
 * wants step 3 to participate.
 */
export function modelStateFromEntries(
  entries: ModelEntry[],
  activeModelIds?: Partial<Record<ModelType, string | null>>
): Pick<ModelState, 'entries' | 'activeModelIds'> {
  return {
    entries,
    activeModelIds: {
      llm: null,
      stt: null,
      tts: null,
      vision: null,
      image: null,
      ...(activeModelIds || {}),
    } as ModelState['activeModelIds'],
  };
}
