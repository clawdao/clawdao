/**
 * SkillRow —— 技能列表的一行
 *
 * ⭐ v1.0.37 / plan 162：技能页重写后的列表行。
 *   「全部 / 我创建的 / 已安装的」三个列表**共用这一行** ⇒ 只有一份列表 UI。
 */

import React from 'react';
import { PencilSquareIcon, TrashIcon, WrenchIcon } from '@heroicons/react/24/outline';
import type { Skill } from '../../../../services/skills/skills';

export interface SkillRowProps {
  skill: Skill;
  /** 启用 / 禁用 */
  onToggleEnabled?: (skill: Skill) => void;
  /** 编辑（仅用户技能） */
  onEdit?: (skill: Skill) => void;
  /** 删除（仅用户技能） */
  onDelete?: (skill: Skill) => void;
  /** 右侧动作按钮（如「编辑」「发布」） */
  actions?: string[];
  onAction?: (action: string, skill: Skill) => void;
}

export const SkillRow: React.FC<SkillRowProps> = ({
  skill,
  onToggleEnabled,
  onEdit,
  onDelete,
  actions,
  onAction,
}) => {
  const isUser = isUserCreatedSkill(skill);

  return (
    <div
      data-testid="skill-row"
      data-skill-id={skill.id}
      className="group w-full flex items-start gap-3 px-3 py-2.5 text-left hover:bg-claude-surfaceInset transition-colors rounded-lg"
    >
      <WrenchIcon className="w-5 h-5 text-claude-accent shrink-0 mt-0.5" />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-claude-text truncate">{skill.name}</span>
          {skill.isOfficial && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600">官方</span>
          )}
          {skill.isBuiltIn && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-600">内置</span>
          )}
          {isUser && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent">
              我创建的
            </span>
          )}
        </div>
        {skill.description && (
          <p className="text-xs text-claude-textSecondary mt-1 line-clamp-2">{skill.description}</p>
        )}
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
      </div>

      {actions && actions.length > 0 && (
        <div className="flex items-center gap-1 shrink-0">
          {actions.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => onAction?.(a, skill)}
              className="px-2 py-1 rounded text-xs font-medium bg-claude-surfaceInset border border-claude-border text-claude-text hover:bg-claude-surfaceMuted transition-colors"
            >
              {a}
            </button>
          ))}
        </div>
      )}

      {onToggleEnabled && (
        <label className="relative inline-flex items-center cursor-pointer mt-1 shrink-0">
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

      {onEdit && (
        <button
          type="button"
          aria-label={`编辑 ${skill.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onEdit(skill);
          }}
          className="p-1 rounded text-claude-textSecondary hover:text-claude-accent hover:bg-claude-surfaceInset transition-colors shrink-0"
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
          className="p-1 rounded text-claude-textSecondary hover:text-red-500 hover:bg-claude-surfaceInset transition-colors shrink-0"
          title="删除该技能"
        >
          <TrashIcon className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};

/**
 * 「我创建的」判定 —— 用户自建 / 导入（`~/.clawdao/skills/`）的技能。
 *
 * ⭐ 不能拿 `!isOfficial && !isBuiltIn` 推断：`src/skills/` 扫描出的 97 条
 *   仓库自带技能同样是双 false，且 id 带 `clawdao/skills@` 命名空间 ⇒
 *   会被误送进 `read_user_skill` 触发 400。
 *   唯一真值是 `skillService.mergeUserSkills` 打上的 `isUserCreated`。
 */
export function isUserCreatedSkill(skill: Skill): boolean {
  return skill.isUserCreated === true;
}

/** 供别处复用的「已安装」判定。 */
export function isInstalledSkill(skill: Skill): boolean {
  return skill.enabled;
}

export default SkillRow;
