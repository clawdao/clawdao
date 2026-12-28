/**
 * EmployeeTemplateRow —— 员工模板的「列表视图」紧凑行
 *
 * 与 `EmployeeTemplateCard` 同一份数据、同一组动作（使用 / 编辑 / 隐藏），
 * 只把布局压成单行，便于一屏浏览更多模板。
 */

import React from 'react';
import { PencilIcon, EyeSlashIcon, PlusIcon } from '@heroicons/react/24/outline';
import type { AgentPreset } from '@clawdao/shared-types';

export interface EmployeeTemplateRowProps {
  preset: AgentPreset;
  categoryLabel: string;
  onOpen: (preset: AgentPreset) => void;
  onUse: (preset: AgentPreset) => void;
  onEdit: (preset: AgentPreset) => void;
  onHide: (preset: AgentPreset) => void;
}

export const EmployeeTemplateRow: React.FC<EmployeeTemplateRowProps> = ({
  preset,
  categoryLabel,
  onOpen,
  onUse,
  onEdit,
  onHide,
}) => {
  const isBuiltIn = !!preset.isBuiltIn;

  return (
    <div
      data-testid="employee-template-row"
      data-preset-id={preset.id}
      onClick={() => onOpen(preset)}
      className="flex items-center gap-3 px-3 py-2 rounded-lg border border-claude-border bg-claude-surface hover:border-claude-accent/50 cursor-pointer transition-colors"
    >
      <span
        aria-hidden="true"
        className="w-8 h-8 rounded-lg flex items-center justify-center text-lg shrink-0"
        style={{ backgroundColor: `${preset.color || '#3B82F6'}15` }}
      >
        {preset.icon || '👤'}
      </span>
      <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
        <span className="text-sm font-medium text-claude-text truncate">{preset.name}</span>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
          {categoryLabel}
        </span>
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded ${
            isBuiltIn
              ? 'bg-green-500/10 text-green-600'
              : 'bg-claude-accent/10 text-claude-accent'
          }`}
        >
          {isBuiltIn ? '内置' : '我创建的'}
        </span>
        {preset.roleTitle && (
          <span className="text-xs text-claude-textSecondary truncate hidden md:inline">
            {preset.roleTitle}
          </span>
        )}
      </div>
      <div className="shrink-0 flex items-center gap-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onUse(preset);
          }}
          className="flex items-center gap-1 px-2 py-1 bg-claude-accent text-white rounded-md text-xs font-medium hover:bg-claude-accent/90 transition-colors"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          使用
        </button>
        <button
          type="button"
          aria-label={`编辑 ${preset.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onEdit(preset);
          }}
          className="p-1 rounded text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
        >
          <PencilIcon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label={`隐藏 ${preset.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onHide(preset);
          }}
          className="p-1 rounded text-claude-textSecondary hover:text-red-500 transition-colors"
        >
          <EyeSlashIcon className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export default EmployeeTemplateRow;
