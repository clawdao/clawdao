/**
 * adaptiveRetryConfig — developer-only env knob resolution for the LLM
 * gateway's adaptive retry (ADR-027 amendment 2026-08-13: the
 * user-facing settings toggle was removed in favor of Vite env vars).
 */
import { describe, it, expect } from 'vitest';
import {
  resolveAdaptiveRetryMaxAttempts,
  LLM_AUTO_RETRY_ENV,
  LLM_MAX_RETRY_ENV,
} from './retry';

describe('resolveAdaptiveRetryMaxAttempts', () => {
  it('case 1: defaults to caller maxAttempts when no env is set', () => {
    expect(resolveAdaptiveRetryMaxAttempts(3, {})).toBe(3);
    expect(resolveAdaptiveRetryMaxAttempts(3)).toBe(3);
  });

  it('case 2: disabling values force 1 attempt (no retry)', () => {
    for (const v of ['0', 'false', 'off', 'no', ' FALSE ', 'Off']) {
      expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_AUTO_RETRY_ENV]: v })).toBe(1);
    }
  });

  it('case 3: enabling / unrecognized toggle values keep retry on', () => {
    for (const v of ['1', 'true', 'on', 'yes', 'whatever']) {
      expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_AUTO_RETRY_ENV]: v })).toBe(3);
    }
  });

  it('case 4: max-attempts env overrides caller value and clamps to 1-10', () => {
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: '5' })).toBe(5);
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: '1' })).toBe(1);
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: '99' })).toBe(10);
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: '0' })).toBe(1);
  });

  it('case 5: invalid max-attempts env falls back to caller value', () => {
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: 'abc' })).toBe(3);
    expect(resolveAdaptiveRetryMaxAttempts(3, { [LLM_MAX_RETRY_ENV]: '' })).toBe(3);
  });

  it('case 6: disable toggle wins over max-attempts env', () => {
    expect(
      resolveAdaptiveRetryMaxAttempts(3, {
        [LLM_AUTO_RETRY_ENV]: '0',
        [LLM_MAX_RETRY_ENV]: '7',
      }),
    ).toBe(1);
  });
});
