/**
 * Tests for schedule computation, including v1.0.10 `llm-trigger` and `adaptive`.
 *
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { describe, it, expect } from 'vitest';
import { computeNextRunAtMs, computePreviousRunAtMs, clamp } from '../schedule';
import type { CronSchedule } from '../types';

const now = 1_700_000_000_000;

describe('computeNextRunAtMs — at', () => {
  it('returns the timestamp when in the future', () => {
    const schedule: CronSchedule = { kind: 'at', at: new Date(now + 60_000).toISOString() };
    expect(computeNextRunAtMs(schedule, now)).toBe(now + 60_000);
  });
  it('returns undefined when in the past', () => {
    const schedule: CronSchedule = { kind: 'at', at: new Date(now - 60_000).toISOString() };
    expect(computeNextRunAtMs(schedule, now)).toBeUndefined();
  });
});

describe('computeNextRunAtMs — every', () => {
  it('rounds up to the next multiple of periodMs', () => {
    const schedule: CronSchedule = { kind: 'every', everyMs: 60_000, anchorMs: 0 };
    const next = computeNextRunAtMs(schedule, now);
    expect(next).toBeDefined();
    expect((next! - 0) % 60_000).toBe(0);
    expect(next!).toBeGreaterThan(now);
  });
  it('throws on non-positive period', () => {
    const schedule: CronSchedule = { kind: 'every', everyMs: 0, anchorMs: 0 };
    expect(() => computeNextRunAtMs(schedule, now)).toThrow();
  });
});

describe('computeNextRunAtMs — cron', () => {
  it('returns the next cron-evaluated time', () => {
    const schedule: CronSchedule = { kind: 'cron', expr: '0 * * * *' };
    const next = computeNextRunAtMs(schedule, now);
    expect(next).toBeDefined();
    expect(next!).toBeGreaterThan(now);
  });
});

describe('computeNextRunAtMs — llm-trigger (v1.0.10)', () => {
  it('returns initialIntervalMs from now as candidate time', () => {
    const schedule: CronSchedule = {
      kind: 'llm-trigger',
      promptTemplate: 'check health',
      threshold: 0.5,
      cooldownMs: 60_000,
      maxIntervalMs: 600_000,
      initialIntervalMs: 30_000,
    };
    expect(computeNextRunAtMs(schedule, now)).toBe(now + 30_000);
  });

  it('respects the initialIntervalMs when no last run state is provided', () => {
    const schedule: CronSchedule = {
      kind: 'llm-trigger',
      promptTemplate: '',
      threshold: 0.5,
      cooldownMs: 1_000,
      maxIntervalMs: 60_000,
      initialIntervalMs: 10_000,
    };
    const next = computeNextRunAtMs(schedule, now);
    expect(next).toBe(now + 10_000);
  });
});

describe('computeNextRunAtMs — adaptive (v1.0.10)', () => {
  it('returns baseIntervalMs from now as candidate time', () => {
    const schedule: CronSchedule = {
      kind: 'adaptive',
      baseIntervalMs: 15_000,
      minIntervalMs: 5_000,
      maxIntervalMs: 60_000,
    };
    expect(computeNextRunAtMs(schedule, now)).toBe(now + 15_000);
  });
});

describe('computePreviousRunAtMs — llm-trigger / adaptive return undefined', () => {
  it('llm-trigger returns undefined (no meaningful previous time)', () => {
    const schedule: CronSchedule = {
      kind: 'llm-trigger',
      promptTemplate: '',
      threshold: 0.5,
      cooldownMs: 1000,
      maxIntervalMs: 10000,
      initialIntervalMs: 5000,
    };
    expect(computePreviousRunAtMs(schedule, now)).toBeUndefined();
  });
  it('adaptive returns undefined', () => {
    const schedule: CronSchedule = {
      kind: 'adaptive',
      baseIntervalMs: 1000,
      minIntervalMs: 100,
      maxIntervalMs: 10000,
    };
    expect(computePreviousRunAtMs(schedule, now)).toBeUndefined();
  });
});

describe('clamp', () => {
  it('clamps to lower bound', () => {
    expect(clamp(2, 5, 10)).toBe(5);
  });
  it('clamps to upper bound', () => {
    expect(clamp(20, 5, 10)).toBe(10);
  });
  it('returns value when in range', () => {
    expect(clamp(7, 5, 10)).toBe(7);
  });
});
