/**
 * constants.ts — v1.0.34 收敛后只承载 AgentPresetCategory 字典
 *
 * 历史：原文件还有 EXPORT_FILE_VERSION、SHEET_WIDTH 等 v1.0.23 之前的
 * 旧 exportAgentConfig 协议字段。v1.0.34 删除 — preset YAML 共享由
 * publish.ts/install.ts（Plan 051）接管，preset 库纯内存 CRUD 不再
 * 走 JSON 中转。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

import type { AgentPresetCategory } from '@clawdao/shared-types';

export const PRESET_CATEGORIES: { value: AgentPresetCategory | 'all'; labelKey: string }[] = [
  { value: 'all', labelKey: 'presetLibrary.filter.all' },
  { value: 'management', labelKey: 'presetLibrary.filter.management' },
  { value: 'development', labelKey: 'presetLibrary.filter.development' },
  { value: 'design', labelKey: 'presetLibrary.filter.design' },
  { value: 'operations', labelKey: 'presetLibrary.filter.operations' },
  { value: 'marketing', labelKey: 'presetLibrary.filter.marketing' },
  { value: 'support', labelKey: 'presetLibrary.filter.support' },
  { value: 'research', labelKey: 'presetLibrary.filter.research' },
  { value: 'custom', labelKey: 'presetLibrary.filter.custom' },
];

export const DEFAULT_PRESET_ICON = '🤖';
export const DEFAULT_PRESET_COLOR = '#6366F1';
