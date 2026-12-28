/**
 * Tests for deterministicStagger (U2).
 */

import { describe, it, expect } from 'vitest';
import { deterministicStagger } from '../stagger';

describe('deterministicStagger', () => {
  it('returns 0 when staggerMs is 0', () => {
    expect(deterministicStagger(0, 'any-id')).toBe(0);
  });

  it('returns 0 when staggerMs is negative', () => {
    expect(deterministicStagger(-100, 'any-id')).toBe(0);
  });

  it('returns a value in [0, staggerMs)', () => {
    for (const id of ['a', 'bb', 'ccc', 'hello-world', 'job-001', 'job-002']) {
      const offset = deterministicStagger(10_000, id);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(10_000);
    }
  });

  it('is deterministic for the same jobId', () => {
    const a = deterministicStagger(5000, 'fixed-job-id');
    const b = deterministicStagger(5000, 'fixed-job-id');
    expect(a).toBe(b);
  });

  it('produces different values for different jobIds (probabilistic)', () => {
    const offsets = new Set<number>();
    for (let i = 0; i < 100; i++) {
      offsets.add(deterministicStagger(10_000, `job-${i}`));
    }
    // Very unlikely all 100 collide
    expect(offsets.size).toBeGreaterThan(1);
  });

  it('handles Unicode in jobId', () => {
    const offset = deterministicStagger(1000, '中文-job-测试');
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(1000);
  });

  it('handles empty string jobId', () => {
    const offset = deterministicStagger(1000, '');
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(1000);
  });
});
