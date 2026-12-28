/**
 * employeeLlm.ts —— 员工「LLM 引擎 / 模型」的**唯一解析口径**。
 *
 * ⭐ v1.0.33 / fix-37 —— 为「CEO 派工报『员工未配置 LLM 模型』」而建。
 *
 * ── 事故链（真机截图，2026-10-28）──────────────────────────────────────
 *   ① 员工设置（`CharacterSettingsModal`）里两个下拉：
 *        「LLM 引擎」空 = **跟随 CEO**，「模型」空 = **跟随引擎默认**；
 *   ② 保存时（`characterEmployee.ts` 的 `characterCardToUpdateInput`）：
 *        `modelProvider: card.provider?.engineId || undefined`
 *        `modelName:     card.provider?.model     || undefined`
 *      ⇒ **留空 = 两个字段都不写**（这正是「跟随」的落库形态）；
 *   ③ 派工执行闸门（`taskQueue.slice.ts`）旧判据：
 *        `const hasDirectLlm = readyEmployee?.modelProvider && readyEmployee?.modelName;`
 *      ⇒ **要求两个字段同时非空** ⇒ 「跟随 CEO」的员工被判成「没配模型」
 *      ⇒ 任务直接失败，CEO 只能看到「未配置 LLM 模型，请在员工设置的『模型』里指定」。
 *
 *   ⭐ **矛盾的本质**：UI 说「留空 = 跟随（等价于已配置）」，
 *     执行闸门却说「留空 = 没配置」⇒ **两套真相源**。
 *
 * ── 本模块的定位 ───────────────────────────────────────────────────────
 *   把「跟随 CEO / 跟随引擎默认」这两条 UI 语义**落成代码**，
 *   并成为员工模型解析的**唯一口径**（聊天路 `resolveCharacterLLM`、
 *   派工路 `taskQueue.slice.ts` 都应走这里）。
 *
 * ── 解析顺序（与 UI 语义逐条对应）─────────────────────────────────────
 *   ① 员工显式选了**引擎**（`modelProvider` 非空）
 *      └─ 模型选了 ⇒ 用它；模型留空 ⇒ 用**该引擎的默认模型**
 *         （UI 的「跟随引擎默认」）—— 旧闸门在这里也会误判。
 *   ② 员工**没选**引擎（= 跟随 CEO）
 *      └─ 走共享解析链 `resolveModelConfig('llm', …)`：
 *         CEO 的引擎 → 任一有引擎的员工 → 全局 activeModelIds → 第一个可用条目。
 *         ⭐ 这条链**与 CEO 自己用的是同一条** ⇒ 「跟随 CEO」天然等于
 *           「CEO 正在用的那个模型」，不需要另写一份 CEO 专用逻辑。
 *   ③ 一条都解析不出来 ⇒ 见 `EmployeeLlmResolution.reason`（区分
 *      「目录里确实一个模型都没有」与「目录还没加载完」—— 后者**不能**判失败）。
 *
 * ⚠️ **引擎指向已删除的条目**（用户在模型管理里删了它，员工还指着它）
 *   ⇒ **不直接失败**，落到 ② 的兜底链（与聊天路 `resolveCharacterLLM`
 *   的「显式绑定悬空 ⇒ 回落共享链」同语义）。
 *
 * 纯函数，无 Redux 依赖 ⇒ 可单测、可做 ABAB 变异。
 */

import type { Employee } from '@clawdao/shared-types';
import type { ModelState } from '../../store/modelSlice';
import type { ModelEntry } from './catalog';
import { providerIdFromDisplayName } from './providerId';
import {
  modelForEntry,
  modelStateFromEntries,
  providerMatchesEntry,
  resolveModelConfig,
} from './resolver';

/** 这条绑定是**从哪儿来的**（日志 / 提示 / 守卫用）。 */
export type EmployeeLlmSource =
  /** 员工自己选了引擎（+ 可选模型）。 */
  | 'employee'
  /** 跟随 CEO（引擎与模型都跟 CEO）。 */
  | 'ceo'
  /** 全局兜底（activeModelIds / 第一个可用条目）。 */
  | 'global';

export interface EmployeeLlmBinding {
  /**
   * sidecar 的 `modelProvider` —— **wire id**，不是 `ModelEntry.id`。
   *
   * ⚠️ 口径与 `providerSync.ts` 推 models.json 时**完全一致**
   *   （`entry.providerId || providerIdFromDisplayName(entry.name)`），
   *   也与聊天路 `SessionPanel` 发出的 pin 一致 ⇒ 目录命中 / 合成兜底都能走通。
   */
  providerId: string;
  /** 具体模型名。 */
  modelName: string;
  /** 条目的协议（可选，用于 sidecar 兜底合成）。 */
  api?: string;
  /** 条目的端点（可选，用于 sidecar 兜底合成）。 */
  baseUrl?: string;
  /** 来源。 */
  source: EmployeeLlmSource;
  /** 命中的 ModelEntry（调用方要 baseUrl / 模型清单时用）。 */
  entry: ModelEntry;
}

