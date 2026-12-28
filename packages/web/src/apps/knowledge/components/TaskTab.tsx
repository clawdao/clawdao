/**
 * TaskTab - 任务管理 Tab
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  MagnifyingGlassIcon,
  PlusIcon,
  CheckCircleIcon,
  ClockIcon,
  ExclamationCircleIcon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import { taskStore } from '../../../services/tasks/tasks';
import type { Task, TaskStatus, TaskPriority } from '../../../services/tasks/types';
import { CreateTaskModal } from '../../../features/task-center/CreateTaskModal';

export const TaskTab: React.FC = () => {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<TaskStatus | 'all'>('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [loading, setLoading] = useState(true);

  // 加载数据
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      await taskStore.init();
      setTasks(taskStore.getAllTasks());
      setLoading(false);
    };
    load();
  }, []);

  // 过滤任务
  const filteredTasks = useMemo(() => {
    let result = tasks;

    if (filterStatus !== 'all') {
      result = result.filter((t) => t.status === filterStatus);
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q)
      );
    }

    return result;
  }, [tasks, filterStatus, searchQuery]);

  // 统计
  const stats = useMemo(() => taskStore.getStats(), [tasks]);

  // 完成任务
  const handleCompleteTask = async (id: string) => {
    await taskStore.completeTask(id);
    setTasks(taskStore.getAllTasks());
  };

  // 删除任务
  const handleDeleteTask = async (id: string) => {
    if (confirm('确定要删除这个任务吗？')) {
      await taskStore.deleteTask(id);
      setTasks(taskStore.getAllTasks());
    }
  };

  // 清空已完成
  const handleClearCompleted = async () => {
    if (confirm('确定要清空所有已完成任务吗？')) {
      await taskStore.clearCompleted();
      setTasks(taskStore.getAllTasks());
    }
  };

  // 获取状态图标
  const getStatusIcon = (status: TaskStatus) => {
    switch (status) {
      case 'completed':
        return <CheckCircleIcon className="w-5 h-5 text-green-500" />;
      case 'in_progress':
        return <ClockIcon className="w-5 h-5 text-yellow-500" />;
      default:
        return <ExclamationCircleIcon className="w-5 h-5 text-gray-400" />;
    }
  };

  // 获取优先级颜色
  const getPriorityColor = (priority: TaskPriority) => {
    switch (priority) {
      case 'high':
        return 'text-red-500 bg-red-500/10';
      case 'medium':
        return 'text-yellow-500 bg-yellow-500/10';
      default:
        return 'text-gray-500 bg-gray-500/10';
    }
  };

  // 按状态分组
  const groupedTasks = useMemo(() => {
    return {
      pending: filteredTasks.filter((t) => t.status === 'pending'),
      in_progress: filteredTasks.filter((t) => t.status === 'in_progress'),
      completed: filteredTasks.filter((t) => t.status === 'completed'),
    };
  }, [filteredTasks]);

  return (
    <div className="h-full flex flex-col">
      {/* 搜索和工具栏 */}
      <div className="mb-4 space-y-3">
        {/* 搜索框 */}
        <div className="relative">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索任务..."
            className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>

        {/* 状态筛选和添加按钮 */}
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {(['all', 'pending', 'in_progress', 'completed'] as const).map((status) => (
              <button
                key={status}
                onClick={() => setFilterStatus(status)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                  filterStatus === status
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
                }`}
              >
                {status === 'all' ? '全部' : status === 'in_progress' ? '进行中' : status === 'pending' ? '待处理' : '已完成'}
              </button>
            ))}
          </div>
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-xs hover:bg-claude-accent/90"
          >
            <PlusIcon className="w-4 h-4" />
            添加任务
          </button>
        </div>

        {/* 统计信息 */}
        <div className="flex gap-4 text-xs text-claude-textSecondary">
          <span>待处理: {stats.pending}</span>
          <span>进行中: {stats.inProgress}</span>
          <span>已完成: {stats.completed}</span>
          {stats.completed > 0 && (
            <button onClick={handleClearCompleted} className="text-claude-accent hover:underline">
              清空已完成
            </button>
          )}
        </div>
      </div>

      {/* 任务列表 */}
      <div className="flex-1 overflow-y-auto space-y-6">
        {loading ? (
          <div className="text-center py-8 text-claude-textSecondary">加载中...</div>
        ) : filteredTasks.length === 0 ? (
          <div className="text-center py-8 text-claude-textSecondary">
            暂无任务
          </div>
        ) : (
          <>
            {/* 待处理 */}
            {groupedTasks.pending.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-claude-text">待处理</h3>
                {groupedTasks.pending.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onComplete={handleCompleteTask}
                    onDelete={handleDeleteTask}
                    getStatusIcon={getStatusIcon}
                    getPriorityColor={getPriorityColor}
                  />
                ))}
              </div>
            )}

            {/* 进行中 */}
            {groupedTasks.in_progress.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-claude-text">进行中</h3>
                {groupedTasks.in_progress.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onComplete={handleCompleteTask}
                    onDelete={handleDeleteTask}
                    getStatusIcon={getStatusIcon}
                    getPriorityColor={getPriorityColor}
                  />
                ))}
              </div>
            )}

            {/* 已完成 */}
            {groupedTasks.completed.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-claude-text">已完成</h3>
                {groupedTasks.completed.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onComplete={handleCompleteTask}
                    onDelete={handleDeleteTask}
                    getStatusIcon={getStatusIcon}
                    getPriorityColor={getPriorityColor}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* 添加任务弹窗 */}
      {showAddModal && (
        <CreateTaskModal
          onClose={() => setShowAddModal(false)}
        />
      )}
    </div>
  );
};

// 任务卡片组件 — 图2 样式
interface TaskCardProps {
  task: Task;
  onComplete: (id: string) => void;
  onDelete: (id: string) => void;
  getStatusIcon: (status: TaskStatus) => React.ReactNode;
  getPriorityColor: (priority: TaskPriority) => string;
}

const TaskCard: React.FC<TaskCardProps> = ({
  task,
  onComplete,
  onDelete,
  getStatusIcon,
  getPriorityColor,
}) => {
  // 状态条颜色
  const statusBarColor = {
    pending: 'bg-green-500',
    in_progress: 'bg-blue-500',
    completed: 'bg-gray-400',
  }[task.status] || 'bg-gray-400';

  // 触发类型 Badge标签
  const triggerBadge = task.status === 'completed' ? '已完成' : task.status === 'in_progress' ? '进行中' : '待处理';

  return (
    <div className={`relative rounded-xl border border-[#E5E7EB] bg-white overflow-hidden hover:shadow-md transition-shadow`}>
      {/*左侧 4px 彩色状态条 */}
      <div className={`absolute left-0 top-0 bottom-0 w-1 ${statusBarColor}`} />

      <div className="p-4 pl-5">
        {/* 1. 状态点 + 任务名称 + 触发类型 Badge */}
        <div className="flex items-center gap-2 mb-2">
          <span className="shrink-0">{getStatusIcon(task.status)}</span>
          <h4 className={`flex-1 font-semibold text-sm truncate ${task.status === 'completed' ? 'text-gray-400 line-through' : 'text-gray-800'}`}>
            {task.title}
          </h4>
          <span className="shrink-0 text-xs px-2 py-0.5 bg-gray-100 text-gray-600 rounded-full">
            {triggerBadge}
          </span>
        </div>

        {/* 2. 内容预览 */}
        {task.description && (
          <div className="mb-2 px-3 py-2 bg-gray-50 rounded-md">
            <p className="text-xs text-gray-500 line-clamp-2">
              {task.description}
            </p>
          </div>
        )}

        {/* 3. 底部信息行 */}
        <div className="flex items-center justify-between text-[10px] text-gray-400">
          <span>创建于 {new Date(task.createdAt).toLocaleString()}</span>
          <div className="flex items-center gap-2">
            <span className={`px-1.5 py-0.5 rounded ${getPriorityColor(task.priority)}`}>
              {task.priority === 'high' ? '高' : task.priority === 'medium' ? '中' : '低'}
            </span>
          </div>
        </div>

        {/* 4. 右侧操作按钮 */}
        <div className="flex items-center gap-1 mt-2 -mr-1">
          {/* 启用/禁用 */}
          <button
            onClick={() => task.status !== 'completed' && onComplete(task.id)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              task.status === 'completed'
                ? 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100'
                : 'bg-amber-50 text-amber-600 hover:bg-amber-100'
            }`}
          >
            {task.status === 'completed' ? '重新开启' : '完成'}
          </button>
          {/* 删除 */}
          <button
            onClick={() => onDelete(task.id)}
            className="p-1 text-gray-400 hover:text-red-500 rounded transition-colors"
          >
            <TrashIcon className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default TaskTab;
