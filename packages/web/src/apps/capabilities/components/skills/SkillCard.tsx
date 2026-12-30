/**
 * SkillCard —— 技能页的「卡片视图」
 *
 * 与 `SkillRow` 同一份数据、同一组动作（启用 / 编辑 / 删除），
 * 卡片形态便于一屏扫过技能的定位与来源。
 */

import React from 'react';
import { PencilSquareIcon, TrashIcon, WrenchIcon } from '@heroicons/react/24/outline';
import type { Skill } from '../../../../services/skills/skills';
import { isUserCreatedSkill } from './SkillRow';

export interface SkillCardProps {
  skill: Skill;
  onToggleEnabled?: (skill: Skill) => void;
  onEdit?: (skill: Skill) => void;
  onDelete?: (skill: Skill) => void;
}

export const SkillCard: React.FC<SkillCardProps> = ({
  skill,
  onToggleEnabled,
  onEdit,
  onDelete,
}) => {
  const isUser = isUserCreatedSkill(skill);

  return (
    <div
      data-testid="skill-card"
      data-skill-id={skill.id}
      className="p-4 rounded-lg border border-claude-border bg-claude-surface hover:border-claude-accent/50 transition-colors flex flex-col"
    >
      <div className="flex items-start gap-3">
        <span className="w-9 h-9 rounded-lg flex items-center justify-center bg-claude-accent/10 shrink-0">
          <WrenchIcon className="w-5 h-5 text-claude-accent" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-claude-text truncate">{skill.name}</span>
            {skill.isOfficial && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600">
                官方
              </span>
            )}
            {skill.isBuiltIn && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-600">
                内置
              </span>
            )}
            {isUser && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent">
                我创建的
              </span>
            )}
          </div>
          <p className="text-xs text-claude-textSecondary mt-1 line-clamp-2 flex-1">
            {skill.description}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 mt-2 flex-wrap">
        {skill.category && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
            {skill.category}
          </span>
        )}
        {skill.version && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
            v{skill.version}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 mt-3 pt-3 border-t border-claude-border/60">
        {onToggleEnabled && (
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              aria-label={`启用 ${skill.name}`}
              checked={skill.enabled}
              onChange={(e) => {
                e.stopPropagation();
                onToggleEnabled(skill);
              }}
              className="sr-only peer"
            />
            <div
              className={`w-9 h-5 rounded-full peer transition-colors ${
                skill.enabled ? 'bg-claude-accent' : 'bg-claude-border'
              }`}
            >
              <div
                className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                  skill.enabled ? 'translate-x-4' : ''
                }`}
              />
            </div>
          </label>
        )}
        <span className="text-[10px] text-claude-textSecondary mr-auto">
          {skill.enabled ? '已启用' : '未启用'}
        </span>
        {onEdit && (
          <button
            type="button"
            aria-label={`编辑 ${skill.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(skill);
            }}
            className="p-1 rounded text-claude-textSecondary hover:text-claude-accent hover:bg-claude-surfaceInset transition-colors"
            title="编辑该技能"
          >
            <PencilSquareIcon className="w-4 h-4" />
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            aria-label={`删除 ${skill.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(skill);
            }}
            className="p-1 rounded text-claude-textSecondary hover:text-red-500 hover:bg-claude-surfaceInset transition-colors"
            title="删除该技能"
          >
            <TrashIcon className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};

export default SkillCard;
