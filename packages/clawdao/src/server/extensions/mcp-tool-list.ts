/**
 * `extensions/mcp-tool-list.ts` —— v1.0.39 浏览器操控排查：
 * `tools/list` 的**带超时**读取 + 结果解析（reload / registerServer 共用的唯一实现点）。
 *
 * ── 为什么独立成文件 ─────────────────────────────────────────────────────
 * 桥接（clawdao-mcp-bridge.ts）已贴着 800 行硬门禁（coding-standards §1）
 * ⇒ 新增逻辑按纪律「拆分而非豁免」挪到这里，桥接只留接线。
 *
 * ── 它修的是哪一种坏 ─────────────────────────────────────────────────────
 * 旧实现直接 `client.request("tools/list", {})`：子进程活着但永不回应时，
 * 整个 reload/loadAll 循环永久挂起 ⇒ `getMcpReady()` 不 settle ⇒
 * 员工回合「没有响应」（2026-12-17 真机：gitlab npx 冷下载卡死整条链）。
 *
 * @module server/extensions/mcp-tool-list
 */

import type { McpClient, McpToolDescriptor } from './mcp-client';
import { callWithTimeout, describeMcpTimeout, resolveMcpTimeoutMs } from './mcp-call-timeout';

/** 从 `tools/list` 的结果里取出工具数组（形状不对 ⇒ 空数组，不抛）。 */
export function readToolList(result: unknown): McpToolDescriptor[] {
  const list = (result as { tools?: unknown })?.tools;
  return Array.isArray(list) ? (list as McpToolDescriptor[]) : [];
}

/**
 * 带超时地读一个 server 的工具清单。
 * 超时预算复用工具调用的 `resolveMcpTimeoutMs(entry)`（默认 30s，server 级可覆盖）。
 */
export async function listToolsWithTimeout(
  entry: { id: string; timeoutMs?: unknown },
  client: McpClient,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const timeoutMs = resolveMcpTimeoutMs(entry);
  const r = await callWithTimeout(client, 'tools/list', {}, { timeoutMs });
  if (r.ok) return { ok: true, result: r.result };
  const error =
    r.kind === 'timeout'
      ? describeMcpTimeout({ serverId: entry.id, toolName: 'tools/list', timeoutMs, clientAlive: client.isAlive() })
      : r.error;
  return { ok: false, error };
}