/**
 * v2.10 组织任务面板 — OrgTaskPanel
 * 仅显示当前组织下的定时任务，与全局任务中心严格区分。
 * 嵌入 OrgEditorCanvas 作为侧面板使用。
 */
// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { MagnifyingGlassIcon } from '@heroicons/react/24/solid';
import { listen } from '@/services/tauri';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectCurrentOrgId } from '../../store/slices/orgEditor.slice';
import {
  loadScheduledTasks, deleteScheduledTask, toggleScheduledTask,
  triggerTask, loadTaskExecutions,
} from './taskCenter.thunks';
import type { ScheduledTask, TaskExecution } from './taskCenter.thunks';
import {
  selectScheduledTasks,
  selectScheduledTasksLoading,
  selectTaskExecutions,
} from './taskCenter.slice';
import { TaskList } from './TaskList';
import { CreateTaskModal } from './CreateTaskModal';

interface OrgTaskPanelProps {
  onClose: () => void;
}

type Tab = 'active' | 'completed' | 'all';

export const OrgTaskPanel: React.FC<OrgTaskPanelProps> = ({ onClose }) => {
  const dispatch = useAppDispatch();
  const orgId = useAppSelector(selectCurrentOrgId) ?? 'default-org';
  const tasks = useAppSelector(selectScheduledTasks);
  const loading = useAppSelector(selectScheduledTasksLoading);
  const [activeTab, setActiveTab] = useState<Tab>('active');
  const [showForm, setShowForm] = useState(false);
  const [editingTask, setEditingTask] = useState<ScheduledTask | null>(null);
  const [expandedHistories, setExpandedHistories] = useState<Record<string, TaskExecution[]>>({});
  const [searchQuery, setSearchQuery] = useState('');

  // 加载当前组织的任务列表
  useEffect(() => {
    dispatch(loadScheduledTasks({ orgId }));
  }, [dispatch, orgId]);

  // 监听调度器事件
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<{ taskId: string; execId: string; status: string }>('task:scheduled:update', () => {
      dispatch(loadScheduledTasks({ orgId }));
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [dispatch, orgId]);

  const handleCreate = useCallback(() => {
    setEditingTask(null);
    setShowForm(true);
  }, []);

  const handleEdit = useCallback((task: ScheduledTask) => {
    setEditingTask(task);
    setShowForm(true);
  }, []);

  const handleDelete = useCallback(async (task: ScheduledTask) => {
    if (await safeConfirm(`确定删除任务「${task.name}」？`, { title: '删除确认', kind: 'danger' })) {
      dispatch(deleteScheduledTask(task.id));
    }
  }, [dispatch]);

  const handleToggle = useCallback((task: ScheduledTask) => {
    dispatch(toggleScheduledTask({ id: task.id, enabled: !task.enabled }));
  }, [dispatch]);

  const handleTrigger = useCallback(async (task: ScheduledTask) => {
    if (await safeConfirm(`确定立即执行任务「${task.name}」？`, { title: '立即执行', kind: 'warning' })) {
      dispatch(triggerTask(task.id));
    }
  }, [dispatch]);

  const handleToggleHistory = useCallback((taskId: string) => {
    if (expandedHistories[taskId]) {
      setExpandedHistories(prev => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
    } else {
      dispatch(loadTaskExecutions({ taskId, limit: 10 }))
        .then((result: any) => {
          if (result.payload?.executions) {
            setExpandedHistories(prev => ({ ...prev, [taskId]: result.payload.executions }));
          }
        })
        .catch(() => {
          setExpandedHistories(prev => ({ ...prev, [taskId]: [] }));
        });
    }
  }, [dispatch]);

  // 过滤
  const filteredTasks: ScheduledTask[] = useMemo(() => {
    let result = tasks;
    if (activeTab === 'active') result = result.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
    if (activeTab === 'completed') result = result.filter((t) => t.status === 'completed' || t.status === 'cancelled');
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((t) =>
        t.name.toLowerCase().includes(q) || t.content.toLowerCase().includes(q)
      );
    }
    return result;
  }, [tasks, activeTab, searchQuery]);

  const activeCount = tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled').length;
  const completedCount = tasks.filter((t) => t.status === 'completed' || t.status === 'cancelled').length;

  return (
    <>
      <aside className="absolute bottom-4 right-[440px] z-10 w-[420px] max-h-[70vh] bg-white border border-claude-border rounded-2xl shadow-lg flex flex-col overflow-hidden">
        <header className="px-4 py-3 border-b border-claude-border flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-sm font-semibold text-claude-text">📋 组织任务</h3>
            <p className="text-xs text-claude-textSecondary mt-0.5">当前组织的定时任务</p>
          </div>
          <button onClick={onClose} className="text-xs text-claude-textSecondary hover:text-claude-text px-2 py-1 rounded hover:bg-claude-surfaceInset">关闭</button>
        </header>

        <div className="px-4 pt-2 shrink-0">
          <div className="relative">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
            <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索任务..."
              className="w-full pl-10 pr-4 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs focus:outline-none focus:border-claude-accent text-claude-text placeholder:text-claude-textSecondary/60" />
          </div>
        </div>

        <div className="px-4 py-2 border-b border-claude-border flex gap-1 shrink-0">
          {([
            { key: 'active' as Tab, label: '进行中', count: activeCount },
            { key: 'completed' as Tab, label: '已完成', count: completedCount },
            { key: 'all' as Tab, label: '全部', count: tasks.length },
          ]).map(({ key, label, count }) => (
            <button key={key} onClick={() => setActiveTab(key)}
              className={`text-xs px-3 py-1 rounded-lg transition-colors flex items-center gap-1 ${activeTab === key ? 'bg-claude-accent text-white' : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'}`}>
              {label}<span className="text-[10px] opacity-70">{count}</span>
            </button>
          ))}
          <button onClick={handleCreate}
            className="ml-auto text-xs px-3 py-1 rounded-lg bg-gradient-to-br from-indigo-500 to-purple-500 text-white hover:from-indigo-600 hover:to-purple-600 transition-colors shadow-sm shadow-indigo-500/20 font-medium">+ 新建任务</button>
        </div>

        <div className="flex-1 overflow-auto">
          {loading && tasks.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-xs text-claude-textSecondary">加载中...</div>
          ) : filteredTasks.length === 0 ? (
            <div className="text-xs text-claude-textSecondary text-center py-12 whitespace-pre-line">
              {activeTab === 'active' ? '暂无进行中的任务\n点击「+ 新建任务」创建' : '暂无任务'}
            </div>
          ) : (
            <TaskList tasks={filteredTasks} onToggle={handleToggle} onEdit={handleEdit} onDelete={handleDelete} onTrigger={handleTrigger}
              expandedHistories={expandedHistories} onToggleHistory={handleToggleHistory} />
          )}
        </div>
      </aside>

      {showForm && (
        /* ⭐ plan 122 W6 —— **修编辑断链**（原 `OrgTaskPanel.tsx:167-173`）。
           旧代码只传 `mode="instant"`，**没传 `editTask`** ⇒ `CreateTaskModal` 里的
           `isEditing = !!editTask` 恒为 false ⇒ 用户点「编辑」实际走的是**新建**分支
           （改完保存会多出一条新任务，原任务原封不动）。
           现在：编辑态把 `editTask` 传进去，`mode` 跟随该任务原触发方式。 */
        <CreateTaskModal
          mode={editingTask ? (editingTask.triggerType as 'once' | 'interval' | 'cron') : 'instant'}
          editTask={editingTask ?? undefined}
          onClose={() => {
            setShowForm(false);
            setEditingTask(null);
            dispatch(loadScheduledTasks({ orgId }));
          }}
        />
      )}
    </>
  );
};

export default OrgTaskPanel;
