/**
 * preset-library/types.ts — v1.0.34 收敛后只保留组织模板（Template）
 *
 * 历史：原文件还包含 AgentPreset/Capability/Skill 的简化版定义。v1.0.34
 * 把 AgentPreset 数据来源统一到 shared-types + agentPreset.slice，preset-library
 * 目录收敛为仅承载「组织模板」数据（OrgManagerPanel 用）。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

export interface OrgNodeExport {
  id: string;
  agentId?: string;
  role: string;
  position: { x: number; y: number };
  data?: Record<string, unknown>;
}

export interface OrgEdgeExport {
  id: string;
  source: string;
  target: string;
  type: string;
  label?: string;
}

export interface Template {
  id: string;
  name: string;
  description?: string;
  type: 'agent' | 'organization' | 'mixed';
  sourcePresetId?: string;
  sourceAgentId?: string;
  configuration: Record<string, unknown>;
  isBuiltIn: boolean;
  tags: string[];
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTemplateInput {
  name: string;
  description?: string;
  type: Template['type'];
  sourcePresetId?: string;
  sourceAgentId?: string;
  configuration: Record<string, unknown>;
  tags?: string[];
}

export interface UpdateTemplateInput {
  id: string;
  updates: Partial<Omit<Template, 'id' | 'createdAt'>>;
}
