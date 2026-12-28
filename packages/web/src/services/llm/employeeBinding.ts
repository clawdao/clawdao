/**
 * `services/llm/employeeBinding.ts` —— 员工模型 binding 的**唯一转换层**。
 *
 * ⭐ v1.0.33 / fix-52（用户 2026-10-31 截图：「设置了却仍请求 kimi」）
 *
 * ## 它解决什么
 *
 * 同一个字段在库里同时存在三种形态（真机取证）：
 *   · 模型管理条目的 id   `api-llm-deepseek-1792288322775`（CEO 旧数据）
 *   · 服务商 wire id      `deepseek` / `minimax-cn`（Lisa/Jason 现有数据）
 *   · 过期的 `extensions.provider` 快照（kimi 的副本）
 *
 * 三条链路各读各的：设置页读快照、聊天读快照、sidecar 派工读列。
 * ⇒ 改任何一处，另外两处都不会跟着变。
 *
 * ## 契约（本模块是唯一执行者）
 *
 * ```
 * employees.model_provider  = wire provider id（entry.providerId ||
 *                              providerIdFromDisplayName(entry.name)）
 * employees.model_name      = 该 provider 下的模型 id
 * 两者都空 = 「跟随 CEO」
 * extensions.provider 只保留 temperature / maxTokens / chatParams，
 * 不再承载 binding（读侧也永不拿它当 binding 的真值）。
 * ```
 *
 * ## 为什么不在 `characterEmployee` 里直接转
 *
 * 因为 `course` 有两个方向、四个调用点（设置页读、设置页写、聊天解析、
 * 模板安装）。散着写必然漂移 —— 这里只保留**一份**双向映射。
 *
 * ⚠️ 纯函数、零副作用、无 Redux 依赖 ⇒ 可单测、可 ABAB 变异。
 *
 * @module services/llm/employeeBinding
 */

import type { Employee } from '@clawdao/shared-types';
import type { CharacterCard } from '../character';
import type { ModelEntry } from './catalog';
import { providerIdFromDisplayName } from './providerId';
import { modelForEntry, providerMatchesEntry } from './resolver';

/** 落到 `employees.*` 两列上的**执行期**绑定（wire id + model id）。 */
export interface WireBinding {
  providerId: string;
  modelName: string;
}

/** UI 域（ModelEntry id + model id）。 */
export interface UiBinding {
  /** 命中的 ModelEntry id（下拉的 value）。找不到条目时为空。 */
  entryId?: string;
  /** 模型 id。 */
  modelName?: string;
  /**
   * 列里指着一个**已删除**的条目。
   * UI 必须显示「⚠️ 引擎已删除」——**不许**悄悄回落到「跟随 CEO」。
   */
  dangling?: boolean;
  /** 原始引用（悬空时用于显示，不许丢）。 */
  rawRef?: string;
}

/** 条目的 wire id —— 全仓唯一规则（与 `providerSync` / `ceo-chat-service` 同源）。 */
export function wireProviderIdOfEntry(entry: ModelEntry): string {
  return entry.providerId || providerIdFromDisplayName(entry.name);
}

/**
 * 把一个 provider 引用（可能是 entry id / wire id / 显示名）解析成条目。
 *
 * ⚠️ 匹配规则**复用** `providerMatchesEntry` —— 不许在这里另写一份
 * （那份已经容忍 `minimax(cn)` / `MiniMax (CN)` / `minimax-cn` 三种写法）。
 */
export function findEntryByProviderRef(
  entries: ModelEntry[] | undefined,
  ref: string | null | undefined,
): ModelEntry | undefined {
  if (!ref || !entries?.length) return undefined;
  return (
    entries.find((e) => e.id === ref) ??
    entries.find((e) => providerMatchesEntry(e, ref))
  );
}

/**
 * 把一个引用归一成 wire id。
 *
 * 找不到条目时**原样返回** —— 让下游的「pin 失败要响」去报错，
 * 而不是在这里猜一个（猜错 = 又一次「静默用了别的模型」）。
 */
export function normalizeProviderRef(
  ref: string | null | undefined,
  entries: ModelEntry[] | undefined,
): string | undefined {
  if (!ref) return undefined;
  const entry = findEntryByProviderRef(entries, ref);
  return entry ? wireProviderIdOfEntry(entry) : ref;
}

/**
 * UI 的 `provider` → 落库的两列。
 *
 * 规则（与 UI 语义逐条对应）：
 *   · 引擎留空（或模型留空且该引擎没有默认模型）⇒ `null`（= 跟随 CEO）
 *   · 引擎有值 ⇒ **一定**落一个具体模型（用户没选就取该引擎默认）
 *     ⇒ 库里不再出现「有引擎没模型」的半吊子形态。
 *
 * @param provider `CharacterCard['provider']`
 * @param entries  模型目录（`state.model.entries`）
 */
