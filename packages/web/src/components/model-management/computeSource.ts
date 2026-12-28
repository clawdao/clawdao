/**
 * computeSource.ts — 「算力来源」的**单一真值**。
 *
 * ── 需求（2026-10-21 用户原话）─────────────────────────────────────────
 *   「应该是一单选框，两个开关不能并存 —— 使用官方算力，就不要使用自定义算力。」
 *
 * ── 之前为什么能并存 ──────────────────────────────────────────────────
 *   两个开关**互不知情**：
 *
 *   | 开关 | 真值 | 作用域 |
 *   |---|---|---|
 *   | 使用亿检链官方算力 | `activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID` | 全局（聊天 + 全体员工） |
 *   | 使用自定义算力 | `localStorage` 里的一个显隐偏好 | 仅界面显隐，零 store 副作用 |
 *
 *   ⇒ 两个可以同时「开」；更糟的是，官方算力开着时自定义条目里的
 *   「设为默认」还能把 `activeModelIds.llm` 改回自有条目 ⇒ 官方总开关的
 *   「已开启」随之翻面 ⇒ **同一个开关有两个真相**。
 *
 * ── 现在的口径 ────────────────────────────────────────────────────────
 *   **算力来源 = 官方算力 | 自定义算力**，恒有且只有一个成立。
 *   真值仍然是 `activeModelIds.llm`（与 resolver 的第 0 步、`OfficialGatewaySwitch`
 *   的「已开启」判据**同源**，coding-standards §10 单一机制）——
 *   所以「界面选了哪个」与「运行时用哪个」不可能分叉。
 *
 * @module components/model-management/computeSource
 */
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';

/**
 * 两个单选框共用的 `name`。
 *
 * ⚠️ 必须**两个控件用同一个 name** 才是浏览器层面的 radio group；
 * 而同页面上还有别的 radio（首启向导里的选项卡）—— 那些不在同一个页面，
 * 且向导用的是 checkbox，不受影响。
 */
export const COMPUTE_SOURCE_RADIO_NAME = 'clawdao.computeSource';

export type ComputeSource = 'official' | 'custom';

/** 官方算力是否**正在生效**（判据与 resolver 第 0 步同源）。 */
export function isOfficialComputeOn(activeLlmId: string | null | undefined): boolean {
  return activeLlmId === OFFICIAL_GATEWAY_ENTRY_ID;
}

/**
 * 当前生效的算力来源。
 *
 * ⚠️ 「官方算力」不在时**恒为** `custom` —— 算力来源是**单选**，
 * 不是「两个都可以不选」。用户想离开官方算力，办法是选「自定义算力」
 * （那会真正把官方算力关掉，见 `CustomModelsSection`）。
 */
export function resolveComputeSource(activeLlmId: string | null | undefined): ComputeSource {
  return isOfficialComputeOn(activeLlmId) ? 'official' : 'custom';
}

/**
 * ⭐ v1.0.40 / plan 196 P0-2 —— **模型选择器按算力来源过滤**（单一实现）。
 *
 * ── 为什么必须过滤（2026-12-18 用户实测）────────────────────────────────
 * 开关互斥已经做完了，但**选择器完全不过滤**：官方算力开着时，弹窗里照样
 * 列着 deepseek-flash / Ollama 等自定义条目；用户选中后：
 *
 *   · CEO 徽标这条路 —— `resolver.ts` 第 0 步**吞掉** CEO 的 pin
 *     （只认 `activeModelIds.llm`）⇒ 选了等于没选（**假选择**）；
 *   · 员工设置这条路 —— pin 生效（`resolveEmployeeLlm` ① / `resolveCharacterLLM`），
 *     但它会把**自定义 Key** 用起来 ⇒ 官方算力开着却**不消耗官方算力**
 *     ⇒ 「算力监控」里永远没数（与「买算力 → 扣费」闭环直接矛盾）。
 *
 * ⇒ 两个方向都是错的，所以口径统一成一条：
 *   **算力来源开关是唯一真值；选择器只列当前来源下可用的模型。**
 *
 * ── 判据同源 ────────────────────────────────────────────────────────────
 * 官方是否在用 = `isOfficialComputeOn`（= `activeModelIds.llm` 指向官方条目），
 * 与 resolver 第 0 步、`OfficialGatewaySwitch` 的「已开启」**同一个谓词**
 * ⇒ 「界面列了什么」与「运行时用哪个」不可能分叉（coding-standards §10）。
 *
 * @param entries 候选条目（只用到 `id`，故对 `ModelEntry` 与任何带 id 的形状都成立）
 * @param activeLlmId `state.model.activeModelIds.llm`
 * @returns 官方开启 ⇒ **只有**官方条目；否则 ⇒ **除官方条目外**的全部
 */
export function filterEntriesByComputeSource<T extends { id: string }>(
  entries: readonly T[],
  activeLlmId: string | null | undefined,
): T[] {
  const officialOn = isOfficialComputeOn(activeLlmId);
  return entries.filter((e) =>
    officialOn ? e.id === OFFICIAL_GATEWAY_ENTRY_ID : e.id !== OFFICIAL_GATEWAY_ENTRY_ID,
  );
}
