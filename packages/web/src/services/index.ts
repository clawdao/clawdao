/**
 * 能力与知识模块导出
 * 统一导出所有新增的组件和服务
 */

// MCP 服务
export { mcpRegistry } from './mcp/registry';
export type {
  MCPServerConfig,
  MCPServerStatus,
  MCPRegistry,
  MCPCategory,
  MCPAuthType,
  MCPTransportType,
  MCPType,
  OAuthConfig,
  MCPServerRuntime,
  MCPCategoryDefinition,
} from './mcp/types';
export { SYSTEM_MCP_CATEGORIES, ENTERPRISE_MCP_CATEGORIES } from './mcp/types';

// 技能服务
export type {
  SkillMetadata,
  SkillConfig,
  ParsedSkill,
  SkillParameter,
  SkillExample,
  SkillCategory,
  SkillRegistry,
} from './skills/types';
export { SYSTEM_SKILL_CATEGORIES } from './skills/types';
export { parseSkillContent, createSimpleSkill } from './skills/parser';
