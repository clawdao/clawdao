/**
 * mcpImport.ts — 把市场里的「MCP」资产注册成一个可用的 MCP server
 *
 * v1.0.32 / plan 069
 *
 * ## MCP 与其它 5 类的根本差别
 *
 * 别的类型「装完就绪」，MCP **装完还必须活**：
 * · 要用户提供密钥（Token / API Key），我们**不代管**
 * · 要真的把它跑起来，连不上就是没装成
 *
 * 所以本文件的接口是**两步**：
 *   `parseMcpSnapshot()` → 需要用户填哪些字段
 *   `registerMcpAsset()` → 填完之后：写入 + **真连一次**，把结果如实返回
 *
 * ⚠️ 绝不「写完配置就说装好了」—— 那是最坏的一种：
 *   用户在设置里看见一个灰色的、连不上的 server，却没有任何提示。
 */

import type { MCPServerConfig, MCPTransportType, MCPAuthType } from '../mcp/types';
import type { MarketplaceSnapshot } from './marketplaceTransfer';

export interface McpAsset {
  /** 稳定 id —— 也是 override 的 key */
  id: string;
  name: string;
  description: string;
  transportType: MCPTransportType;
  /** stdio 才有 */
  command?: string;
  defaultArgs?: string[];
  /** http / streamable_http 才有 */
  url?: string;
  authType: MCPAuthType;
  /** 必填 env 的键名（**不含值** —— 值只能由用户现场填） */
  requiredEnvKeys: string[];
  optionalEnvKeys: string[];
  /** 发布方声称提供的工具数（仅展示用，不作为连通性判据） */
  toolCount?: number;
}

export type McpParseResult =
  | { ok: true; asset: McpAsset; problems: string[] }
  | { ok: false; problems: string[] };

const TRANSPORTS: MCPTransportType[] = ['stdio', 'http', 'streamable_http'];
const AUTHS: MCPAuthType[] = ['none', 'api_key', 'oauth', 'bearer_token', 'http_header'];

export function slugifyMcpId(raw: string, fallback = 'mcp-server'): string {
  const base = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  return base || `${fallback}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseMcpSnapshot(snapshot: MarketplaceSnapshot): McpParseResult {
  if (snapshot.assetType !== 'mcp') {
    return { ok: false, problems: [`这是个「${snapshot.assetType}」资产，不是 MCP`] };
  }
  const p = snapshot.payload as Record<string, any> | null;
  if (!p || typeof p !== 'object') {
    return { ok: false, problems: ['正文不是对象'] };
  }

  const problems: string[] = [];
  const transport = p.transportType as MCPTransportType;
  if (!TRANSPORTS.includes(transport)) {
    problems.push(`传输类型「${String(p.transportType)}」不认识（应为 ${TRANSPORTS.join('/')}）`);
  }

  const authType = (p.authType || 'none') as MCPAuthType;
  if (!AUTHS.includes(authType)) {
    problems.push(`认证方式「${String(p.authType)}」不认识`);
  }

  // 传输类型决定**必填什么** —— 这是最容易漏的一处：
  // stdio 必须有 command，http 必须有 url，缺了就是「装完连不上」
  let command: string | undefined;
  let url: string | undefined;
  if (transport === 'stdio') {
    if (typeof p.command !== 'string' || !p.command.trim()) {
      problems.push('stdio 传输必须有 command');
    } else {
      command = p.command.trim();
    }
  } else if (transport === 'http' || transport === 'streamable_http') {
    if (typeof p.url !== 'string' || !p.url.trim()) {
      problems.push(`${transport} 传输必须有 url`);
    } else if (!/^https?:\/\//.test(p.url.trim())) {
      problems.push(`url 必须以 http(s):// 开头：${p.url}`);
    } else {
      url = p.url.trim();
    }
  }

  const requiredEnvKeys = Array.isArray(p.requiredEnvKeys)
    ? p.requiredEnvKeys.filter((k: unknown): k is string => typeof k === 'string')
    : [];
  const optionalEnvKeys = Array.isArray(p.optionalEnvKeys)
    ? p.optionalEnvKeys.filter((k: unknown): k is string => typeof k === 'string')
    : [];

  // ⚠️ env **键名**要校验，**值**永远不来自市场 —— 值只能由用户填
  for (const k of [...requiredEnvKeys, ...optionalEnvKeys]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      problems.push(`环境变量名不合法：${k}`);
    }
  }

  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    problems: [],
    asset: {
      id: slugifyMcpId(p.id || p.name || snapshot.name || ''),
      name: p.name || snapshot.name || 'MCP 服务',
      description: p.description || '',
      transportType: transport,
      command,
      defaultArgs: Array.isArray(p.defaultArgs)
        ? p.defaultArgs.filter((a: unknown): a is string => typeof a === 'string')
        : undefined,
      url,
      authType,
      requiredEnvKeys,
      optionalEnvKeys,
      toolCount: typeof p.toolCount === 'number' ? p.toolCount : undefined,
    },
  };
}

