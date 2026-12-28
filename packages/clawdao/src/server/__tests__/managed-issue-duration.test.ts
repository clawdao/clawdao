/**
 * plan 122 W7 · **耗时 bug 修复**的守卫 —— v1.0.35。
 *
 * 修的是方案 §10.7 末段点名的既有 bug：
 * `scheduled-task.ts:396-409` 把 `started_at` 与 `finished_at` 写成**同一个 `now`**
 * ⇒ 即使前端传了真实耗时，`duration_seconds` 也恒为 0，`started_at === finished_at`。
 *
 * 现在的口径：
 * - 前端传真实 `startedAt` / `finishedAt`（可选）⇒ 两列不同；
 * - `durationSeconds` 缺失 ⇒ **由两个时间戳算**（不是默认 0）；
 * - `queued_at` / `wait_seconds` 落库 ⇒ 「等了多久」首次可度量；
 * - 老调用不传 ⇒ 行为与旧版兼容（不抛），但**不再冒充真实耗时**。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  scheduledTaskCreate,
  scheduledTaskListExecutions,
  scheduledTaskRecordExecution,
} from '../commands/scheduled-task';

let tmpAppData: string;
let savedAppData: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-w7dur-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  rmSync(tmpAppData, { recursive: true, force: true });
});

function createTask(): string {
  const task = scheduledTaskCreate({
    input: {
      orgId: 'org-1',
      name: '耗时任务',
      content: '做点事',
      triggerType: 'interval',
      triggerConfig: { intervalSeconds: 3600 },
    },
  });
  return task.id;
}

function record(taskId: string, args: Record<string, unknown>): void {
  scheduledTaskRecordExecution({
    taskId,
    execId: `exec-${Math.random().toString(16).slice(2)}`,
    status: 'completed',
    ...args,
  });
}

describe('⭐⭐ 耗时 bug：started_at !== finished_at，duration 由真实时刻算', () => {
  test('传 startedAt / finishedAt（相隔 12.5s）⇒ 两列不同 + durationSeconds=12.5', () => {
    const taskId = createTask();
    record(taskId, {
      startedAt: '2026-11-15T10:00:00.000Z',
      finishedAt: '2026-11-15T10:00:12.500Z',
    });
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.startedAt).toBe('2026-11-15T10:00:00.000Z');
    expect(exec.finishedAt).toBe('2026-11-15T10:00:12.500Z');
    expect(exec.durationSeconds).toBe(12.5);
  });

  test('显式 durationSeconds 优先于时间戳计算（前端已算好时不重算）', () => {
    const taskId = createTask();
    record(taskId, {
      startedAt: '2026-11-15T10:00:00.000Z',
      finishedAt: '2026-11-15T10:00:12.500Z',
      durationSeconds: 99,
    });
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.durationSeconds).toBe(99);
  });

  test('queuedAt ⇒ wait_seconds 由 queuedAt→startedAt 算（「等了多久」可度量）', () => {
    const taskId = createTask();
    record(taskId, {
      queuedAt: '2026-11-15T09:59:00.000Z',
      startedAt: '2026-11-15T10:00:00.000Z',
      finishedAt: '2026-11-15T10:00:05.000Z',
    });
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.queuedAt).toBe('2026-11-15T09:59:00.000Z');
    expect(exec.waitSeconds).toBe(60);
    expect(exec.durationSeconds).toBe(5);
  });

  test('老调用（不传任何时间戳）⇒ 不抛、duration 兜底 0（兼容，不冒充真实值）', () => {
    const taskId = createTask();
    record(taskId, {});
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.startedAt).toBeTruthy();
    expect(exec.finishedAt).toBeTruthy();
    expect(exec.durationSeconds).toBe(0);
  });

  test('时钟回拨（finished < started）⇒ 夹到 0，不写负数耗时', () => {
    const taskId = createTask();
    record(taskId, {
      startedAt: '2026-11-15T10:00:10.000Z',
      finishedAt: '2026-11-15T10:00:00.000Z',
    });
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.durationSeconds).toBe(0);
  });

  test('坏时间戳 ⇒ 当没传（不把执行历史写坏）', () => {
    const taskId = createTask();
    record(taskId, { startedAt: 'not-a-date', finishedAt: 'also-bad' });
    const [exec] = scheduledTaskListExecutions({ taskId });
    expect(exec.durationSeconds).toBe(0);
    expect(exec.startedAt).toBeTruthy();
  });
});
