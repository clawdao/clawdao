/**
 * MCP 服务类型定义
 * 统一支持系统 MCP 和企业级 MCP
 */

// MCP 分类
export type MCPCategory =
  | 'search'         // 搜索
  | 'developer'      // 开发工具
  | 'productivity'   // 效率工具
  | 'browser'        // 浏览器
  | 'design'         // 设计
  | 'data-api'       // 数据 & API
  | 'ai-capability'  // AI 能力（MiniMax 等官方 MCP）
  | 'media'          // 媒体（录屏 / 导出类，例：OpenScreen）
  | 'enterprise';    // 企业级（专属）

// MCP 认证类型
// - 'none'         : no auth
// - 'api_key'      : API key sent as query param or custom header
// - 'bearer_token' : Bearer token in Authorization header
// - 'oauth'        : OAuth 2.0 flow
// - 'http_header'  : Custom HTTP header(s) (e.g. GitLab Private-Token header)
//
// Note: authType is informational only — the actual auth is configured via
// `headers` (with `${ENV_VAR}` substitution) and `requiredEnvKeys` /
// `optionalEnvKeys`. Most MCP servers that talk to REST APIs (including
// @modelcontextprotocol/server-gitlab) use 'http_header' under the hood.
export type MCPAuthType = 'none' | 'api_key' | 'oauth' | 'bearer_token' | 'http_header';

// MCP 传输类型
export type MCPTransportType = 'stdio' | 'http' | 'streamable_http';

// MCP 类型（区分预置和企业定制）
export type MCPType = 'system' | 'enterprise';

// OAuth 配置
export interface OAuthConfig {
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  scopes: string[];
  redirectUri: string;
}

// MCP 服务器配置
export interface MCPServerConfig {
  id: string;
  name: string;
  name_zh?: string;         // 中文名称
  name_en?: string;        // 英文名称
  description: string;
  description_zh?: string;  // 中文描述
  description_en?: string;  // 英文描述
  category: MCPCategory;

  // 连接配置
  transportType: MCPTransportType;
  command?: string;         // stdio 模式
  defaultArgs?: string[];
  url?: string;             // HTTP 模式

  /**
   * v1.0.37 —— **免 Node 路线**：命令解析不到时的回落策略。
   *
   * `'self'` ⇒ 命令是裸名字、且 PATH 上找不到时，改用 **sidecar 自己的运行时**
   * （打包版 = .app 自带的 bun）⇒ 用户机器上不需要装 Node 或 bun。
   *
   * 绝对路径、PATH 上找得到的命令都原样保留。
   */
  runtimeFallback?: 'self';

  // 认证配置
  authType: MCPAuthType;
  headers?: Record<string, string>;  // 支持 ${ENV_VAR} 变量替换
  requiredEnvKeys: string[];
  optionalEnvKeys: string[];

  // OAuth 配置（企业级 MCP）
  oauthConfig?: OAuthConfig;

  // MCP 元数据
  type: MCPType;            // system=预置, enterprise=企业定制
  enabled: boolean;
  icon?: string;

  /**
   * 清单内置的**初始默认** MCP（官方清单里最多一条）。
   *
   * ⚠️ 运行期的「当前默认」以 `services/mcp/defaultServer.ts` 为准
   *    （用户可改、可取消）⇒ 这里只是**首次启动的种子值**。
   */
  isDefault?: boolean;
  createdBy?: string;       // 企业 MCP 创建者
  createdAt?: string;
  updatedAt?: string;
}

// MCP 分类定义
export interface MCPCategoryDefinition {
  id: MCPCategory;
  name_zh: string;
  name_en: string;
}

// MCP 注册表
export interface MCPRegistry {
  categories: MCPCategoryDefinition[];
  servers: MCPServerConfig[];
}

// MCP 服务器状态
export interface MCPServerStatus {
  serverId: string;
  enabled: boolean;
  running: boolean;
  error?: string;
}

// MCP 服务器运行时信息
export interface MCPServerRuntime {
  serverId: string;
  process?: any;           // 子进程
  status: 'stopped' | 'starting' | 'running' | 'error';
  lastError?: string;
  startTime?: Date;
}

// 系统 MCP 分类（固定）
export const SYSTEM_MCP_CATEGORIES = [
  { id: 'all', name_zh: '全部', name_en: 'All' },
  { id: 'search', name_zh: '搜索', name_en: 'Search' },
  { id: 'developer', name_zh: '开发工具', name_en: 'Dev Tools' },
  { id: 'productivity', name_zh: '效率工具', name_en: 'Productivity' },
  { id: 'browser', name_zh: '浏览器', name_en: 'Browser' },
  { id: 'design', name_zh: '设计', name_en: 'Design' },
  { id: 'data-api', name_zh: '数据 & API', name_en: 'Data & API' },
  { id: 'ai-capability', name_zh: 'AI 能力', name_en: 'AI Capabilities' },
  { id: 'media', name_zh: '媒体', name_en: 'Media' },
] as const;

// 企业 MCP 分类
export const ENTERPRISE_MCP_CATEGORIES: MCPCategoryDefinition[] = [
  { id: 'enterprise', name_zh: '企业级', name_en: 'Enterprise' },
];