/** 用户需要现场提供哪些值（弹窗据此渲染表单） */
export function requiredInputs(asset: McpAsset): string[] {
  const out: string[] = [];
  if (asset.authType !== 'none') out.push(...asset.requiredEnvKeys);
  return out;
}

/** 快照 → 可注册的 MCPServerConfig（不含 env 值） */
export function toServerConfig(asset: McpAsset): MCPServerConfig {
  return {
    id: asset.id,
    name: asset.name,
    description: asset.description,
    category: 'data-api',
    transportType: asset.transportType,
    command: asset.command,
    defaultArgs: asset.defaultArgs,
    url: asset.url,
    authType: asset.authType,
    requiredEnvKeys: asset.requiredEnvKeys,
    optionalEnvKeys: asset.optionalEnvKeys,
    // 市场资产一律是「企业自定义」，不是预置
    type: 'enterprise',
    enabled: true,
  } as MCPServerConfig;
}

export interface McpRegisterDeps {
  /** 持久化 override（services/mcp/overrides.setMcpOverride） */
  setOverride: (id: string, partial: Partial<MCPServerConfig>) => Promise<void>;
  /** 注册进内存表（tauri-bridge.mcpManager.registerServer） */
  register: (config: MCPServerConfig) => void;
  /** 真连一次 —— 连不上必须让用户知道 */
  testConnection: (config: MCPServerConfig, env: Record<string, string>) => Promise<void>;
  /** 把用户填的 env 同步给 sidecar（需要 serverId —— sidecar 侧按服务名索引） */
  pushEnv?: (
    serverId: string,
    env: Record<string, string>,
  ) => Promise<unknown>;
}

export type McpRegisterResult =
  | { ok: true; message: string; tested: boolean }
  | { ok: false; message: string; registered: boolean; tested: boolean };

/**
 * 注册 + 真连一次。
 *
 * ⚠️ **先注册再测**：即便连不通也要把配置留下 ——
 *   否则用户填的密钥全白填了，而且没有任何痕迹能让他回来改。
 *   但结果里必须如实说「已注册但连不通」，不能说成「装好了」。
 */
export async function registerMcpAsset(
  asset: McpAsset,
  env: Record<string, string>,
  deps: McpRegisterDeps,
): Promise<McpRegisterResult> {
  const config = toServerConfig(asset);

  try {
    await deps.setOverride(asset.id, config as Partial<MCPServerConfig>);
    deps.register(config);
  } catch (err: any) {
    return {
      ok: false,
      message: `注册失败：${err?.message || '未知原因'}`,
      registered: false,
      tested: false,
    };
  }

  if (deps.pushEnv && Object.keys(env).length > 0) {
    try {
      await deps.pushEnv(asset.id, env);
    } catch (err: any) {
      console.warn('[mcpImport] pushEnv failed:', err);
    }
  }

  // 必填项没填齐就别浪费一次启动尝试 —— 直接说清缺哪个
  const missing = asset.requiredEnvKeys.filter(
    (k) => !env[k] || !String(env[k]).trim(),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      message: `已注册，但缺少必填环境变量：${missing.join('、')} —— 配置已保存，补齐后可在 MCP 面板里再试`,
      registered: true,
      tested: false,
    };
  }

  try {
    await deps.testConnection(config, env);
    return {
      ok: true,
      message: `已注册并连接成功「${asset.name}」${asset.toolCount ? `，提供 ${asset.toolCount} 个工具` : ''}`,
      tested: true,
    };
  } catch (err: any) {
    return {
      ok: false,
      message: `已注册但**连接失败**：${err?.message || '未知原因'}。配置已保留，可在 MCP 面板里改。`,
      registered: true,
      tested: false,
    };
  }
}
