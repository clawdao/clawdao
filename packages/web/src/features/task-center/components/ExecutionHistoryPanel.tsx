/**
 * `features/task-center/components/ExecutionHistoryPanel.tsx` —— **执行历史面板**
 * （v1.0.35 / plan 134）。
 *
 * ## 为什么抽成共享组件
 *
 * 取证（2026-11-19）：执行历史的 UI **早就写好了** —— 在 `TaskList.tsx` 里
 * （折叠按钮 + 列表）。但 `TaskList` **只被 `OrgTaskPanel`**（组织画布里的
 * 任务面板）使用；而**任务中心主视图**用的是 `UnifiedTaskList`
 * ⇒ **一行执行历史都没有** ⇒ 用户在任务中心看不到执行历史。
 *
 * ⚠️ **不能**把 `TaskList` 整个塞进 `UnifiedTaskList`：`TaskList` 是另一套列表
 *   （只列定义层、数据契约不同）⇒ 两套列表逻辑并存 = 违单一机制。
 * ⇒ 正确做法：把执行历史这一段**抽成共享组件**，两处都消费它
 *   ⇒ 一次实现，两处可见，不会出现两份。
 *
 * ## 能力
 *
 * 1. 展开时按需加载执行历史（`loadTaskExecutions`）—— 不预取所有任务的历史。
 * 2. 每条执行记录可**点开进入那次执行的员工会话**
 *    （⭐ plan 134：会话粒度 = **每次执行一个** ⇒ 点第 N 期看到的就是第 N 期）。
 *    ⚠️ 老记录没有 `session_key` ⇒ **不显示**这个按钮
 *       （显示一个点了没反应的东西 = 静默失败，比报错贵）。
 *
 * @module features/task-center/components/ExecutionHistoryPanel
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useAppDispatch, useAppSelector } from '../../../store/hooks';
import { emitTo } from '../../../services/tauri';
import { ensureSessionLoaded, switchActiveSession } from '../../../store/sessionSlice';
import { loadTaskExecutions, type TaskExecution } from '../taskCenter.thunks';

/** 最多显示几条执行记录。 */
const MAX_VISIBLE = 10;

/** 时间戳 → 本地可读时间（短格式）。 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface ExecutionHistoryPanelProps {
  /** 定时任务 id。 */
  taskId: string;
  /**
   * ⭐ **受控模式**：外部已加载好的执行记录。
   *
   * ⚠️ 传了它 ⇒ 组件**不自己加载**（数据与展开状态由宿主管）。
   *   `OrgTaskPanel` 走这条路（它本来就在维护 `expandedHistories`）。
   *   不传 ⇒ 自管模式（组件自己 `loadTaskExecutions`）⇒ `UnifiedTaskList` 走这条。
   */
  executions?: TaskExecution[];
  /** 受控模式下的加载中状态。 */
  loading?: boolean;
  /** 受控模式下的错误信息。 */
  error?: string | null;
  /**
   * 点「查看会话」的回调（**覆盖**默认行为）。
   *
   * 默认行为 = `ensureSessionLoaded` + 切到主窗口的会话视图。
   */
  onOpenSession?: (sessionKey: string, exec: TaskExecution) => void;
  /** 自管模式下，展开面板时是否自动加载（默认 true）。 */
  autoLoad?: boolean;
}

/**
 * 执行历史面板 —— 定时任务的历次执行记录。
 */
