/**
 * services/mcp/envStore.ts —— MCP 环境变量（凭证）的**唯一读写出口**
 *
 * ⭐ v1.0.37 / plan 162：原先 `McpServerForm.tsx` 里有两个**私有**函数
 *   `loadEnvVars` / `saveEnvVars`（键 `mcp_env::<serverId>`，落在 localStore）。
 *   新增「默认 MCP 置顶卡片」要判断**凭证是否已配置** ⇒ 不能再抄一份键规则，
 *   否则两处迟早对不上（改了前缀就静默读不到值）。
 *
 * ⇒ 把键规则与读写收进本模块，表单与卡片都从这里取。
 */

import { localStore } from '../store';
import type { MCPServerConfig } from './types';

/** localStore 里的键前缀 —— 与旧实现逐字一致，不迁移已有数据。 */
export const MCP_ENV_KEY_PREFIX = 'mcp_env::';

export function mcpEnvKey(serverId: string): string {
  return `${MCP_ENV_KEY_PREFIX}${serverId}`;
}

/** 读取某个 MCP 已保存的环境变量（值为空串的键会被剔除）。 */
export async function loadMcpEnvVars(serverId: string): Promise<Record<string, string>> {
  try {
    const v = await localStore.getItem<Record<string, string>>(mcpEnvKey(serverId));
    return v ?? {};
  } catch {
    return {};
  }
}

/** 保存某个 MCP 的环境变量（空串的键不落盘）。 */
export async function saveMcpEnvVars(
  serverId: string,
  env: Record<string, string>,
): Promise<void> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && v.length > 0) cleaned[k] = v;
  }
  await localStore.setItem(mcpEnvKey(serverId), cleaned);
}

/**
 * 这个 MCP 的**必填**凭证是否已经配齐。
 *
 * 判据：所有 `requiredEnvKeys` 都有非空值。
 * ⚠️ 只看**必填**项 —— 可选项没配不算「没凭证」，否则永远显示「待配置」。
 */
export async function hasMcpCredentials(server: MCPServerConfig): Promise<boolean> {
  const required = server.requiredEnvKeys ?? [];
  if (required.length === 0) return true; // 本来就不需要凭证
  const env = await loadMcpEnvVars(server.id);
  return required.every((k) => typeof env[k] === 'string' && env[k].trim().length > 0);
}
