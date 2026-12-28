// Agent 管理面板类型定义
import type { Employee } from '@clawdao/shared-types';

// 分类类型
export type AgentCategory =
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

// 分类配置
export interface CategoryConfig {
  id: AgentCategory;
  label: string;
  color: string;
  bgColor: string;
}

// 员工卡片视图数据
export interface AgentCardViewData {
  id: string;
  name: string;
  roleTitle?: string;
  roleGoal?: string;
  icon?: string;
  color?: string;
  category?: AgentCategory;
  status: 'online' | 'offline' | 'busy';
}

// 编辑表单数据
export interface AgentFormData {
  name: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  icon?: string;
  color?: string;
  category?: AgentCategory;
  skills?: string[];
  tools?: string[];
  mcpServers?: string[];
  identityMode?: 'basic' | 'roleplay' | 'professional';
  memoryMode?: 'short-term' | 'long-term' | 'hybrid';
}

// 从 Employee 转换为 AgentCardViewData
export function employeeToAgentCardView(employee: Employee): AgentCardViewData {
  return {
    id: employee.id,
    name: employee.name,
    roleTitle: employee.roleTitle,
    roleGoal: employee.roleGoal,
    icon: employee.icon,
    color: employee.color,
    category: (employee.category as AgentCategory) || 'general',
    status: 'online', // TODO: 根据实际状态确定
  };
}

// 从 AgentFormData 转换为创建/更新输入
export function agentFormDataToInput(data: AgentFormData) {
  return {
    name: data.name,
    roleTitle: data.roleTitle,
    roleGoal: data.roleGoal,
    roleBackstory: data.roleBackstory,
    icon: data.icon,
    color: data.color,
    category: data.category,
    skills: data.skills,
    tools: data.tools,
    mcpServers: data.mcpServers,
    identityMode: data.identityMode,
    memoryMode: data.memoryMode,
  };
}