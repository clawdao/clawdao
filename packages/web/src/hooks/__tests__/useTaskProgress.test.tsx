import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { useTaskProgress } from '../useTaskProgress';
import taskQueueReducer from '../../store/slices/taskQueue.slice';
import type { TaskItem } from '../../store/slices/taskQueue.slice';

// Mock piRuntimeManager to break circular dep chain
vi.mock('../../services/piRuntimeManager', () => ({
  agentRuntime: { getAdapter: vi.fn(), subscribe: vi.fn(), execute: vi.fn() },
}));

function renderWithStore(taskId: string | null, items: TaskItem[] = []) {
  const store = configureStore({
    reducer: { taskQueue: taskQueueReducer },
    preloadedState: {
      taskQueue: { items, isProcessing: false },
    },
  });
  return renderHook(() => useTaskProgress(taskId), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    ),
  });
}

describe('useTaskProgress', () => {
  it('returns null state when taskId is null', () => {
    const { result } = renderWithStore(null);
    expect(result.current.status).toBeNull();
    expect(result.current.isActive).toBe(false);
    expect(result.current.isDone).toBe(false);
  });

  it('returns null state when taskId is undefined', () => {
    const { result } = renderWithStore(undefined as any);
    expect(result.current.status).toBeNull();
  });

  it('returns task data when task exists', () => {
    const task: TaskItem = {
      id: 'test-1',
      taskType: 'asr',
      content: 'test',
      assignerId: 'user',
      assigneeId: 'agent',
      priority: 'normal',
      status: 'running',
      dependsOn: [],
      executionLogs: [],
      progress: 50,
      createdAt: new Date().toISOString(),
    };
    const { result } = renderWithStore('test-1', [task]);
    expect(result.current.status).toBe('running');
    expect(result.current.progress).toBe(50);
    expect(result.current.isActive).toBe(true);
    expect(result.current.isDone).toBe(false);
  });

  it('detects completed tasks', () => {
    const task: TaskItem = {
      id: 'done-1',
      taskType: 'tts',
      content: 'test',
      assignerId: 'user',
      assigneeId: 'agent',
      priority: 'normal',
      status: 'done',
      dependsOn: [],
      executionLogs: [],
      result: 'success',
      createdAt: new Date().toISOString(),
    };
    const { result } = renderWithStore('done-1', [task]);
    expect(result.current.isActive).toBe(false);
    expect(result.current.isDone).toBe(true);
    expect(result.current.isFailed).toBe(false);
  });

  it('detects failed tasks', () => {
    const task: TaskItem = {
      id: 'fail-1',
      taskType: 'publish',
      content: 'test',
      assignerId: 'user',
      assigneeId: 'agent',
      priority: 'normal',
      status: 'failed',
      dependsOn: [],
      executionLogs: [],
      error: 'error msg',
      createdAt: new Date().toISOString(),
    };
    const { result } = renderWithStore('fail-1', [task]);
    expect(result.current.isFailed).toBe(true);
    expect(result.current.error).toBe('error msg');
    expect(result.current.isDone).toBe(false);
  });
});
