// 角色设置类型定义

// 身份模式
export type IdentityMode = 'basic' | 'roleplay' | 'professional';

// 记忆模式
export type MemoryMode = 'short-term' | 'long-term' | 'hybrid';

// 角色配置
export interface RoleConfig {
  id: string;
  name: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  identityMode: IdentityMode;
  memoryMode: MemoryMode;
  skills: string[];
  tools: string[];
  mcpServers: string[];
  modelConfig?: ModelConfig;
  executionConstraints?: ExecutionConstraints;
}

// 模型配置
export interface ModelConfig {
  engineId?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

// 执行约束
export interface ExecutionConstraints {
  maxConcurrentTasks?: number;
  timeoutSeconds?: number;
  rateLimitPerMinute?: number;
}

// 身份模式配置
export const IDENTITY_MODES: { value: IdentityMode; label: string; description: string }[] = [
  { value: 'basic', label: '基础模式', description: '标准对话模式，直接响应问题' },
  { value: 'roleplay', label: '角色扮演', description: '沉浸式角色体验，富有个性' },
  { value: 'professional', label: '专业模式', description: '专业、严谨的工作风格' },
];

// 记忆模式配置
export const MEMORY_MODES: { value: MemoryMode; label: string; description: string }[] = [
  { value: 'short-term', label: '短期记忆', description: '当前会话内保持记忆' },
  { value: 'long-term', label: '长期记忆', description: '跨会话持久记忆' },
  { value: 'hybrid', label: '混合模式', description: '结合短期和长期记忆' },
];

// 导出
export * from './constants';