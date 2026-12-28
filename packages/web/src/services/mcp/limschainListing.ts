/**
 * `services/mcp/limschainListing.ts` —— v1.0.39 / plan 172 W3：
 * **亿检链 MCP 的工具数**（清单描述里承诺的那个数字）。
 *
 * ── 为什么要有这个常量 ──────────────────────────────────────────────────
 *
 * `data/mcpRegistry.json` 里 limschain 条目的三语描述都写着「N 个 MCP 工具」，
 * 而这个 N 的**真值**在上游：`@clawdao/limschain-mcp` 的 `TOOL_NAMES.length`
 * （跨仓，plan 169 §7.2 记录：README 写 15、源码 16、listing 16 ⇒ 统一为 21）。
 *
 * ⚠️ **本仓没有上游源码** ⇒ 这条常量是**镜像**（不是第二份真值）：
 *   · 上游改了工具数 ⇒ 这里要改，**并且** `mcpRegistry.json` 的三语描述要一起改；
 *   · 守卫（`__tests__/officialRegistry.test.ts`）拿三语描述与**这个常量**比
 *     ⇒ 描述漂了立刻变红（守卫有牙齿）；
 *   · 上游那一半由亿检链仓自己的 `tests/official-listing.test.mjs` 守着
 *     （它把描述里的数字与 `TOOL_NAMES.length` 对齐）。
 *
 * ⭐ **守卫不许写死数字**（量具纪律）：断言里只能引用这个常量，
 *   不能出现字面量 ⇒ 换数字时只改这一处 + 三语描述。
 *
 * @module services/mcp/limschainListing
 */

/** 亿检链 MCP 暴露的工具数（= 上游 `TOOL_NAMES.length`，v0.9.0）。 */
export const LIMSCHAIN_MCP_TOOL_COUNT = 21;
