/**
 * `extensions/mcp-tool-access.ts` —— v1.0.39 / plan 172 W2-1：
 * **MCP 工具的「只读 / 可写」标注**（审批闸门的唯一数据源）。
 *
 * ── 为什么需要它（M5 + M7）─────────────────────────────────────────────
 *
 * 闸门（`extensions/approval-gate.ts`）原来只看**内置工具名**
 * （`bash` / `powershell` / `write` / `edit`）⇒ 外部 MCP 的工具**不经批准**
 * 就能改外部系统（改文档 / 发消息 / 删东西）。
 *
 * MCP 规范给工具带了注解：`annotations.readOnlyHint`（true ⇒ 这个工具只读）。
 * ⇒ 桥接注册工具时把它读进来 ⇒ 闸门据此判断「要不要弹审批」。
 *
 * ── 口径：**无标注 ⇒ 按可写**（fail-closed，167 D2=A）──────────────────
 *
 * server 没写 `readOnlyHint`（或写了 false）⇒ 我们**不知道**它到底写不写
 * ⇒ 必须按「可写」处理 ⇒ 宁可多弹一次审批，不可漏批一次外部写入。
 *
 * ⚠️ 这个方向与 `shared/mcp-native-toggle.ts` 的 fail-open **故意相反**：
 *   那边是「功能可用性」（别把 MCP 意外关掉），这边是「安全」（别放过写操作）。
 *
 * @module server/extensions/mcp-tool-access
 */

import type { McpToolDescriptor } from './mcp-client';

/** MCP 工具名的前缀（`mcp__<serverId>__<tool>`）。 */
export const MCP_TOOL_NAME_PREFIX = 'mcp__';

/** 一个 MCP 工具的权限标注。 */
export interface McpToolAccess {
  /** server id（清单里的那条）。 */
  serverId: string;
  /** server 侧的工具名（未 sanitize 的原名）。 */
  toolName: string;
  /** true ⇒ server 明确声明了 `annotations.readOnlyHint = true`。 */
  readOnly: boolean;
  /** 判定依据（人话 ⇒ 直接进审批弹窗给用户看）。 */
  basis: string;
}

/**
 * 这个工具名是不是 MCP 工具（`mcp__` 前缀）。
 *
 * ⚠️ 前缀判定的**唯一**实现 —— 闸门、审批载荷、渲染侧都从这里取（§10 单一机制）。
 */
export function isMcpToolName(toolName: string): boolean {
  return toolName.startsWith(MCP_TOOL_NAME_PREFIX);
}

/**
 * 从 `tools/list` 的工具描述里读 `readOnlyHint`。
 *
 * ⭐ **无标注 ⇒ false（按可写）**（fail-closed）。
 */
export function readOnlyHintOf(tool: McpToolDescriptor | undefined): boolean {
  return tool?.annotations?.readOnlyHint === true;
}

/** 判定依据的人话（进审批弹窗）。 */
export function accessBasis(readOnly: boolean): string {
  return readOnly
    ? '工具声明了 annotations.readOnlyHint=true（只读）⇒ 不需要审批'
    : '工具没有声明 annotations.readOnlyHint（或声明为 false）⇒ 按可写处理（fail-closed）';
}

/** 工具名 → 权限标注（进程内；随 sidecar 重启清空 ⇒ 重启后重新注册即可）。 */
const accessRegistry = new Map<string, McpToolAccess>();

/** 登记一个 MCP 工具的权限标注（桥接注册工具时调用）。 */
export function registerMcpToolAccess(piToolName: string, access: McpToolAccess): void {
  accessRegistry.set(piToolName, access);
}

/** 取一个 MCP 工具的权限标注（没有 ⇒ undefined ⇒ 闸门按「可写」处理）。 */
export function getMcpToolAccess(piToolName: string): McpToolAccess | undefined {
  return accessRegistry.get(piToolName);
}

/**
 * 清掉某个 server 名下**全部**工具的标注。
 *
 * ⭐ 重新注册同一个 server 前必须清 —— 否则 server 改了 `readOnlyHint`，
 *   旧标注还在 ⇒ 闸门按旧判定放行/拦 ⇒ **安全判定漂移**。
 */
export function clearMcpToolAccessForServer(serverId: string): void {
  for (const [name, access] of accessRegistry) {
    if (access.serverId === serverId) accessRegistry.delete(name);
  }
}

/** 全部标注（测试 / 诊断用）。 */
export function listMcpToolAccess(): Map<string, McpToolAccess> {
  return accessRegistry;
}
