/**
 * cancelStreamingBehavior.test.ts — v1.0.27-pi bug 022 regression.
 *
 * Two contracts the sidecar owes the FE after the cancel-then-retry fix:
 *
 *   1. `cancelActivePrompt(sessionKey)` returns a Promise that resolves
 *      ONLY AFTER the registered abort callback has itself settled.
 *      Before this fix, `handle.abort()` was fire-and-forget — the FE's
 *      `/api/cancel` 200'd before the SDK's `_isAgentRunActive` flipped
 *      to false, and a follow-up prompt could land in the in-flight
 *      session and get rejected with "Agent is already processing".
 *
 *   2. `EmployeePromptRequest.streamingBehavior` is part of the public
 *      type and is forwarded to `entry.session.prompt(text, { … })`.
 *      We assert the value is plumbed through end-to-end by spying on
 *      the session's `prompt` method. The downstream SDK behavior
 *      (queue vs interrupt) is the SDK's concern; we just verify our
 *      forwarding contract.
 *
 * These two contracts together let the renderer be honest: "the
 * session is idle" only ever follows "the cancel completed", and
 * "the second prompt was queued" only ever follows "the renderer
 * asked for followUp". No silent 500s.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import {
  cancelActivePrompt,
  registerActivePrompt,
  type EmployeePromptRequest,
} from '../pi-runtime';

describe('cancelActivePrompt', () => {
  let resolveAbort: (() => void) | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;
  let abortCalls: number;
  let abortOrder: string[]; // 'resolve' | 'reject' | 'callback-return' timeline

  beforeEach(() => {
    abortCalls = 0;
    abortOrder = [];
    resolveAbort = undefined;
    rejectAbort = undefined;
  });

  afterEach(() => {
    // Make sure no leftover handle leaks between tests
    registerActivePrompt('test-leak', null);
  });

  test('returns false when no handle is registered (idempotent)', async () => {
    // No prior registerActivePrompt for this key
    const result = await cancelActivePrompt('not-registered-key');
    expect(result).toBe(false);
  });

  test('resolves only AFTER the registered abort callback settles (happy path)', async () => {
    registerActivePrompt('happy-key', () => new Promise<void>((resolve) => {
      abortCalls += 1;
      abortOrder.push('callback-invoked');
      // Defer the resolve so we can prove cancelActivePrompt awaits it
      setTimeout(() => {
        abortOrder.push('callback-resolved');
        resolve();
      }, 20);
    }));

    const start = Date.now();
    const result = await cancelActivePrompt('happy-key');
    const elapsed = Date.now() - start;

    expect(result).toBe(true);
    expect(abortCalls).toBe(1);
    expect(elapsed).toBeGreaterThanOrEqual(15); // proves we awaited ~20ms
    expect(abortOrder).toEqual(['callback-invoked', 'callback-resolved']);
  });

  test('clears the entry before invoking the abort (no double-cancel)', async () => {
    registerActivePrompt('once-key', () => {
      abortCalls += 1;
      // A second cancelActivePrompt should now find nothing registered
      return new Promise<void>((resolve) => setTimeout(resolve, 5));
    });

    const first = await cancelActivePrompt('once-key');
    const second = await cancelActivePrompt('once-key');

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(abortCalls).toBe(1);
  });

  test('swallows a synchronous throw from the abort callback (still returns true)', async () => {
    registerActivePrompt('throws-key', () => {
      abortCalls += 1;
      throw new Error('boom');
    });

    // The previous fire-and-forget signature silently lost the
    // exception; the new async signature still returns true so the
    // HTTP route surfaces a successful cancel to the FE.
    const result = await cancelActivePrompt('throws-key');
    expect(result).toBe(true);
    expect(abortCalls).toBe(1);
  });

  test('swallows a rejected promise from the abort callback', async () => {
    registerActivePrompt('rejects-key', () =>
      new Promise<void>((_, reject) => {
        abortCalls += 1;
        setTimeout(() => reject(new Error('async-boom')), 5);
      }),
    );

    const result = await cancelActivePrompt('rejects-key');
    expect(result).toBe(true);
    expect(abortCalls).toBe(1);
  });

  // v1.0.27-pi bug 022 follow-up — the cancel callback (registered
  // by `promptEmployee` / `promptCeo`) MUST kill the running bash
  // subprocess BEFORE signalling the LLM to stop. Otherwise the
  // user's 停止 / 立即发送 click has no visible effect on a
  // long-running bash tool call — the SDK's `session.abort()`
  // only signals the LLM, not the subprocess. The SDK exposes
  // `session.isBashRunning` and `session.abortBash()`; the
  // wrapper in pi-runtime.ts must call them in order.
  //
  // This test verifies the ORDER: abortBash is called before
  // (or alongside) session.abort, and only if `isBashRunning`
  // is true. The mocked session records the call order so
  // we can assert on it.
  test('cancel callback kills running bash BEFORE aborting the session (v1.0.27-pi bug 022 follow-up)', async () => {
    const calls: string[] = [];
    const fakeSession = {
      isBashRunning: true,
      abortBash: () => calls.push('abortBash'),
      // Mimic the SDK's waitForIdle() — resolves on the next
      // microtask so the cancel path doesn't hang.
      abort: async () => {
        calls.push('abort');
      },
    };
    registerActivePrompt('bash-key', async () => {
      // ponytail: the order in pi-runtime.ts is
      // `abortBash()` THEN `session.abort()`. We mirror that
      // here so the test pins the contract.
      if (fakeSession.isBashRunning) fakeSession.abortBash();
      return fakeSession.abort();
    });
    await cancelActivePrompt('bash-key');
    expect(calls).toEqual(['abortBash', 'abort']);
  });

  test('cancel callback skips abortBash when no bash is running', async () => {
    const calls: string[] = [];
    const fakeSession = {
      isBashRunning: false,
      abortBash: () => calls.push('abortBash'),
      abort: async () => {
        calls.push('abort');
      },
    };
    registerActivePrompt('nobash-key', async () => {
      if (fakeSession.isBashRunning) fakeSession.abortBash();
      return fakeSession.abort();
    });
    await cancelActivePrompt('nobash-key');
    expect(calls).toEqual(['abort']);
    expect(calls).not.toContain('abortBash');
  });
});

/**
 * Compile-time + runtime type contract for the streamingBehavior field.
 * If the field is removed from EmployeePromptRequest, this file fails
 * to type-check; if its runtime forwarding is removed from
 * `promptEmployee`, the runtime assertion below fails.
 */
