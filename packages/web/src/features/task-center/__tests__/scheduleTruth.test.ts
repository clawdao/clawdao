/**
 * `features/task-center/__tests__/scheduleTruth.test.ts` —— 时间线事实的判据（v1.0.36 / plan 138）
 *
 * ⭐ 守护的是**曾经骗过用户的那句话**：
 *   「下次 11/21 06:00」+「运行中」⇒ 被读成「从 06:00 跑到现在还没结束」，
 *   而真相是「12:14 才开始跑」。
 *
 * ⇒ 判据（跑一遍就够）：
 * 1. 运行中 ⇒ 必须能回答「本次开始于何时 / 已跑多久」；
 * 2. 运行中且 `next_run` 已过点 ⇒ `next_run` 是**遗留值**，界面不得称它「下次」；
 * 3. 不在跑且 `next_run` 已过点 ⇒ 必须报「逾期多久未执行」。
 */
import { describe, it, expect } from 'vitest';
import { computeScheduleTruth, formatDuration } from '../scheduleTruth';
import type { UnifiedTask } from '../unifiedTask';

const NOW = Date.parse('2026-11-21T13:00:00+08:00');

function makeTask(overrides: Partial<UnifiedTask> = {}): UnifiedTask {
  return {
    id: 'task-1',
    name: '每日科技图文简报',
    content: 'content',
    kind: 'cron',
    status: 'scheduled',
    source: 'scheduled',
    priority: 'normal',
    runCount: 14,
    failCount: 0,
    ...overrides,
  };
}

describe('scheduleTruth · 运行时长文案', () => {
  it('① 秒级：不足一分钟显示秒', () => {
    expect(formatDuration(5_000)).toBe('5 秒');
    expect(formatDuration(59_000)).toBe('59 秒');
  });

  it('② 分钟级：满一分钟显示分钟', () => {
    expect(formatDuration(60_000)).toBe('1 分钟');
    expect(formatDuration(42 * 60_000)).toBe('42 分钟');
  });

  it('③ 小时级：满一小时显示「小时 + 分」', () => {
    expect(formatDuration(60 * 60_000)).toBe('1 小时');
    expect(formatDuration(72 * 60_000)).toBe('1 小时 12 分');
    expect(formatDuration(7 * 3_600_000)).toBe('7 小时');
  });

  it('④ 负数夹到 0（时钟回拨不显示鬼话）', () => {
    expect(formatDuration(-5_000)).toBe('0 秒');
  });
});

describe('scheduleTruth · 运行中的任务', () => {
  it('⑤ 运行中：给出「本次开始于」与「已跑多久」', () => {
    const task = makeTask({
      status: 'running',
      startedAt: '2026-11-21T12:14:37+08:00',
      nextRun: '2026-11-22T06:00:00+08:00',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.runningStartedAt).toBe('2026-11-21T12:14:37+08:00');
    expect(truth.elapsedText).toBe('45 分钟');
    // 12:14 跑、next_run 已经是明天 06:00 ⇒ 不是遗留值
    expect(truth.nextRunIsStale).toBe(false);
  });

  it('⭐ ⑥ 运行中 + next_run 是**过期遗留值** ⇒ 标记为 stale（界面不得称「下次」）', () => {
    // 真机现场：运行中，但 next_run 还停在「今天 06:00」（上一轮遗留）
    const task = makeTask({
      status: 'running',
      startedAt: '2026-11-21T12:14:37+08:00',
      nextRun: '2026-11-21T06:00:00+08:00',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.nextRunIsStale).toBe(true);
    expect(truth.elapsedText).toBe('45 分钟');
  });
});

describe('scheduleTruth · 逾期未执行', () => {
  it('⭐ ⑦ 不在跑 + 排期已过 7 小时 ⇒ 报「逾期 7 小时」', () => {
    const task = makeTask({
      status: 'scheduled',
      nextRun: '2026-11-21T06:00:00+08:00',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.overdueText).toBe('7 小时');
    expect(truth.nextRunIsStale).toBe(true);
  });

  it('⑧ 不在跑 + 排期在未来 ⇒ 不报逾期', () => {
    const task = makeTask({
      status: 'scheduled',
      nextRun: '2026-11-22T06:00:00+08:00',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.overdueText).toBeUndefined();
    expect(truth.nextRunIsStale).toBe(false);
  });

  it('⑨ 运行中的任务不报逾期（它在跑，不是没跑）', () => {
    const task = makeTask({
      status: 'running',
      startedAt: '2026-11-21T12:14:37+08:00',
      nextRun: '2026-11-21T06:00:00+08:00',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.overdueText).toBeUndefined();
  });

  it('⭐ ⑨b **终态**任务（已跑完的一次性任务）不报逾期（否则是误报）', () => {
    for (const status of ['done', 'failed', 'cancelled'] as const) {
      const task = makeTask({
        status,
        nextRun: '2026-11-21T06:00:00+08:00',
      });
      expect(computeScheduleTruth(task, NOW).overdueText, status).toBeUndefined();
    }
  });
});

describe('scheduleTruth · 缺字段不炸', () => {
  it('⑩ 没有 nextRun / startedAt ⇒ 返回空事实，不抛', () => {
    const truth = computeScheduleTruth(makeTask({ status: 'running' }), NOW);
    expect(truth.runningStartedAt).toBeUndefined();
    expect(truth.elapsedText).toBeUndefined();
    expect(truth.overdueText).toBeUndefined();
    expect(truth.nextRunIsStale).toBe(false);
  });

  it('⑪ 非法时间串 ⇒ 当作缺失，不抛', () => {
    const task = makeTask({
      status: 'running',
      startedAt: 'not-a-date',
      nextRun: 'not-a-date',
    });
    const truth = computeScheduleTruth(task, NOW);
    expect(truth.elapsedText).toBeUndefined();
    expect(truth.nextRunIsStale).toBe(false);
  });
});
