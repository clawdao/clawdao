// Agent 管理面板导出
export * from './types';
export * from './constants';

// 组件导出
export { AgentCard } from './components/AgentCard';
export { AgentGrid } from './components/AgentGrid';
export { AgentEditorSheet } from './components/AgentEditorSheet';
export { CategoryFilter } from './components/CategoryFilter';
export { CategoryManager } from './components/CategoryManager';
export { IconPicker } from './components/IconPicker';
export { ColorPicker } from './components/ColorPicker';

// Hooks 导出
export { useAgentProfiles } from './hooks/useAgentProfiles';
export { useAgentCategories } from './hooks/useAgentCategories';

// 预设数据导入
//
// ⚠️ v1.0.33 / plan 052 D-3：文件已由 `agentPresets.ts` 改名为
// `employeeTemplates.ts` —— 统一到「模板」概念后，它不再是独立的
// 「agent preset」实体，叫旧名会强化「两套实体」的错误心智。
// 导出名 `agentPresets` 暂留，避免波及既有引用方（值一样，只是名字）。
export { default as agentPresets } from './data/employeeTemplates';

// 工具函数导出
export { employeeToAgentCardView } from './types';