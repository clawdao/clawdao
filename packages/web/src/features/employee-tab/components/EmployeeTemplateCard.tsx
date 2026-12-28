/**
 * EmployeeTemplateCard —— 员工模板卡片
 *
 * ⭐ v1.0.37 / plan 162 D5：员工页改成**卡片列表**（新组件，
 *   不复用 `EmployeeTemplatePanel`），且**默认不选中任何模板**。
 *
 * 卡片本体是「点开看详情」的入口；按钮（使用 / 编辑 / 隐藏）是独立动作。
 */

import React from 'react';
import { PencilIcon, EyeSlashIcon, PlusIcon } from '@heroicons/react/24/outline';
import type { AgentPreset } from '@clawdao/shared-types';

export interface EmployeeTemplateCardProps {
  preset: AgentPreset;
  /** 分类中文名 */
  categoryLabel: string;
  /** 点卡片本体 ⇒ 打开详情弹窗（plan 162 D5：点开才弹，不默认选中） */
  onOpen: (preset: AgentPreset) => void;
  /** 使用此模板 ⇒ 依据它建员工 */
  onUse: (preset: AgentPreset) => void;
  /** 编辑模板 */
  onEdit: (preset: AgentPreset) => void;
  /** 隐藏（删除）模板 */
  onHide: (preset: AgentPreset) => void;
}

/** 技能 / 工具的展示名（类型上可能是字符串或对象） */
function itemName(x: unknown): string {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object' && 'name' in x) {
    const n = (x as { name?: unknown }).name;
    return typeof n === 'string' ? n : String(x);
  }
  return String(x);
}

export const EmployeeTemplateCard: React.FC<EmployeeTemplateCardProps> = ({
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
      data-testid="employee-template-card"
      data-preset-id={preset.id}
      onClick={() => onOpen(preset)}
      className="p-4 rounded-lg border border-claude-border bg-claude-surface hover:border-claude-accent/50 cursor-pointer transition-colors flex flex-col"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0"
          style={{ backgroundColor: `${preset.color || '#3B82F6'}15` }}
        >
          {preset.icon || '👤'}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-claude-text truncate">{preset.name}</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
              {categoryLabel}
            </span>
            <span
              data-testid="employee-template-origin"
              className={`text-[10px] px-1.5 py-0.5 rounded ${
                isBuiltIn
                  ? 'bg-green-500/10 text-green-600'
                  : 'bg-claude-accent/10 text-claude-accent'
              }`}
            >
              {isBuiltIn ? '内置' : '我创建的'}
            </span>
          </div>
          {preset.roleTitle && (
            <div className="text-xs text-claude-textSecondary mt-0.5 truncate">{preset.roleTitle}</div>
          )}
        </div>
      </div>

      <p className="text-xs text-claude-textSecondary mt-2 line-clamp-2 flex-1">{preset.description}</p>

      <div className="flex flex-wrap gap-1.5 mt-2">
        {(preset.tools ?? []).slice(0, 4).map((tool) => (
          <span
            key={`t-${itemName(tool)}`}
            className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/5 border border-claude-accent/20 text-claude-accent"
          >
            {itemName(tool)}
          </span>
        ))}
        {(preset.skills ?? []).slice(0, 3).map((skill) => (
          <span
            key={`s-${itemName(skill)}`}
            className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary"
          >
            {itemName(skill)}
          </span>
        ))}
      </div>

      <div className="flex items-center gap-1.5 mt-3 pt-3 border-t border-claude-border/60">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onUse(preset);
          }}
          className="flex items-center gap-1 px-2.5 py-1 bg-claude-accent text-white rounded-md text-xs font-medium hover:bg-claude-accent/90 transition-colors"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          使用此模板
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(preset);
          }}
          className="flex items-center gap-1 px-2.5 py-1 bg-claude-surfaceInset border border-claude-border rounded-md text-xs text-claude-text hover:bg-claude-surfaceMuted transition-colors"
        >
          <PencilIcon className="w-3.5 h-3.5" />
          编辑
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onHide(preset);
          }}
          className="flex items-center gap-1 px-2.5 py-1 bg-claude-surfaceInset border border-claude-border rounded-md text-xs text-claude-textSecondary hover:text-red-500 transition-colors"
        >
          <EyeSlashIcon className="w-3.5 h-3.5" />
          隐藏
        </button>
      </div>
    </div>
  );
};

export default EmployeeTemplateCard;
