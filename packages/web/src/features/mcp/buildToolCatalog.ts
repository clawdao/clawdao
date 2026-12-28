/**
 * MCP tool catalog builder — v1.0.10 round 4
 *
 * Injects available MCP tools into the LLM system prompt so the LLM can
 * decide when to call them via natural language.
 *
 * ⚠️ v1.0.33 / plan 074 W2：**不要**在这里模仿「技能目录」那种做法 ——
 * 完整目录是 48,205 字符（185 条），每轮白送 ~12,000 token。
 * 技能侧已改成「恒定层 id 清单 + 按需层 + load_skill 工具」（见
 * `services/skills/skillCatalogInjection.ts`）。本模块只负责 MCP 工具目录。
 *
 * Round-4 changes (user feedback):
 *   1. Include servers in the catalog even when tools/list fails — the LLM
 *      should still be told that `minimax-mcp-js::tts` exists, so it can
 *      try the `<<tool:...>>` tag and report any runtime error to the user.
 *      Previously, a failed tools/list filtered the server out entirely,
 *      leaving the LLM with no awareness — it would just "simulate" the
 *      tool's output instead of attempting the call.
 *   2. INSTRUCTION_HEADER is more explicit: the LLM is told NOT to
 *      simulate/pretend tool output, and given a concrete example.
 *
 * Output is plain text (not JSON) for max compatibility with any chat
 * model. Two return shapes are exposed:
 *   - `prompt`: human-readable text block for the system prompt
 *   - `tools` : native LLM tool definitions (forward-compat with sidecars
 *               that forward `tools` to the provider)
 */

import { mcpRegistry } from '../../services/mcp/registry';
import { mcpBridge } from '../../services/mcp/tauri-bridge';
import type { MCPServerConfig } from '../../services/mcp/types';
import type { ToolDefinition } from '../../services/mcp/tauri-bridge';
import type { LLMToolDefinition } from '../../features/capabilities/types';
// ⭐ v1.0.39 / plan 172 W2-5 —— MCP 工具目录的**可剔除标记**。
//   sidecar 在 `CLAWDAO_PI_NATIVE_MCP=0` 时会把这段整块剔掉
//   （否则「关掉 MCP」= 提示词还在说有这些工具 ⇒ 假能力）。
//   ⭐ 标记常量与剔除逻辑**只有一份**（`@clawdao/clawdao/shared/mcp-native-toggle`）。
import { wrapMcpToolCatalog } from '@clawdao/clawdao/shared/mcp-native-toggle';

const INSTRUCTION_HEADER = `
## MCP 工具目录（自动调用 — Pi 原生多轮）

**重要规则 — 必须遵守：**
1. 当用户请求需要工具时，**Pi 会自动调用** — 直接在回复里说明要做什么即可。
2. **不要**模拟或"假装"工具的输出（如编造音频播放、假装的网页结果等）。
3. 如果工具调用失败，Pi 会把错误信息回灌给你；按错误信息向用户说明。
4. 如果目录里没有合适的工具，明确告诉用户"我没有这个工具"，不要编造。
5. 多次工具调用由 Pi 自动串行执行；你只需要描述意图。

**注意：**如果某 MCP 服务的 tools/list 失败（标记为 ⚠️），Pi 仍会尝试调用 — 系统会把错误反馈给用户。
`;

export async function buildToolCatalog(
  opts: { onlyEnabled?: boolean; includeArgs?: boolean } = {},
): Promise<{
  prompt: string;
  tools: LLMToolDefinition[];
  fetched: number;
  failed: Array<{ serverId: string; error: string }>;
}> {
  const onlyEnabled = opts.onlyEnabled ?? true;
  const includeArgs = opts.includeArgs ?? true;

  const servers = onlyEnabled
    ? mcpRegistry.getEnabledServers()
    : mcpRegistry.getAllServers();

  const tools: LLMToolDefinition[] = [];
  const failed: Array<{ serverId: string; error: string }> = [];
  const sections: string[] = [];
  let fetched = 0;

  // ⭐ v1.0.34 / plan 080 —— **只对「运行中」的服务器拉工具表**。
  //
  //   真机事故（2026-11-01）：`gitlab` 是「配置启用但 sidecar 没起」，
  //   旧实现对**每个 enabled server** 都打一次 `mcp_list_tools` ⇒ sidecar 回 400
  //   ⇒ 浏览器网络层打一排 `[Error] Failed to load resource ... 400`。
  //   注释里曾经写着「函数里 catch 不掉」—— 其实不用 catch，**不发就行了**。
  //
  //   ⚠️ `listServers()` 失败 ⇒ **刻意降级**到「逐个尝试」（旧行为）：
  //     运行中清单只是**优化**，拿不到时宁可多发几个请求，也不能把所有
  //     服务都当成「未运行」⇒ 目录变空 ⇒ LLM 不知道任何工具。
  let runningIds: Set<string> | null = null;
  try {
    runningIds = new Set(await mcpBridge.listServers());
  } catch (e) {
    console.warn(
      '[buildToolCatalog] mcp_list_servers 失败 ⇒ 降级为逐个尝试 tools/list:',
      e,
    );
    runningIds = null;
  }

  for (const server of servers) {
    if (runningIds && !runningIds.has(server.id)) {
      // 已启用但**未运行** —— 不发请求，只保留 LLM 认知。
      //   ⚠️ 用陈述语气（不用 ⚠️）：这是**正常状态**（用户配了但没启动），
      //   不是错误 —— 报错口吻会让 LLM 把它当故障向用户抱怨。
      sections.push(formatServerSectionNotRunning(server));
      continue;
    }
    const toolDefs = await safeListTools(server);
    if (toolDefs == null) {
      // tools/list failed — still include the server so the LLM knows
      // about it and can attempt the call. Mark the failure inline.
      failed.push({ serverId: server.id, error: 'tools/list failed' });
      sections.push(formatServerSectionFailed(server));
      continue;
    }
    fetched += toolDefs.length;
    if (toolDefs.length === 0) {
      // Server responded but has no tools — include it anyway so the LLM
      // is aware of its existence.
      sections.push(formatServerSection(server, [], includeArgs));
      continue;
    }
    sections.push(formatServerSection(server, toolDefs, includeArgs));
    for (const td of toolDefs) {
      tools.push(toolDefinitionToLLM(server, td));
    }
  }

  // ⭐ v1.0.34 / plan 080 —— 失败日志**收敛成一条汇总**。
  //   旧实现是每个 server 一条 warn，一屏能刷几十行（用户看到的
  //   「控制台多处 error」有一部分就是它）。失败清单仍然完整可见。
  if (failed.length > 0) {
    console.warn(
      `[buildToolCatalog] ${failed.length} 个服务拉取工具失败: ${failed
        .map((f) => f.serverId)
        .join(', ')}`,
    );
  }

  if (sections.length === 0) {
    return { prompt: '', tools, fetched, failed };
  }

  // ⭐ v1.0.39 / plan 172 W2-5 —— 套上可剔除标记（sidecar 在关掉原生 MCP 时整块剔掉）。
  const prompt = wrapMcpToolCatalog(INSTRUCTION_HEADER + '\n\n' + sections.join('\n\n'));
  return { prompt, tools, fetched, failed };
}