export interface EmployeeLlmResolution {
  /**
   * 能不能执行。
   *
   * `false` **只**在一种情况下出现：**确证**系统里一个可用 LLM 都没有
   * （目录已加载完毕，但没有任何 enabled 的 llm 条目）。
   * ⇒ 「员工没显式配置」**不是**失败理由 —— 那是 UI 里的「跟随」。
   */
  ok: boolean;
  /**
   * 要钉给 sidecar 的模型。
   *
   * `undefined` = **不钉** ⇒ 交给 sidecar 自己选（目录还没加载完时，
   * 渲染层没有真值可比；此时判失败比不判更糟）。
   */
  binding?: EmployeeLlmBinding;
  /** `ok === false` 时的原因（供调用方给可执行的提示）。 */
  reason?: 'catalog-empty';
}

export interface ResolveEmployeeLlmOptions {
  /** 被派工 / 被聊天的员工（可能是 CEO 自己）。 */
  employee?: Employee | null;
  /** 全员花名册（共享解析链的第 ② 步要用）。 */
  employees: Employee[];
  /** CEO 本人（共享解析链的第 ① 步要用）。 */
  ceo?: Employee | null;
  /** 模型目录 + 全局选中项（可能还没加载完 ⇒ 允许为 undefined）。 */
  modelState?: ModelState;
}

/** 条目的 wire id（与 providerSync / 聊天路同一条规则）。 */
export function wireProviderIdOf(entry: ModelEntry): string {
  return entry.providerId || providerIdFromDisplayName(entry.name);
}

/**
 * 从一条 ModelEntry 里挑模型名。
 *
 * ⭐ v1.0.36 —— 归属校验的唯一实现已上移到 `resolver.ts:modelForEntry`，
 *   这里只保留转发（历史导出名不变，调用方与测试无需改）。
 *   不校验会让员工记录里残留的陈旧/已下线模型名（真机：`deepseek-chat`）
 *   被原样钉给 sidecar ⇒ 目录 miss 且无端点兜底时 `resolvePinnedModel`
 *   直接硬失败（定时任务报「Pinned model not found」）。
 */
export function pickModelForEntry(entry: ModelEntry, explicitModel?: string): string {
  return modelForEntry(entry, explicitModel);
}

/** 把一条 entry 变成一份可下发给 sidecar 的绑定。 */
function bindingOf(
  entry: ModelEntry,
  modelName: string,
  source: EmployeeLlmSource,
): EmployeeLlmBinding {
  return {
    providerId: wireProviderIdOf(entry),
    modelName,
    api: entry.api,
    baseUrl: entry.baseUrl,
    source,
    entry,
  };
}

/**
 * 解析某个员工**实际会用**的 LLM。
 *
 * @returns `ok=false` 的**唯一**合法原因是「系统里一个可用 LLM 都没有」
 *          （目录已加载完，但没有任何 enabled 的 llm 条目）。
 *          「员工没显式配置」**不是**失败理由 —— 那是 UI 里的「跟随」。
 */
export function resolveEmployeeLlm(
  opts: ResolveEmployeeLlmOptions,
): EmployeeLlmResolution {
  const { employee, employees, ceo, modelState } = opts;
  const entries = modelState?.entries ?? [];

  // ── ① 员工显式选了引擎 ────────────────────────────────────────────────
  if (employee?.modelProvider) {
    const bound =
      entries.find((e) => providerMatchesEntry(e, employee.modelProvider)) ?? null;
    if (bound) {
      // 模型留空 = UI 的「跟随引擎默认」⇒ 用该引擎的默认模型。
      const modelName = pickModelForEntry(bound, employee.modelName);
      if (modelName) {
        return { ok: true, binding: bindingOf(bound, modelName, 'employee') };
      }
    }
    // 引擎悬空（条目被删）/ 该条目一个模型都没有 ⇒ 落到 ② 的兜底链，
    // **不**在这里直接判失败（否则「模型管理里删了个条目」会让所有
    //  指向它的员工瞬间瘫痪）。
  }

  // ── ② 跟随 CEO → 共享解析链（与 CEO 自己用的是同一条）────────────────
  const resolved = resolveModelConfig('llm', {
    ceo: ceo ?? null,
    employees,
    modelState: modelStateFromEntries(entries, modelState?.activeModelIds) as ModelState,
  });
  if (resolved) {
    const modelName = resolved.model || pickModelForEntry(resolved.entry);
    if (modelName) {
      // 来源判定：命中 CEO 的引擎 ⇒ 'ceo'，否则 'global'。
      const fromCeo =
        !!ceo?.modelProvider && providerMatchesEntry(resolved.entry, ceo.modelProvider);
      return {
        ok: true,
        binding: bindingOf(resolved.entry, modelName, fromCeo ? 'ceo' : 'global'),
      };
    }
  }

  // ── ③ 一条都解析不出来 ───────────────────────────────────────────────
  //   目录**还没加载完** ⇒ 渲染层没有真值可比 ⇒ 不判失败（交给 sidecar 决定），
  //   否则冷启动的第一批定时任务会被「模型没加载」误杀。
  if (!modelState?.loaded) {
    return { ok: true, binding: undefined };
  }
  return { ok: false, reason: 'catalog-empty' };
}
