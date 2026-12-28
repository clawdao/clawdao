import { describe, expect, it } from 'vitest';
import {
  budgetUsagePercent,
  formatDurationSeconds,
  goalStatusDotClass,
  goalStatusLabel,
} from './format';
import type { SessionGoalStatus } from '../../services/goal/types';

const ALL_STATUSES: SessionGoalStatus[] = [
  'active',
  'paused',
  'blocked',
  'usage_limited',
  'budget_limited',
  'complete',
];

describe('goalStatusLabel / goalStatusDotClass', () => {
  it('covers all 6 statuses with non-empty output', () => {
    for (const status of ALL_STATUSES) {
      expect(goalStatusLabel(status).length).toBeGreaterThan(0);
      expect(goalStatusDotClass(status)).toMatch(/^bg-/);
    }
  });

  it('maps key statuses to expected labels', () => {
    expect(goalStatusLabel('active')).toBe('进行中');
    expect(goalStatusLabel('budget_limited')).toBe('预算耗尽');
    expect(goalStatusLabel('complete')).toBe('已完成');
  });
});

describe('formatDurationSeconds', () => {
  it('formats seconds/minutes/hours compactly', () => {
    expect(formatDurationSeconds(0)).toBe('0 秒');
    expect(formatDurationSeconds(45)).toBe('45 秒');
    expect(formatDurationSeconds(750)).toBe('12 分 30 秒');
    expect(formatDurationSeconds(3661)).toBe('1 小时 1 分钟');
  });

  it('clamps negatives to zero', () => {
    expect(formatDurationSeconds(-5)).toBe('0 秒');
  });
});

describe('budgetUsagePercent', () => {
  it('returns null without a budget', () => {
    expect(budgetUsagePercent(100, null)).toBeNull();
    expect(budgetUsagePercent(100, 0)).toBeNull();
  });

  it('computes percentage and clamps at 100', () => {
    expect(budgetUsagePercent(2400, 10000)).toBe(24);
    expect(budgetUsagePercent(12000, 10000)).toBe(100);
  });
});
