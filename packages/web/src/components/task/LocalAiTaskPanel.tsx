import React, { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  fetchTasks,
  abortTask,
  removeTask,
  updateTaskProgress,
  selectTask,
} from '../../store/taskSlice';
import type { TaskStatus } from '../../services/task';

export const LocalAiTaskPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const { tasks, selectedTask, loading } = useAppSelector((state) => state.task);

  useEffect(() => {
    dispatch(fetchTasks(undefined));

    // Subscribe to task update events from Tauri
    const unsubscribe = (window as any).__TAURI__?.event?.listen(
      'task:update',
      (event: { payload: { taskId: string; status: TaskStatus; progress: number; statusMsg?: string } }) => {
        dispatch(
          updateTaskProgress({
            taskId: event.payload.taskId,
            status: event.payload.status,
            progress: event.payload.progress,
            statusMsg: event.payload.statusMsg,
          })
        );
      }
    );

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [dispatch]);

  const getStatusColor = (status: TaskStatus) => {
    switch (status) {
      case 'running':
        return 'bg-blue-100 text-blue-700';
      case 'success':
        return 'bg-green-100 text-green-700';
      case 'fail':
        return 'bg-red-100 text-red-700';
      case 'cancelled':
        return 'bg-gray-100 text-gray-600';
      default:
        return 'bg-yellow-100 text-yellow-700';
    }
  };

  const getStatusLabel = (status: TaskStatus) => {
    const labels: Record<TaskStatus, string> = {
      pending: '等待中',
      running: '执行中',
      success: '已完成',
      fail: '失败',
      cancelled: '已取消',
    };
    return labels[status] || status;
  };

  return (
    <div className="p-4 space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold text-gray-900">任务列表</h2>
        <button
          onClick={() => dispatch(fetchTasks(undefined))}
          className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
          disabled={loading}
        >
          {loading ? '加载中...' : '刷新'}
        </button>
      </div>

      {/* Task List */}
      <div className="space-y-3">
        {tasks.length === 0 && !loading && (
          <p className="text-gray-500 text-sm">暂无任务</p>
        )}

        {tasks.map((task) => (
          <div
            key={task.id}
            className={`border rounded-lg p-4 bg-white shadow-sm hover:shadow-md transition-shadow cursor-pointer ${
              selectedTask?.id === task.id ? 'ring-2 ring-blue-500' : ''
            }`}
            onClick={() => dispatch(selectTask(task.id))}
          >
            <div className="flex items-start justify-between">
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <h3 className="font-medium text-gray-900">{task.bizType}</h3>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${getStatusColor(
                      task.status as TaskStatus
                    )}`}
                  >
                    {getStatusLabel(task.status as TaskStatus)}
                  </span>
                </div>
                <p className="text-sm text-gray-500 mt-1">
                  模型: {task.modelKey}
                  {task.statusMsg && ` • ${task.statusMsg}`}
                </p>
                <div className="mt-3">
                  <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                    <span>进度</span>
                    <span>{task.progress}%</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className={`h-2 rounded-full transition-all ${
                        task.status === 'success'
                          ? 'bg-green-500'
                          : task.status === 'fail'
                          ? 'bg-red-500'
                          : 'bg-blue-500'
                      }`}
                      style={{ width: `${task.progress}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 ml-4">
                {task.status === 'running' && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      dispatch(abortTask(task.id));
                    }}
                    className="px-3 py-1.5 text-sm bg-yellow-600 text-white rounded hover:bg-yellow-700"
                  >
                    取消
                  </button>
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    dispatch(removeTask(task.id));
                  }}
                  className="px-3 py-1.5 text-sm bg-gray-100 text-gray-700 rounded hover:bg-gray-200"
                >
                  删除
                </button>
              </div>
            </div>

            {task.result && (
              <div className="mt-3 p-2 bg-gray-50 rounded text-xs font-mono text-gray-600">
                <pre>{JSON.stringify(task.result, null, 2)}</pre>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default LocalAiTaskPanel;
