/**
 * `features/task-center/components/ManagedExecutionHistory.tsx`
 * —— ⭐ **承接单的执行历史**（2026-12-11）。
 *
 * ## 为什么单独一个薄组件
 *
 * 定时任务的历史走 `loadTaskExecutions` thunk → Redux `taskCenter.executions[taskId]`
 * （`ExecutionHistoryPanel` 的自管模式）。承接单的真源在 **sidecar**（`managed_issue_executions`
 * 表，一行一次执行），不经过 Redux ⇒ 用 `ExecutionHistoryPanel` 的**受控模式**喂数据：
 * 面板本身的渲染（状态徽章 / 耗时 / 「查看会话」）**完全复用**，不造第二套 UI。
 *
 * ## 数据形状
 *
 * sidecar 的 `managed_issue_list_executions` 与 `scheduled_task_list_executions`
 * **同形状**（`id / taskId / status / startedAt / finishedAt / durationSeconds /
 * error / sessionKey`）⇒ 「查看会话」与定时任务走同一条链路（每次执行一个会话）。
 *
 * @module features/task-center/components/ManagedExecutionHistory
 */
import React, { useCallback, useEffect, useState } from 'react';

import { invoke } from '../../../services/tauri';
import { ExecutionHistoryPanel } from './ExecutionHistoryPanel';
import type { TaskExecution } from '../taskCenter.thunks';

export interface ManagedExecutionHistoryProps {
  /** 承接单编号（`CL-x`）。 */
  publicNo: string;
  /** 最多取几条（默认 20）。 */
  limit?: number;
}

export const ManagedExecutionHistory: React.FC<ManagedExecutionHistoryProps> = ({
  publicNo,
  limit = 20,
}) => {
  const [rows, setRows] = useState<TaskExecution[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<{ publicNo?: string; executions?: TaskExecution[] }>(
        'managed_issue_list_executions',
        { publicNo, limit },
      );
      setRows(Array.isArray(result?.executions) ? result.executions : []);
    } catch (err: unknown) {
      setRows([]);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [publicNo, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div data-testid="managed-execution-history">
      <ExecutionHistoryPanel
        taskId={publicNo}
        executions={rows}
        loading={loading}
        error={error}
      />
    </div>
  );
};

export default ManagedExecutionHistory;
