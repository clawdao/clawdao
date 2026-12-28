/**
 * web-search — Pi extension (v1.0.10)
 *
 * Native replacement for `services/skills/web_search.ts` + the
 * `webSearchExecute` body that previously lived in
 * `tool-registry.ts#injectToolExecutes()`. Now the execute closure
 * lives inside the sidecar — no HTTP re-hydration needed.
 *
 * Tool registration order: this extension is added alongside
 * `clawdao-mcp-bridge` in pi-runtime.ts#loadAll(). All registered
 * Pi tools flow into the agent session's `tools` list and are
 * available for the LLM's native multi-turn tool-calling loop.
 *
 * ⭐ 三后端搜索逻辑**不在这里** —— 它在 `src/web-search-backend.ts`。
 *   本文件与 `commands/web-search.ts`（前端那条 `web_search_execute`）
 *   **共用同一份实现**（coding-standards §10 单一机制 ——
 *   不许两套实现并存）。
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  clampMaxResults,
  isWeatherOnly,
  searchWeb,
} from "../web-search-backend";

function errorContent(code: string, message: string) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: code, message }) }],
    details: { error: true, code, count: 0, query: "" },
  };
}

export default function webSearchExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      "在公共网络上搜索信息并返回前 N 条结果的标题、链接和摘要。适合获取最新事实、参考链接、新闻等无法从本地知识库得到的内容。",
    promptSnippet: "web_search · 在公共网络上搜索信息并返回前 N 条结果的标题、链接和摘要",
    parameters: Type.Object({
      query: Type.String({ description: "搜索关键词或自然语言问题" }),
      maxResults: Type.Optional(
        Type.Number({ description: "返回的最大结果数，1-20，默认 5", minimum: 1, maximum: 20 }),
      ),
    }),
    async execute(_toolCallId, params, _signal) {
      const p = (params ?? {}) as { query?: unknown; maxResults?: unknown };
      if (typeof p.query !== "string" || p.query.trim().length === 0) {
        return errorContent("INVALID_QUERY", "query 必须是非空字符串");
      }
      const max = clampMaxResults(p.maxResults);
      try {
        const results = await searchWeb(p.query, max);

        const weatherOnly = isWeatherOnly(results);

        return {
          content: [{ type: "text" as const, text: JSON.stringify({ query: p.query, results }) }],
          details: {
            error: false,
            code: "OK",
            count: results.length,
            query: p.query,
            ...(weatherOnly ? { hint: "results_from_weather_backend_may_be_irrelevant" } : {}),
          },
        };
      } catch (err) {
        return errorContent("SEARCH_FAILED", err instanceof Error ? err.message : String(err));
      }
    },
  });
}
