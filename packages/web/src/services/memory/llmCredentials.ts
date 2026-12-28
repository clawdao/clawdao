/**
 * services/memory/llmCredentials.ts — shared LLM credential resolution for
 * the memory pipelines (session extraction, daily consolidation).
 *
 * Every automated memory path (cron session-extract sweep, cron/manual daily
 * consolidate) needs a provider/model/apiKey to reach the LLM via the Pi
 * Gateway proxy. Previously each call site either resolved them inline
 * (sessionSlice) or not at all (cronBridge, useConsolidator) — the latter
 * silently no-oped against the scripts' hardcoded Anthropic default.
 *
 * Resolution rule (mirrors the manual session-end path in sessionSlice):
 * the enabled entry pinned as the active LLM model wins; otherwise the first
 * enabled `llm` entry. Returns null when no enabled LLM entry exists — the
 * scripts treat that as "skip gracefully".
 */

import type { ModelState } from '../../store/modelSlice';
import { resolveEntryApiKey } from '../llm';

export interface LlmCredentials {
  provider: string;
  model?: string;
  apiKey?: string;
  /**
   * 自定义 / 本地 provider（ollama、lmstudio、自建代理）的端点。
   *
   * pi-ai catalog 里没有的 provider（如 "ollama (local)"）必须显式给
   * baseUrl，否则 `pi-chat.ts::resolveModel` 直接抛
   * `Provider "…" is not in pi-ai's catalog and no baseUrl was provided`。
   * 手动聊天路径早已通过 `toProviderConfig(entry).baseUrl` 带上它，但自动化
   * 记忆路径（合并 / 抽取 / 梦境）过去只解析 provider/model/apiKey ⇒
   * 只要激活的是本地模型就全部失败。取法与手动路径同源；localUrl 是老数据
   * 里本地服务地址的唯一落点，作为兜底。
   */
  baseUrl?: string;
  /** API 协议覆盖（anthropic-messages / openai-completions 等），同手动路径。 */
  api?: string;
}

export function resolveLlmCredentials(
  modelState: ModelState | undefined,
): LlmCredentials | null {
  if (!modelState?.entries) return null;
  const llmEntry = modelState.activeModelIds?.llm
    ? modelState.entries.find((e) => e.id === modelState.activeModelIds!.llm && e.enabled)
    : modelState.entries.find((e) => e.type === 'llm' && e.enabled);
  if (!llmEntry) return null;
  return {
    provider: llmEntry.name,
    model: llmEntry.defaultModel || llmEntry.models[0] || undefined,
    // D-1 (Plan 037 v3 §3.2) — apiKey lives in auth.json; the entry field is
    // a deprecated legacy fallback.
    apiKey: resolveEntryApiKey(llmEntry),
    // ⭐ 同手动聊天路径（toProviderConfig）：本地 / 自定义 provider 必须带
    // baseUrl，否则 pi-ai 无法合成模型。localUrl 兜老数据。
    baseUrl: llmEntry.baseUrl || llmEntry.localUrl || undefined,
    api: llmEntry.api || undefined,
  };
}
