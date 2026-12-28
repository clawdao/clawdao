/**
 * `web_search_execute` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## ⭐ 这条命令此前**从未工作过**（两种形态都坏）
 *
 * 前端 `services/skills/web_search.ts` 调 `invoke('web_search_execute', …)`，
 * 但 **Rust 侧没有这条命令** ⇒ 桌面端也是「命令不存在」。
 *
 * ## 契约（前端 `WebSearchResult`）
 *
 * ```ts
 * interface WebSearchResult { title: string; url: string; snippet: string }
 * ```
 *
 * 命令参数：`query`（必填）、`maxResults`（可选，1-20，默认 5）。
 *
 * ## ⭐ 单一机制
 *
 * 搜索逻辑（DDG → 百度 → wttr.in 三级降级）在
 * `src/web-search-backend.ts` ⇒ 与 pi 扩展
 * `src/server/extensions/web-search.ts` **共用同一份**
 * （coding-standards §10）。
 */

import { clampMaxResults, searchWeb, type WebSearchResult } from '../web-search-backend';

/** 前端 `WebSearchResult`（与 `packages/web/src/services/skills/web_search.ts` 同形）。 */
export type { WebSearchResult };

/** `web_search_execute` —— 执行一次网页搜索。 */
export async function webSearchExecute(
  args: Record<string, unknown>,
): Promise<WebSearchResult[]> {
  const query = String(args.query ?? '').trim();
  if (query.length === 0) {
    throw new Error('query 必须是非空字符串');
  }
  const max = clampMaxResults(args.maxResults);
  return searchWeb(query, max);
}