/** Synchronous variant: uses cached tools where possible, returns [] on miss. */
export function buildToolCatalogSync(): string {
  const servers = mcpRegistry.getEnabledServers();
  if (servers.length === 0) return '';
  // Without an async lookup we cannot include live tool schemas.
  // We emit a placeholder that lists server ids so the LLM knows tools
  // exist; the async variant is the authoritative source.
  const lines = servers.map(
    (s) => `- ${s.id} (${s.name_zh ?? s.name}) — ${s.description ?? ''}`,
  );
  return wrapMcpToolCatalog(
    INSTRUCTION_HEADER +
    '\n\n### 可用 MCP 服务（工具详情需运行时获取）\n\n' +
    lines.join('\n'),
  );
}

async function safeListTools(server: MCPServerConfig): Promise<ToolDefinition[] | null> {
  try {
    return await mcpBridge.listTools(server.id);
  } catch {
    // ⚠️ v1.0.34 / plan 080 —— **一条日志都不打**。
    //   失败的信息由调用方汇总成一条（见 `buildToolCatalog` 末尾）。
    //   单个失败在这里打一行 = 一屏几十行，属于「控制台多处 error」的来源之一。
    return null;
  }
}

/**
 * 已启用但**未运行**的服务（v1.0.34 / plan 080）。
 *
 * 与 `formatServerSectionFailed` 的区别是**语气**：这里是「配了、没启动」，
 * 属于用户的选择，不是故障 ⇒ 不用 ⚠️，也不进 `failed` 统计。
 */
function formatServerSectionNotRunning(server: MCPServerConfig): string {
  const title = server.name_zh ?? server.name ?? server.id;
  const lines: string[] = [];
  lines.push(`### ${server.id} — ${title}`);
  if (server.description) lines.push(server.description);
  lines.push(`> （该 MCP 服务已启用但**未运行** —— 工具列表需在此基础上启动后才能获取）`);
  return lines.join('\n');
}

function formatServerSection(
  server: MCPServerConfig,
  tools: ToolDefinition[],
  includeArgs: boolean,
): string {
  const title = server.name_zh ?? server.name ?? server.id;
  const lines: string[] = [];
  lines.push(`### ${server.id} — ${title}`);
  if (server.description) lines.push(server.description);
  if (tools.length === 0) {
    lines.push(`> （此服务没有暴露工具）`);
  } else {
    for (const t of tools) {
      lines.push(`- **${t.name}** — ${t.description ?? '(no description)'}`);
      if (includeArgs && t.inputSchema && Object.keys(t.inputSchema).length > 0) {
        const compact = compactJson(t.inputSchema);
        lines.push(`  - 参数：\`${compact}\``);
      }
    }
  }
  return lines.join('\n');
}

/**
 * Fallback section when tools/list fails. We still tell the LLM the
 * server exists (so it can attempt the call) but flag the listing
 * failure with an explicit warning.
 */
function formatServerSectionFailed(server: MCPServerConfig): string {
  const title = server.name_zh ?? server.name ?? server.id;
  const lines: string[] = [];
  lines.push(`### ${server.id} — ${title}`);
  if (server.description) lines.push(server.description);
  lines.push(`> ⚠️ 工具列表获取失败（tools/list 返回错误）。该 MCP 服务可能未正确启动。`);
  lines.push(`> 你仍然可以尝试调用工具 — 系统会返回错误反馈给用户。`);
  return lines.join('\n');
}

function compactJson(schema: unknown): string {
  try {
    const s = JSON.stringify(schema);
    return s.length > 200 ? s.slice(0, 197) + '…' : s;
  } catch {
    return String(schema);
  }
}

function toolDefinitionToLLM(
  server: MCPServerConfig,
  td: ToolDefinition,
): LLMToolDefinition {
  return {
    type: 'function',
    function: {
      // Prefix server id so LLM names are globally unique
      name: `${server.id}.${td.name}`,
      description: `${server.name_zh ?? server.name} · ${td.description ?? ''}`,
      parameters: (td.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
    },
  };
}
