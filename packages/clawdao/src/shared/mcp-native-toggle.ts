/**
 * `shared/mcp-native-toggle.ts` —— v1.0.39 / plan 172 W2-5：
 *
 * **「Pi 原生 MCP」开关的唯一判定** + **MCP 工具目录的可剔除区块**。
 *
 * ── 为什么要有这个文件（假能力 M10）────────────────────────────────────
 *
 * `CLAWDAO_PI_NATIVE_MCP=0` 会让 sidecar **不注册** MCP 桥接扩展
 * （`server/pi-runtime.ts`）⇒ 会话里一个 `mcp__*` 工具都没有。
 *
 * 但**渲染侧**（`packages/web`）在组装系统提示词时，会把「MCP 工具目录」
 * （`features/mcp/buildToolCatalog.ts`）拼进 systemPrompt 再发给 sidecar
 * ⇒ 关掉之后，提示词里**仍然列着**那些 MCP 工具
 * ⇒ 模型以为「有这些工具可用」→ 真的去调 → 没有 ⇒ **假能力**。
 *
 * ── 单一机制（coding-standards §10）────────────────────────────────────
 *
 * 「原生 MCP 开没开」这件事**全仓只有一处判定** = {@link isNativeMcpEnabled}：
 *
 * · 注册处（`pi-runtime.ts` 决定要不要注册 MCP 桥接）
 * · 剔除处（`pi-runtime.ts` 决定要不要把工具目录从提示词里剔掉）
 *
 * ⛔ **不许**在两个地方各写一次 `env.CLAWDAO_PI_NATIVE_MCP === '0'`
 * —— 那正是「单一机制」被打破的形态（改了一处、另一处漂移）。
 *
 * ── 跨端共用 ────────────────────────────────────────────────────────────
 *
 * 渲染侧用 `@clawdao/clawdao/shared/mcp-native-toggle` 引同一份实现
 * ⇒ 标记常量（{@link MCP_CATALOG_BEGIN} / {@link MCP_CATALOG_END}）
 * 与剔除逻辑**两端逐字一致**。
 *
 * @module shared/mcp-native-toggle
 */

/** 开关的环境变量名（**唯一**来源；别处不许再写一遍字面量）。 */
export const NATIVE_MCP_ENV_KEY = 'CLAWDAO_PI_NATIVE_MCP';

/**
 * 「原生 MCP 是否启用」。
 *
 * 口径：**只有显式等于 `'0'` 才算关掉**（其它一切取值都算开着）。
 * ⇒ 新增取值（例如 `'false'`）时不会意外把 MCP 关掉 ⇒ fail-open 于「功能可用性」，
 *   而「MCP 工具要不要审批」那侧是 fail-closed（见 `mcp-tool-access.ts`），
 *   两边各自的安全方向不同，**不要混用同一个默认值口径**。
 */
export function isNativeMcpEnabled(
  env: Record<string, string | undefined> = {},
): boolean {
  return env[NATIVE_MCP_ENV_KEY] !== '0';
}

/** MCP 工具目录区块的**开始**标记（渲染侧加、sidecar 侧剔）。 */
export const MCP_CATALOG_BEGIN = '<!--clawdao:mcp-catalog-->';

/** MCP 工具目录区块的**结束**标记。 */
export const MCP_CATALOG_END = '<!--/clawdao:mcp-catalog-->';

/**
 * 给 MCP 工具目录文本**套上**可剔除标记。
 *
 * ⭐ 为什么用 HTML 注释当标记：它对 LLM 几乎不可见（不会让模型去解释它），
 * 而对程序是稳定可解析的锚点 ⇒ 剔除时不依赖任何「目录长什么样」的猜测。
 */
export function wrapMcpToolCatalog(text: string): string {
  if (!text) return text;
  return `${MCP_CATALOG_BEGIN}\n${text}\n${MCP_CATALOG_END}`;
}

/**
 * 把提示词里的 MCP 工具目录区块**整段剔掉**（含标记本身）。
 *
 * · 没有开始标记 ⇒ 原样返回（这份提示词本来就没有目录）；
 * · 有开始标记但没有结束标记 ⇒ 剔到字符串末尾（宁可多剔，也不留下半截目录
 *   —— 半截目录照样会让模型以为「有这些工具」）。
 */
export function stripMcpToolCatalog(text: string): string {
  if (!text) return text;
  const begin = text.indexOf(MCP_CATALOG_BEGIN);
  if (begin === -1) return text;
  const end = text.indexOf(MCP_CATALOG_END, begin);
  const cutTo = end === -1 ? text.length : end + MCP_CATALOG_END.length;
  return (text.slice(0, begin) + text.slice(cutTo)).replace(/\n{3,}/g, '\n\n');
}
