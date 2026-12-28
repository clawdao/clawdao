/**
 * UseTemplateConfirmModal —— 「使用此模板」的创建前确认框
 *
 * ⭐ 用户 2026-11-29 批注：点「使用此模板」不要直接建员工，要弹框让用户
 *   **改员工名字 + 确认是否可委派**；其他默认字段（职位 / 目标 / 背景 /
 *   技能 / 预设 System Prompt）默认折叠，展开可见但通常不用改。
 *
 * 确认时把用户改过的字段作为 overrides 交给 `presetToEmployeeInput`，
 * 由那个**唯一映射**完成模板→员工的转换（本组件不重复实现映射）。
 */

import React, { useState } from 'react';
import type { AgentPreset } from '@clawdao/shared-types';

export interface UseTemplateConfirmResult {
  name: string;
  canDelegate: boolean;
  title?: string;
  roleGoal?: string;
  systemPrompt?: string;
}

export interface UseTemplateConfirmModalProps {
  preset: AgentPreset;
  onConfirm: (result: UseTemplateConfirmResult) => void;
  onClose: () => void;
}

const itemName = (x: unknown): string => {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object' && 'name' in x) {
    const n = (x as { name?: unknown }).name;
    return typeof n === 'string' ? n : String(x);
  }
  return String(x);
};

export const UseTemplateConfirmModal: React.FC<UseTemplateConfirmModalProps> = ({
  preset,
  onConfirm,
  onClose,
}) => {
  const [name, setName] = useState(preset.name);
  const [canDelegate, setCanDelegate] = useState(preset.defaultCanDelegate ?? false);
  const [title, setTitle] = useState(preset.roleTitle ?? '');
  const [roleGoal, setRoleGoal] = useState(preset.roleGoal ?? '');
  const [systemPrompt, setSystemPrompt] = useState(preset.systemPrompt ?? '');
  const [showMore, setShowMore] = useState(false);

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onConfirm({
      name: trimmed,
      canDelegate,
      title: title.trim() || undefined,
      roleGoal: roleGoal.trim() || undefined,
      systemPrompt: systemPrompt.trim() || undefined,
    });
  };

  const skills = (preset.skills ?? []).map(itemName);
  const tools = (preset.tools ?? []).map(itemName);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-label="关闭" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="使用模板创建员工"
        data-testid="use-template-confirm"
        className="relative w-[560px] max-w-[94vw] max-h-[88vh] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <h2 className="text-base font-semibold text-claude-text">
            使用模板「{preset.name}」创建员工
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <div>
            <label htmlFor="use-template-name" className="block text-xs font-medium text-claude-text mb-1">
              员工名字 <span className="text-red-500">*</span>
            </label>
            <input
              id="use-template-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent"
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-claude-text cursor-pointer">
            <input
              type="checkbox"
              aria-label="可委派"
              checked={canDelegate}
              onChange={(e) => setCanDelegate(e.target.checked)}
              className="w-4 h-4 accent-claude-accent"
            />
            可委派（允许 CEO 把任务派给这名员工）
          </label>

          <button
            type="button"
            onClick={() => setShowMore((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-medium text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            <span>{showMore ? '▾' : '▸'}</span>
            其他默认字段（一般无需修改）
          </button>

          {showMore && (
            <div className="space-y-3 pl-4 border-l-2 border-claude-border">
              <div>
                <label htmlFor="use-template-title" className="block text-xs text-claude-textSecondary mb-1">
                  职位
                </label>
                <input
                  id="use-template-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent"
                />
              </div>
              <div>
                <label htmlFor="use-template-goal" className="block text-xs text-claude-textSecondary mb-1">
                  目标
                </label>
                <input
                  id="use-template-goal"
                  type="text"
                  value={roleGoal}
                  onChange={(e) => setRoleGoal(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent"
                />
              </div>
              <div>
                <div className="text-xs text-claude-textSecondary mb-1">能力与技能</div>
                <div className="flex flex-wrap gap-1.5">
                  {[...skills, ...tools].map((s) => (
                    <span
                      key={s}
                      className="text-[11px] px-2 py-0.5 rounded bg-claude-surfaceInset text-claude-text"
                    >
                      {s}
                    </span>
                  ))}
                  {skills.length + tools.length === 0 && (
                    <span className="text-xs text-claude-textSecondary">暂无</span>
                  )}
                </div>
              </div>
              <div>
                <label htmlFor="use-template-prompt" className="block text-xs text-claude-textSecondary mb-1">
                  预设 System Prompt
                </label>
                <textarea
                  id="use-template-prompt"
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  rows={5}
                  className="w-full px-3 py-2 text-xs font-mono bg-claude-surfaceInset border border-claude-border rounded-md focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-claude-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium rounded-md text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!name.trim()}
            className="px-4 py-1.5 text-xs font-medium rounded-md bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-50"
          >
            确认创建
          </button>
        </div>
      </div>
    </div>
  );
};

export default UseTemplateConfirmModal;