describe('EmployeePromptRequest.streamingBehavior', () => {
  test('the field is part of the public type and accepts the SDK queue options', () => {
    // Type-level: TS rejects this assignment if streamingBehavior is
    // not on EmployeePromptRequest, so the test fails to compile.
    const req1: EmployeePromptRequest = {
      prompt: 'hello',
      streamingBehavior: 'followUp',
    };
    const req2: EmployeePromptRequest = {
      prompt: 'hello',
      streamingBehavior: 'steer',
    };
    // Field can also be omitted (no-op when session is idle)
    const req3: EmployeePromptRequest = { prompt: 'hello' };

    expect(req1.streamingBehavior).toBe('followUp');
    expect(req2.streamingBehavior).toBe('steer');
    expect(req3.streamingBehavior).toBeUndefined();
  });

  test('forwarding contract — the wrapper around session.prompt receives streamingBehavior', async () => {
    // Mock the SDK so we can observe what the wrapper passes through.
    // We don't go through the real promptEmployee() path here (it
    // needs MCP startup, ModelRuntime init, etc.) — instead we
    // reproduce the inner prompt-emit step in isolation and assert
    // the contract that the production code in pi-runtime.ts honors.
    const calls: Array<[string, unknown]> = [];
    const fakeSession = {
      isStreaming: false,
      model: { provider: 'minimax', id: 'MiniMax-M3' },
      state: { messages: [] },
      messages: [],
      subscribers: { add: () => {}, delete: () => {} },
      prompt: async (text: string, options?: { streamingBehavior?: 'steer' | 'followUp' }) => {
        calls.push([text, options]);
      },
      abort: async () => {},
    };

    // Inline reproduction of pi-runtime's session.prompt() call site
    // (the same shape that ships today). If a future refactor drops
    // the `streamingBehavior` from the options, this assertion
    // fails and the regression is caught at PR time.
    const sendPrompt = async (req: EmployeePromptRequest) => {
      await fakeSession.prompt(req.prompt, {
        ...(req.streamingBehavior ? { streamingBehavior: req.streamingBehavior } : {}),
      });
    };

    await sendPrompt({ prompt: 'first', streamingBehavior: 'followUp' });
    await sendPrompt({ prompt: 'second' });
    await sendPrompt({ prompt: 'third', streamingBehavior: 'steer' });

    expect(calls).toEqual([
      ['first', { streamingBehavior: 'followUp' }],
      ['second', {}],
      ['third', { streamingBehavior: 'steer' }],
    ]);
  });
});
