/**
 * PublishAiPanel —— 「🤖 让 AI 帮我发布」面板（内置技能 publish-to-market）
 *
 * 只展示 AI 对**源文件**的补丁 diff 与两个确认动作：
 *   · 写回源文件并重新解析（只改源文件，不发任何请求）
 *   · 写回、重解析并提交审核（重新解析通过后才走 create → submit）
 * 不能补的项（缺 url / projectUuid / 本机知识库）只展示、不生成值；定价不由 AI 改动。
 */

import React from 'react';
import type { PublishPatch } from '../../../services/marketplace/publishWriteBack';
import { PUBLISH_AI_SKILL_ID } from '../../../services/marketplace/publishAi';

export interface PublishAiPanelProps {
  patch: PublishPatch | null;
  busy: boolean;
  note: string | null;
  onClose: () => void;
  onApply: () => void;
  onApplyAndSubmit: () => void;
}

export const PublishAiPanel: React.FC<PublishAiPanelProps> = ({
  patch,
  busy,
  note,
  onClose,
  onApply,
  onApplyAndSubmit,
}) => {
  const lines = patch?.lines ?? [];
  const unsolved = patch?.unsolved ?? [];
  const canApply = !!patch && lines.length > 0 && !busy;
  const canApplyAndSubmit = canApply && unsolved.length === 0;

  return (
    <div
      data-testid="publish-ai-panel"
      className="rounded-lg border border-claude-accent/40 bg-claude-accent/5 p-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-claude-text">
          🤖 AI 发布助手 <span className="text-[11px] text-claude-textSecondary">（内置技能 {PUBLISH_AI_SKILL_ID}）</span>
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭 AI 面板"
          className="text-xs text-claude-textSecondary hover:text-claude-text"
        >
          ✕
        </button>
      </div>

      {busy && !patch && (
        <p data-testid="publish-ai-busy" className="text-xs text-claude-textSecondary">
          正在读取源文件、校验字段并起草补丁…
        </p>
      )}

      {patch && (
        <>
          {patch.note && (
            <p data-testid="publish-ai-note" className="text-xs text-claude-textSecondary">
              {patch.note}
            </p>
          )}

          {lines.length > 0 && (
            <div data-testid="publish-ai-diff" className="space-y-1.5">
              <p className="text-[11px] text-claude-textSecondary">
                源文件补丁（{patch.sourceFile}）—— 确认后写回：
              </p>
              {lines.map((line) => (
                <div
                  key={line.key}
                  data-testid="publish-ai-diff-line"
                  data-key={line.key}
                  className="rounded bg-claude-bg border border-claude-border px-2 py-1.5 text-[11px] font-mono"
                >
                  <div className="text-red-600 break-all">- {line.key}: {line.before || '（源文件里没有）'}</div>
                  <div className="text-green-700 break-all">+ {line.key}: {line.after}</div>
                  <div className="text-claude-textSecondary font-sans mt-0.5">{line.label}</div>
                </div>
              ))}
            </div>
          )}

          {unsolved.length > 0 && (
            <div data-testid="publish-ai-unsolved" className="rounded bg-amber-50 border border-amber-200 px-2 py-1.5">
              <p className="text-[11px] text-amber-800 font-medium">AI 不能编造的项（只提示，不生成值）：</p>
              {unsolved.map((u) => (
                <p key={u} className="text-[11px] text-amber-800 mt-0.5">- {u}</p>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              data-testid="publish-ai-apply"
              disabled={!canApply}
              onClick={onApply}
              className="px-2.5 py-1 rounded-md border border-claude-border bg-claude-surface text-xs text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
            >
              写回源文件并重新解析
            </button>
            <button
              type="button"
              data-testid="publish-ai-apply-submit"
              disabled={!canApplyAndSubmit}
              onClick={onApplyAndSubmit}
              className="px-2.5 py-1 rounded-md bg-claude-accent text-white text-xs hover:bg-claude-accent/90 disabled:opacity-50"
            >
              写回、重解析并提交审核
            </button>
          </div>
          <p className="text-[11px] text-claude-textSecondary">
            定价不会被 AI 改动，仍以「发布设置」里你填的为准；写回后仍走同一套解析与平台审核。
          </p>
        </>
      )}

      {note && (
        <p data-testid="publish-ai-status" className="text-xs text-claude-text">
          {note}
        </p>
      )}
    </div>
  );
};

export default PublishAiPanel;
