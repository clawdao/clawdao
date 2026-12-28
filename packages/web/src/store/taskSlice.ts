import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { LocalAiTask, TaskFilter, TaskStatus } from '../services/task';
import { listTasks, submitTask, cancelTask, deleteTask, getTask } from '../services/task';

export interface TaskState {
  tasks: LocalAiTask[];
  selectedTask: LocalAiTask | null;
  loading: boolean;
  error: string | null;
}

const initialState: TaskState = {
  tasks: [],
  selectedTask: null,
  loading: false,
  error: null,
};

export const fetchTasks = createAsyncThunk(
  'task/fetchTasks',
  async (filter?: TaskFilter) => {
    return await listTasks(filter);
  }
);

export const createTask = createAsyncThunk(
  'task/createTask',
  async (task: LocalAiTask) => {
    const id = await submitTask(task);
    return { ...task, id };
  }
);

export const abortTask = createAsyncThunk(
  'task/abortTask',
  async (id: string) => {
    await cancelTask(id);
    return id;
  }
);

export const removeTask = createAsyncThunk(
  'task/removeTask',
  async (id: string) => {
    await deleteTask(id);
    return id;
  }
);

export const fetchTaskDetail = createAsyncThunk(
  'task/fetchTaskDetail',
  async (id: string) => {
    return await getTask(id);
  }
);

export const taskSlice = createSlice({
  name: 'task',
  initialState,
  reducers: {
    updateTaskProgress: (
      state,
      action: PayloadAction<{
        taskId: string;
        status: TaskStatus;
        progress: number;
        statusMsg?: string;
      }>
    ) => {
      const { taskId, status, progress, statusMsg } = action.payload;
      const task = state.tasks.find((t) => t.id === taskId);
      if (task) {
        task.status = status;
        task.progress = progress;
        if (statusMsg !== undefined) {
          task.statusMsg = statusMsg;
        }
      }
      if (state.selectedTask?.id === taskId) {
        state.selectedTask.status = status;
        state.selectedTask.progress = progress;
        if (statusMsg !== undefined) {
          state.selectedTask.statusMsg = statusMsg;
        }
      }
    },
    clearTaskError: (state) => {
      state.error = null;
    },
    selectTask: (state, action: PayloadAction<string | null>) => {
      if (action.payload) {
        state.selectedTask = state.tasks.find((t) => t.id === action.payload) || null;
      } else {
        state.selectedTask = null;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTasks.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTasks.fulfilled, (state, action) => {
        state.loading = false;
        state.tasks = action.payload;
      })
      .addCase(fetchTasks.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to fetch tasks';
      })
      .addCase(createTask.fulfilled, (state, action) => {
        state.tasks.unshift(action.payload);
      })
      .addCase(abortTask.fulfilled, (state, action) => {
        const task = state.tasks.find((t) => t.id === action.payload);
        if (task) {
          task.status = 'cancelled';
        }
      })
      .addCase(removeTask.fulfilled, (state, action) => {
        state.tasks = state.tasks.filter((t) => t.id !== action.payload);
        if (state.selectedTask?.id === action.payload) {
          state.selectedTask = null;
        }
      })
      .addCase(fetchTaskDetail.fulfilled, (state, action) => {
        if (action.payload) {
          state.selectedTask = action.payload;
          const idx = state.tasks.findIndex((t) => t.id === action.payload!.id);
          if (idx >= 0) {
            state.tasks[idx] = action.payload;
          }
        }
      });
  },
});

export const { updateTaskProgress, clearTaskError, selectTask } = taskSlice.actions;
export default taskSlice.reducer;