export const ExecutionHistoryPanel: React.FC<ExecutionHistoryPanelProps> = ({
  taskId,
  executions: controlledExecutions,
  loading: controlledLoading,
  error: controlledError,
  onOpenSession,
  autoLoad = true,
}) => {
  const dispatch = useAppDispatch();
  // ⚠️ 直接取 `executions[taskId]`（可能是 undefined）而**不用**
  //   `selectTaskExecutions(taskId)` —— 后者的 `?? []` 每次都新建数组
  //   ⇒ 新引用 ⇒ `useSyncExternalStore` 判定「变了」⇒ 触发 React #185 红线。
  const storeExecutions = useAppSelector((s) => s.taskCenter.executions[taskId]);
  const isControlled = controlledExecutions !== undefined;
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);

  useEffect(() => {
    if (!autoLoad || isControlled) return;
    let cancelled = false;
    setInternalLoading(true);
    setInternalError(null);
    dispatch(loadTaskExecutions({ taskId }))
      .unwrap()
      .catch((e: unknown) => {
        if (cancelled) return;
        setInternalError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setInternalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [autoLoad, dispatch, isControlled, taskId]);

  /**
   * ⭐ 打开那次执行的员工会话。
   *
   * ⚠️ **必须先 `ensureSessionLoaded`**：员工会话可能是 sidecar 建的，
   *   前端 Redux 里还没有这条记录 ⇒ 直接切会得到**空白面板**。
   */
  const handleOpenSession = useCallback(
    async (exec: TaskExecution) => {
      const key = exec.sessionKey;
      if (!key) return;
      if (onOpenSession) {
        onOpenSession(key, exec);
        return;
      }
      try {
        await dispatch(ensureSessionLoaded({ sessionKey: key })).unwrap();
      } catch (e) {
        console.warn('[ExecutionHistoryPanel] ensureSessionLoaded failed:', e);
      }
      dispatch(switchActiveSession(key));
      // 让主窗口切到「会话」视图（任务中心与主窗口同一个 webview 时也成立）。
      emitTo({ kind: 'WebviewWindow', label: 'main' }, 'session:activated', { sessionId: key }).catch(
        () => {},
      );
    },
    [dispatch, onOpenSession],
  );

  const rows = (controlledExecutions ?? storeExecutions ?? []).slice(0, MAX_VISIBLE);
  const loading = isControlled ? !!controlledLoading : internalLoading;
  const error = isControlled ? controlledError ?? null : internalError;

  return (
    <div className="space-y-1" data-testid="execution-history-panel">
      <div className="flex items-center gap-1 mb-1.5">
        <svg className="w-3 h-3 text-claude-textSecondary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        <span className="text-[10px] font-medium text-claude-textSecondary">执行历史</span>
        {loading && <span className="text-[10px] text-claude-textSecondary">加载中…</span>}
      </div>

      {error && (
        <div className="text-[10px] text-red-500">执行历史加载失败：{error}</div>
      )}

      {!error && rows.length === 0 && !loading && (
        <div className="text-[10px] text-claude-textSecondary">还没有执行记录</div>
      )}

      {rows.length > 0 && (
        <div className="space-y-1">
          {rows.map((exec) => (
            <div key={exec.id} className="flex items-center gap-2 text-[10px]" data-testid="execution-row">
              <span
                className={`px-1 py-0.5 rounded ${
                  exec.status === 'completed'
                    ? 'bg-green-50 text-green-600'
                    : exec.status === 'failed'
                      ? 'bg-red-50 text-red-600'
                      : exec.status === 'cancelled'
                        ? 'bg-gray-100 text-gray-500'
                        : 'bg-blue-50 text-blue-600'
                }`}
              >
                {exec.status === 'completed'
                  ? '成功'
                  : exec.status === 'failed'
                    ? '失败'
                    : exec.status === 'cancelled'
                      ? '已取消'
                      : '运行中'}
              </span>
              <span className="text-claude-textSecondary">{formatDateTime(exec.startedAt)}</span>
              {exec.durationSeconds != null && (
                <span className="text-claude-textSecondary">{exec.durationSeconds.toFixed(1)}s</span>
              )}
              {exec.error && (
                <span className="text-red-400 truncate max-w-[150px]" title={exec.error}>
                  {exec.error}
                </span>
              )}
              {/* ⭐ plan 134 —— 点开进**那次**执行的员工会话。
                  ⚠️ 老记录没有 session_key ⇒ 不显示按钮（静默失败比报错贵）。 */}
              {exec.sessionKey && (
                <button
                  type="button"
                  onClick={() => handleOpenSession(exec)}
                  className="ml-auto px-1.5 py-0.5 rounded text-[10px] text-claude-accent hover:bg-claude-accent/10"
                  title="打开这次执行的员工会话"
                  data-testid="execution-open-session"
                >
                  查看会话
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default ExecutionHistoryPanel;
