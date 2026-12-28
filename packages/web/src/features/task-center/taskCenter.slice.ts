/**
 * v2.10 统一任务中心 Redux Slice
 * 支持执行历史缓存
 */
import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../../store/index';
import type { ScheduledTask, TaskExecution } from './taskCenter.thunks';
import {
  loadScheduledTasks,
  createScheduledTask,
  deleteScheduledTask,
  toggleScheduledTask,
  loadTaskExecutions,
} from './taskCenter.thunks';

export interface TaskCenterState {
  tasks: ScheduledTask[];
  executions: Record<string, TaskExecution[]>; // taskId -> executions
  loading: boolean;
  error: string | null;
}

const initialState: TaskCenterState = {
  tasks: [],
  executions: {},
  loading: false,
  error: null,
};

const taskCenterSlice = createSlice({
  name: 'taskCenter',
  initialState,
  reducers: {
    clearError: (state) => {
      state.error = null;
    },
    optimisticToggle: (state, action: PayloadAction<{ id: string; enabled: boolean }>) => {
      const task = state.tasks.find((t) => t.id === action.payload.id);
      if (task) {
        task.enabled = action.payload.enabled;
      }
    },
    clearExecutions: (state, action: PayloadAction<string>) => {
      delete state.executions[action.payload];
    },
  },
  extraReducers: (builder) => {
    builder
      // ── loadTaskExecutions ──
      .addCase(loadTaskExecutions.fulfilled, (state, action) => {
        const { taskId, executions } = action.payload;
        state.executions[taskId] = executions;
      })

      // ── loadScheduledTasks ──
      .addCase(loadScheduledTasks.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadScheduledTasks.fulfilled, (state, action) => {
        state.loading = false;
        state.tasks = action.payload;
      })
      .addCase(loadScheduledTasks.rejected, (state, action) => {
        // ⚠️ 不打 `console.error`：reducer 里每一次失败都刷屏，而界面上已经
        //   由 `selectScheduledTasksError` 转成一句人话显示（G9）。
        state.loading = false;
        state.error = (action.payload as string) || action.error.message || 'Failed to load scheduled tasks';
      })

      // ── createScheduledTask: on success, reload full list ──
      .addCase(createScheduledTask.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(createScheduledTask.fulfilled, (state) => {
        state.loading = false;
        // Don't update tasks here — caller should dispatch loadScheduledTasks
      })
      .addCase(createScheduledTask.rejected, (state, action) => {
        state.loading = false;
        state.error = (action.payload as string) || action.error.message || 'Failed to create scheduled task';
      })

      // ── deleteScheduledTask: optimistic removal + reload ──
      .addCase(deleteScheduledTask.fulfilled, (state, action) => {
        state.tasks = state.tasks.filter((t) => t.id !== action.payload);
      })

      // ── toggleScheduledTask: optimistic toggle ──
      .addCase(toggleScheduledTask.fulfilled, (state, action) => {
        const idx = state.tasks.findIndex((t) => t.id === action.payload.id);
        if (idx !== -1) {
          state.tasks[idx] = action.payload;
        }
      });
  },
});

export const { clearError, optimisticToggle, clearExecutions } = taskCenterSlice.actions;
export default taskCenterSlice.reducer;

// Selectors
export const selectScheduledTasks = (state: RootState) => state.taskCenter.tasks;
export const selectScheduledTasksLoading = (state: RootState) => state.taskCenter.loading;
export const selectScheduledTasksError = (state: RootState) => state.taskCenter.error;
export const selectTaskExecutions = (taskId: string) => (state: RootState) => state.taskCenter.executions[taskId] ?? [];
