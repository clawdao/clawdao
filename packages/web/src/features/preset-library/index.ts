/**
 * preset-library/index.ts — v1.0.34 收敛后只承载组织模板（Template）
 *
 * 历史：原 barrel 还 export AgentPreset 类型 + PresetLibraryPanel 等组件。
 * v1.0.34 把 AgentPreset 数据迁到 agentPreset.slice，PresetLibraryPanel 等
 * 组件仍保留在此目录（用 shared-types AgentPreset），但不再 export AgentPreset
 * 类型（用 `@clawdao/shared-types` 直接 import）。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

export * from './types';
export * from './constants';
export {
  fetchTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  selectAllTemplates,
  selectTemplateById,
} from './store/presetLibrarySlice';
export { PresetLibraryPanel } from './components/PresetLibraryPanel';
export { PresetDdnHubLauncher } from './components/PresetDdnHubLauncher';
