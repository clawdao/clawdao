/**
 * `features/task-center/components/TaskCategoryStats.tsx` —— 统计按类别分卡（plan 201 W5）
 *
 * 三张卡（队列作业 / 定时任务 / 托管承接单）各自展示：
 * 总数、运行中、等待/待触发、完成、失败。
 *
 * ⚠️ 所有数字都来自 `selectTaskStats` 的 `bySource`（**唯一**统计出口）——
 *   本组件不数数组、不推导。
 *
 * @module features/task-center/components/TaskCategoryStats
 */
import React from 'react';
import type { SourceStats, TaskStats } from '../taskStats';
import { TASK_SECTIONS } from '../taskCategory';
import { CANONICAL_STATUS_LABEL, type UnifiedSource } from '../unifiedTask';

const SOURCE_TONE: Record<UnifiedSource, { dot: string; value: string }> = {
  queue: { dot: 'bg-claude-blue', value: 'text-claude-blue' },
  scheduled: { dot: 'bg-claude-warning', value: 'text-claude-warning' },
  managed: { dot: 'bg-claude-purple', value: 'text-claude-purple' },
};

function StatRow({ label, value }: { label: string; value: number }) {
  return (
    <li className="flex items-center justify-between text-[11.5px]">
      <span className="text-claude-textSecondary">{label}</span>
      <b className="text-claude-text tabular-nums">{value}</b>
    </li>
  );
}

function CategoryStatCard({ source, stats }: { source: UnifiedSource; stats: SourceStats }) {
  const tone = SOURCE_TONE[source];
  const def = TASK_SECTIONS.find(entry => entry.source === source);
  const waiting = stats.byStatus.queued + stats.byStatus.scheduled + stats.byStatus.pending;
  return (
    <div
      className="rounded-lg border border-claude-border bg-claude-surface p-3"
      data-testid={`task-category-stat-${source}`}
      data-total={stats.total}
    >
      <div className="flex items-center gap-1.5 mb-2">
        <span className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
        <h4 className="text-[12px] font-medium text-claude-text">{def?.label ?? source}</h4>
        <b className={`ml-auto text-[15px] tabular-nums ${tone.value}`}>{stats.total}</b>
      </div>
      <p className="text-[10.5px] text-claude-textTertiary mb-2">{def?.description}</p>
      <ul className="space-y-1">
        <StatRow label={CANONICAL_STATUS_LABEL.running} value={stats.byStatus.running} />
        <StatRow label="排队 / 待触发" value={waiting} />
        <StatRow label={CANONICAL_STATUS_LABEL.verifying} value={stats.byStatus.verifying} />
        <StatRow label={CANONICAL_STATUS_LABEL.done} value={stats.byStatus.done} />
        <StatRow label={CANONICAL_STATUS_LABEL.failed} value={stats.byStatus.failed} />
      </ul>
    </div>
  );
}

export function TaskCategoryStats({ stats }: { stats: TaskStats }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3" data-testid="task-center-category-stats">
      {TASK_SECTIONS.map(def =>
        def.source ? (
          <CategoryStatCard key={def.key} source={def.source} stats={stats.bySource[def.source]} />
        ) : null,
      )}
    </div>
  );
}

export default TaskCategoryStats;
