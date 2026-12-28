export type AgentPresetCategory =
  | 'general'
  | 'content'
  | 'enterprise'
  | 'education'
  | 'management'
  | 'development'
  | 'design'
  | 'operations'
  | 'marketing'
  | 'support'
  | 'research'
  | 'custom';

export interface AgentPreset {
  id: string;
  identifier?: string;
  name: string;
  description?: string;
  category: AgentPresetCategory;
  icon: string;
  color: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  defaultRoleTitle?: string;
  defaultRoleGoal?: string;
  defaultRoleBackstory?: string;
  skills?: string[];
  tools?: string[];
  mcpServers?: string[];
  defaultSkills?: string[];
  defaultTools?: string[];
  defaultCapabilities?: string[];
  systemPrompt?: string;
  defaultSystemPrompt?: string;
  personality?: string;
  identityMode?: string;
  memoryMode?: string;
  temperature?: number;
  maxTokens?: number;
  defaultMaxConcurrentTasks?: number;
  defaultCanDelegate?: boolean;
  defaultCanEscalate?: boolean;
  isBuiltIn: boolean;
  type?: 'system' | 'custom';
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgentPresetInput {
  name: string;
  identifier?: string;
  description?: string;
  category: AgentPresetCategory;
  icon: string;
  color: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  defaultRoleTitle?: string;
  defaultRoleGoal?: string;
  defaultRoleBackstory?: string;
  skills?: string[];
  tools?: string[];
  mcpServers?: string[];
  defaultSkills?: string[];
  defaultTools?: string[];
  defaultCapabilities?: string[];
  systemPrompt?: string;
  defaultSystemPrompt?: string;
  personality?: string;
  identityMode?: string;
  memoryMode?: string;
  temperature?: number;
  maxTokens?: number;
  defaultMaxConcurrentTasks?: number;
  defaultCanDelegate?: boolean;
  defaultCanEscalate?: boolean;
  isBuiltIn?: boolean;
  type?: 'system' | 'custom';
}