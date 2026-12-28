/**
 * Tests for cronBridge helpers — pure functions used by the cron bridge.
 *
 * v1.0.10 阶段 1 拆分测试。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveTargetEmployeeId, buildTaskItem, markRecentTask } from '../cronBridge.helpers';
import { createUnlistenRegistry } from '../unlistenRegistry';
import type { RouterContext } from '../types';

vi.mock('../../../store', () => ({
  store: {
    dispatch: vi.fn(),
    getState: vi.fn(),
  },
}));

import { store } from '../../../store';

function setEmployees(items: Array<{ id: string; role?: string; title?: string; agentId?: string }>) {
  vi.mocked(store.getState).mockReturnValue({ employee: { items } } as ReturnType<typeof store.getState>);
}

function makeContext(): RouterContext {
  return {
    service: { sendEvent: vi.fn(), onEvent: vi.fn(() => () => {}) },
    unlisten: createUnlistenRegistry(),
    lastAnnounceTimes: new Map(),
    lastImMessageIds: new Map(),
    recentDueTaskIds: new Set(),
  };
}

beforeEach(() => {
  vi.mocked(store.getState).mockReset();
  setEmployees([
    { id: 'emp-1', role: 'engineer' },
    { id: 'emp-2', role: 'director', title: 'CEO' },
    { id: 'emp-3', role: 'engineer', agentId: 'pi' },
  ]);
});

describe('resolveTargetEmployeeId', () => {
  it('uses payload assigneeId when provided', () => {
    expect(resolveTargetEmployeeId('emp-1')).toBe('emp-1');
  });

  it('falls back to director/CEO when no assignee', () => {
    expect(resolveTargetEmployeeId(null)).toBe('emp-2');
  });

  it('falls back to first employee with agentId when no director', () => {
    setEmployees([
      { id: 'emp-1', role: 'engineer' },
      { id: 'emp-3', role: 'engineer', agentId: 'pi' },
    ]);
    expect(resolveTargetEmployeeId(null)).toBe('emp-3');
  });

  it('falls back to first employee when nothing else matches', () => {
    setEmployees([{ id: 'emp-1' }]);
    expect(resolveTargetEmployeeId(null)).toBe('emp-1');
  });

  it('returns ceo-director when employee roster is empty', () => {
    setEmployees([]);
    expect(resolveTargetEmployeeId(null)).toBe('ceo-director');
  });
});

describe('buildTaskItem', () => {
  it('builds a proper TaskItem from cron event', () => {
    const item = buildTaskItem('task-1', 'content', 'name', 'emp-1', 'scheduler', 'scheduled');
    expect(item.id).toMatch(/^scheduled-task-1-/);
    expect(item.scheduledTaskId).toBe('task-1');
    expect(item.content).toBe('content');
    expect(item.assigneeId).toBe('emp-1');
    expect(item.assignerId).toBe('scheduler');
    expect(item.status).toBe('pending');
    expect(item.priority).toBe('normal');
    expect(item.type).toBe('distribution');
  });

  it('uses payload content as fallback when content is empty', () => {
    const item = buildTaskItem('task-2', '', 'name-x', 'emp-1', 'scheduler', 'scheduled');
    expect(item.content).toBe('name-x');
  });

  it('uses task name as final fallback', () => {
    const item = buildTaskItem('task-3', '', '', 'emp-1', 'scheduler', 'scheduled');
    expect(item.content).toBe('定时任务');
  });
});

describe('markRecentTask', () => {
  it('returns true on second call within DEDUP_WINDOW_MS', () => {
    const ctx = makeContext();
    expect(markRecentTask(ctx, 'task-x')).toBe(false);
    expect(markRecentTask(ctx, 'task-x')).toBe(true);
  });

  it('returns false for different taskIds', () => {
    const ctx = makeContext();
    expect(markRecentTask(ctx, 'task-1')).toBe(false);
    expect(markRecentTask(ctx, 'task-2')).toBe(false);
  });
});
