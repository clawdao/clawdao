/**
 * EmployeeTemplateDetailModal —— 员工模板详情弹窗
 *
 * ⭐ v1.0.37 / plan 162 D5：员工页是卡片列表，**点卡片才弹详情**，
 *   页面默认**不选中任何模板**（旧面板默认选中「夏至」，语义不明）。
 *
 * 字段全部来自 `AgentPreset` 真源：职位 / 目标 / 背景 / 能力与技能 / 预设 System Prompt。
 */

import React, { useEffect, useState } from 'react';
import { PlusIcon, PencilIcon, EyeSlashIcon, DocumentTextIcon } from '@heroicons/react/24/outline';
import type { AgentPreset } from '@clawdao/shared-types';

export interface EmployeeTemplateDetailModalProps {
  preset: AgentPreset | null;
  categoryLabel: string;
  onClose: () => void;
  onUse: (preset: AgentPreset) => void;
  onEdit: (preset: AgentPreset) => void;
  onHide: (preset: AgentPreset) => void;
}

function itemName(x: unknown): string {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object' && 'name' in x) {
    const n = (x as { name?: unknown }).name;
    return typeof n === 'string' ? n : String(x);
  }
  return String(x);
}

export const EmployeeTemplateDetailModal: React.FC<EmployeeTemplateDetailModalProps> = ({
  preset,
  categoryLabel,
  onClose,
  onUse,
  onEdit,
  onHide,
}) => {
  const [showPrompt, setShowPrompt] = useState(false);

  // 换模板时收起上一个展开的 prompt —— 否则会带着上一次的展开态。
  useEffect(() => {
    setShowPrompt(false);
  }, [preset?.id]);

  if (!preset) return null;

  const tools = (preset.tools ?? []).map(itemName);
  const skills = (preset.skills ?? []).map(itemName);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-label="关闭" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${preset.name} 模板详情`}
        data-testid="employee-template-detail"
        className="relative w-[680px] max-w-[94vw] max-h-[88vh] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-start gap-4 px-5 py-4 border-b border-claude-border">
          <span
            aria-hidden="true"
            className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl shrink-0"
            style={{ backgroundColor: `${preset.color || '#3B82F6'}15` }}
          >
            {preset.icon || '👤'}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-claude-text">{preset.name}</h2>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                {categoryLabel}
              </span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  preset.isBuiltIn
                    ? 'bg-green-500/10 text-green-600'
                    : 'bg-claude-accent/10 text-claude-accent'
                }`}
              >
                {preset.isBuiltIn ? '内置' : '我创建的'}
              </span>
            </div>
            <p className="text-xs text-claude-textSecondary mt-1">{preset.description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary shrink-0"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <dl className="grid grid-cols-[62px_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-xs text-claude-textSecondary font-medium pt-0.5">职位</dt>
            <dd className="m-0 text-claude-text">{preset.roleTitle || '—'}</dd>
            <dt className="text-xs text-claude-textSecondary font-medium pt-0.5">目标</dt>
            <dd className="m-0 text-claude-text">{preset.roleGoal || '—'}</dd>
            {preset.roleBackstory && (
              <>
                <dt className="text-xs text-claude-textSecondary font-medium pt-0.5">背景</dt>
                <dd className="m-0 text-claude-text">{preset.roleBackstory}</dd>
              </>
            )}
          </dl>

          <div>
            <div className="text-xs font-semibold text-claude-textSecondary mb-2">能力与技能</div>
            <div className="flex flex-wrap gap-1.5">
              {tools.map((t) => (
                <span
                  key={`t-${t}`}
                  className="text-[11px] px-2 py-0.5 rounded bg-claude-accent/5 border border-claude-accent/20 text-claude-accent"
                >
                  {t}
                </span>
              ))}
              {skills.map((s) => (
                <span
                  key={`s-${s}`}
                  className="text-[11px] px-2 py-0.5 rounded bg-claude-surfaceInset text-claude-text"
                >
                  {s}
                </span>
              ))}
              {tools.length === 0 && skills.length === 0 && (
                <span className="text-xs text-claude-textSecondary">暂无</span>
              )}
            </div>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowPrompt((v) => !v)}
              className="flex items-center gap-2 text-xs font-semibold text-claude-textSecondary hover:text-claude-text transition-colors"
            >
              <DocumentTextIcon className="w-4 h-4" />
              预设 System Prompt
              <span className="text-[10px] font-normal">{showPrompt ? '收起' : '展开'}</span>
            </button>
            {showPrompt && (
              <pre
                data-testid="employee-template-prompt"
                className="mt-2 p-3 bg-claude-surfaceInset rounded-lg border border-claude-border text-xs text-claude-text whitespace-pre-wrap font-mono max-h-56 overflow-auto"
              >
                {preset.systemPrompt || preset.roleBackstory || '暂无预设 System Prompt'}
              </pre>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 px-5 py-3 border-t border-claude-border">
          <button
            type="button"
            onClick={() => onUse(preset)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-xs font-medium hover:bg-claude-accent/90 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            使用此模板
          </button>
          <button
            type="button"
            onClick={() => onEdit(preset)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs text-claude-text hover:bg-claude-surfaceMuted transition-colors"
          >
            <PencilIcon className="w-3.5 h-3.5" />
            编辑
          </button>
          <button
            type="button"
            onClick={() => onHide(preset)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs text-claude-textSecondary hover:text-red-500 transition-colors"
          >
            <EyeSlashIcon className="w-3.5 h-3.5" />
            隐藏
          </button>
        </div>
      </div>
    </div>
  );
};

export default EmployeeTemplateDetailModal;
