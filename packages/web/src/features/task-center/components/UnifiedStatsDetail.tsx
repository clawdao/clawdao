/**
 * `features/task-center/components/UnifiedStatsDetail.tsx` —— 统计详情（按状态 / 按触发方式 / 按执行人）
 *
 * 从 `TaskCenterPanel.tsx` 拆出（plan 201：面板新增类别卡片行后控制单文件长度 ≤ 800 行）。
 * 行为与 testid（`task-center-stats-detail`）保持不变；数据仍来自 `selectTaskStats`。
 *
 * @module features/task-center/components/UnifiedStatsDetail
 */
import React from 'react';
import { CANONICAL_STATUS_LABEL, STATUS_ORDER } from '../unifiedTask';

export interface UnifiedStatsDetailProps {
  byStatus: Record<string, number>;
  byKind: Record<string, number>;
  byAssignee: Array<{ assigneeId: string; count: number }>;
  managedCount: number;
}

export function UnifiedStatsDetail({
  byStatus,
  byKind,
  byAssignee,
  managedCount,
}: UnifiedStatsDetailProps) {
  const statusEntries = Object.keys(byStatus)
    .filter(key => (byStatus[key] ?? 0) > 0)
    .sort(
      (a, b) =>
        (STATUS_ORDER[a as keyof typeof STATUS_ORDER] ?? 99) -
        (STATUS_ORDER[b as keyof typeof STATUS_ORDER] ?? 99),
    );
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3" data-testid="task-center-stats-detail">
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按状态</h4>
        {statusEntries.length === 0 ? (
          <p className="text-[11.5px] text-claude-textSecondary">暂无</p>
        ) : (
          <ul className="space-y-1">
            {statusEntries.map(key => (
              <li key={key} className="flex items-center justify-between text-[11.5px]">
                <span className="text-claude-textSecondary">
                  {CANONICAL_STATUS_LABEL[key as keyof typeof CANONICAL_STATUS_LABEL] ?? key}
                </span>
                <b className="text-claude-text tabular-nums">{byStatus[key]}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按触发方式</h4>
        <ul className="space-y-1">
          {(
            [
              ['instant', '立即执行'],
              ['once', '一次性'],
              ['interval', '间隔'],
              ['cron', '循环'],
            ] as const
          ).map(([key, label]) => (
            <li key={key} className="flex items-center justify-between text-[11.5px]">
              <span className="text-claude-textSecondary">{label}</span>
              <b className="text-claude-text tabular-nums">{byKind[key] ?? 0}</b>
            </li>
          ))}
        </ul>
        {managedCount > 0 ? (
          <p className="mt-2 text-[10.5px] text-claude-textTertiary">
            其中托管承接单 {managedCount} 条（执行器在本机常驻进程，不是定时任务）
          </p>
        ) : null}
      </div>
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按执行人</h4>
        {byAssignee.length === 0 ? (
          <p className="text-[11.5px] text-claude-textSecondary">暂无</p>
        ) : (
          <ul className="space-y-1">
            {byAssignee.map(entry => (
              <li key={entry.assigneeId} className="flex items-center justify-between text-[11.5px]">
                <span className="text-claude-textSecondary truncate">{entry.assigneeId}</span>
                <b className="text-claude-text tabular-nums">{entry.count}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default UnifiedStatsDetail;
