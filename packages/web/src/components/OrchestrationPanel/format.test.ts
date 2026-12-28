/**
 * v1.0.26 — OrchestrationPanel/format 测试（plan 31 §10.2）。
 */
import { describe, expect, it } from 'vitest';
import type { OrchestrationSubStrategy } from '@clawdao/shared-types';
import {
  formatDurationMs,
  strategyProgress,
  strategyStatusLabel,
  subDurationMs,
  subStatusIcon,
} from './format';

function sub(status: OrchestrationSubStrategy['status']): OrchestrationSubStrategy {
  return {
    id: 's1',
    strategyId: 'st1',
    employeeId: 'e1',
    employeeName: '员工',
    mode: 'serial',
    taskDescription: 't',
    status,
    retryPolicy: 'none',
    retryCount: 0,
    timeoutMs: 1000,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('strategyProgress', () => {
  it('completed + skipped 计入进度', () => {
    const p = strategyProgress([sub('completed'), sub('skipped'), sub('running'), sub('pending')]);
    expect(p.completed).toBe(2);
    expect(p.total).toBe(4);
    expect(p.percent).toBe(50);
  });

  it('空策略进度为 0', () => {
    expect(strategyProgress([])).toEqual({ completed: 0, total: 0, percent: 0 });
  });
});

describe('status labels / icons', () => {
  it('策略状态全覆盖', () => {
    expect(strategyStatusLabel('awaiting_ceo')).toBe('待审批');
    expect(strategyStatusLabel('running')).toBe('执行中');
    expect(strategyStatusLabel('cancelled')).toBe('已取消');
  });

  it('子任务状态符号', () => {
    expect(subStatusIcon('completed')).toBe('✔');
    expect(subStatusIcon('running')).toBe('◉');
    expect(subStatusIcon('failed')).toBe('✖');
    expect(subStatusIcon('pending')).toBe('○');
  });
});

describe('duration formatting', () => {
  it('毫秒/秒/分', () => {
    expect(formatDurationMs(500)).toBe('500ms');
    expect(formatDurationMs(45_000)).toBe('45秒');
    expect(formatDurationMs(150_000)).toBe('2分30秒');
  });

  it('未开始的子任务返回 null', () => {
    expect(subDurationMs(sub('pending'))).toBeNull();
    const running = { ...sub('running'), startedAt: Date.now() - 1000 };
    expect(subDurationMs(running)).toBeGreaterThanOrEqual(1000);
  });
});
