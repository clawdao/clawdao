/**
 * SpaceTidyRunningBanner —— **在飞的整理**提示条（plan 166 §4.29）。
 *
 * ⭐ v1.0.38（用户 2026-12-08 拍板）：点「AI 整理 / 深度整理」不再直接开干，
 * 而是跳到整理员会话、把任务说明预填进输入框 ⇒ **用户可能一直不发**。
 * 那条 `running` 记录会一直占着，挡住下一次整理（最长到 1 小时陈旧回收），
 * ⇒ 必须给一个**取消入口**。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（面板 800 行硬阈值）；纯展示 + 一个回调。
 */

import React from 'react';

import type { SpaceAiRun } from '../../services/space/spaceAiOrganize';

interface Props {
  run: SpaceAiRun;
  busy: boolean;
  onCancel: (runId: string) => void;
}

const SpaceTidyRunningBanner: React.FC<Props> = ({ run, busy, onCancel }) => (
  <div
    className="mb-2 flex items-center gap-2 px-2 py-1.5 text-xs rounded bg-claude-surfaceInset"
    data-testid="tidy-running-banner"
  >
    <span className="text-claude-textSecondary">
      有一轮整理在飞（{run.trigger === 'deep' ? '深度整理' : 'AI 整理'} · 候选 {run.fileCount} 个
      {run.skippedCount > 0 ? `，另有 ${run.skippedCount} 个排队到下次` : ''}）。
      任务说明在「整理员」会话的输入框里，改完点发送。
    </span>
    <div className="flex-1" />
    <button
      onClick={() => onCancel(run.id)}
      disabled={busy}
      data-testid="tidy-cancel-run"
      className="px-2 py-0.5 rounded border border-claude-border text-claude-text hover:border-claude-accent disabled:opacity-40"
    >
      取消这轮
    </button>
  </div>
);

export default SpaceTidyRunningBanner;