export function bindingToWire(
  provider: CharacterCard['provider'] | null | undefined,
  entries: ModelEntry[] | undefined,
): WireBinding | null {
  const rawRef = provider?.engineId;
  if (!rawRef) return null;
  const entry = findEntryByProviderRef(entries, rawRef);
  if (!entry) {
    // 悬空引用：**不落库**（否则库里的值永远是坏的），交给 UI 阻止/提示保存。
    return null;
  }
  const providerId = wireProviderIdOfEntry(entry);
  // ⭐ v1.0.36 —— 写侧也走统一归属校验：UI 传来的失效模型名不许落库。
  const modelName = modelForEntry(entry, provider?.model);
  if (!providerId || !modelName) return null;
  return { providerId, modelName };
}

/**
 * 落库的两列 → UI 的 `provider`（下拉回显）。
 *
 * ⚠️ 这是「设置页显示什么」的唯一来源。旧代码从 `extensions.provider`
 * 读快照 ⇒ 显示的和库里不一样（甚至把 wire id 显示成「跟随 CEO」）。
 */
export function bindingToUi(
  employee: Pick<Employee, 'modelProvider' | 'modelName'>,
  entries: ModelEntry[] | undefined,
): UiBinding {
  const rawRef = employee.modelProvider ?? undefined;
  if (!rawRef && !employee.modelName) return {};
  const entry = findEntryByProviderRef(entries, rawRef);
  if (!entry) {
    return {
      entryId: undefined,
      modelName: employee.modelName ?? undefined,
      dangling: !!rawRef,
      rawRef,
    };
  }
  return {
    entryId: entry.id,
    modelName: employee.modelName || entry.defaultModel || entry.models?.[0] || undefined,
  };
}

/* ------------------------------------------------------------------ *
 * ⭐ 新建 / 安装员工的**默认模型绑定**：跟随 CEO（单一真值）
 * ------------------------------------------------------------------ */

/**
 * 「跟随 CEO」在 employees 两列上的**唯一落库形态**：两列都空、不存快照。
 *
 * ⭐ 所有「新建 / 模板 / 复制 / 安装」入口都从这里取默认值 ——
 *   **不要**各自写 `modelProvider: undefined` / `''`／`modelName: ''`
 *   （那等于把默认值复制成 N 份，改一处必漂移 —— coding-standards §10）。
 *
 * 语义（见 `employeeLlm.ts`）：两列空 ⇒ 每次调用去读 CEO 当前模型。
 */
export const FOLLOW_CEO_MODEL_BINDING = Object.freeze({
  modelProvider: '',
  modelName: '',
}) as Readonly<{ modelProvider: string; modelName: string }>;

/**
 * 创建输入的模型归属归一 —— **默认跟随 CEO**。
 *
 * · 没指定引擎（缺省 / 空串 / 全空白）⇒ 两列都写空串（跟随 CEO，不存快照）
 * · 指定了引擎 ⇒ 原样保留（那是用户 / 模板的**显式**选择）
 * · 「有模型名、没引擎」⇒ 清掉模型名 —— 半吊子 pin 既跟不了 CEO、
 *   也解析不到模型（`resolveEmployeeLlm` 只认「有引擎」才算 pin）
 *
 * 纯函数，返回新对象，不改入参。
 */
export function withFollowCeoModelDefault<
  T extends { modelProvider?: string | null; modelName?: string | null },
>(input: T): T & { modelProvider: string; modelName: string } {
  const provider = typeof input.modelProvider === 'string' ? input.modelProvider.trim() : '';
  if (!provider) return { ...input, ...FOLLOW_CEO_MODEL_BINDING };
  return { ...input, modelProvider: provider, modelName: input.modelName ?? '' };
}

/**
 * 「跟随 CEO」在 UI 上的显示值（引擎 + 模型），用于设置页的说明文案。
 *
 * 注意：这里**只做展示**，执行期由 sidecar 解析（见 fix-52 §3.1.3）——
 * 两条路径共用同一份「CEO 记录 → 模型」口径即可，不缓存快照。
 */
export function ceoFollowLabel(
  ceo: Pick<Employee, 'modelProvider' | 'modelName'> | null | undefined,
  entries: ModelEntry[] | undefined,
): { engine: string; model: string } | null {
  if (!ceo?.modelProvider) return null;
  const entry = findEntryByProviderRef(entries, ceo.modelProvider);
  if (!entry) return null;
  return {
    engine: entry.name,
    model: ceo.modelName || entry.defaultModel || entry.models?.[0] || '—',
  };
}
