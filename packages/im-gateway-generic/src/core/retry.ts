/**
 * v1.0.29 — Retry with exponential backoff. Centralized in the
 * runtime so every adapter that goes through this path gets the
 * same retry policy.
 *
 * Policy: 3 attempts, delays 0 / 2s / 4s. The first attempt
 * fires immediately; if it fails, retry 2s later; if that fails,
 * retry 4s later. After 3 attempts the runtime emits a `failed`
 * status event and gives up.
 *
 * The first attempt's 0ms delay means "no delay", not "fire in
 * parallel" — the loop is strictly sequential. Adapters that want
 * zero-delay retries can just set the first delay to 0 (which is
 * the default).
 */

import type { SendResult } from './types.js';

export interface RetryPolicy {
  /** Maximum number of attempts (1 = no retry, 3 = 2 retries). */
  maxAttempts: number;
  /** Delays before each attempt, in ms. Length must equal
   *  `maxAttempts`. `delays[0]` is the delay before the first
   *  attempt (typically 0). */
  delays: number[];
}

export const defaultRetryPolicy: RetryPolicy = {
  maxAttempts: 3,
  delays: [0, 2000, 4000],
};

/** Run `send` under `policy`. Returns the final SendResult.
 *  If all attempts fail (or throw), the last result is returned;
 *  if no result was ever produced (all throws), returns a synthetic
 *  `ok: false` result with the last error message. */
export async function withRetry(
  send: (attempt: number) => Promise<SendResult>,
  policy: RetryPolicy = defaultRetryPolicy,
  /** Test seam — set to skip delays in unit tests. */
  noDelay: boolean = false,
): Promise<SendResult> {
  let lastResult: SendResult | undefined;
  let lastError: unknown;

  for (let attempt = 0; attempt < policy.maxAttempts; attempt++) {
    const delay = policy.delays[attempt] ?? 0;
    if (delay > 0 && !noDelay) {
      await new Promise((r) => setTimeout(r, delay));
    }
    try {
      const result = await send(attempt + 1);
      lastResult = result;
      // Early exit on success — the runtime's loop terminates
      // here, no need to retry.
      if (result.ok) {
        return result;
      }
    } catch (err) {
      lastError = err;
    }
  }

  // All attempts failed. Return the last result if we have one;
  // otherwise synthesize from the last thrown error.
  if (lastResult) return lastResult;
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  return {
    ok: false,
    accepted: false,
    reason: `send threw: ${message}`,
  };
}
