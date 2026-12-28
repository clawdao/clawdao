// @vitest-environment jsdom
/**
 * useCeoChat.busyRetry.test.ts — v1.0.27-pi bug 022 regression.
 *
 * After the user clicks 停止 on a previous turn, the SDK's
 * `_isAgentRunActive` may still be true for a few ms while the
 * server unwinds. The next prompt would land in the in-flight
 * session and be rejected with `Agent is already processing`.
 *
 * The fix lives in `useCeoChat.send` (apps/desktop/src/stage/hooks/useCeoChat.ts):
 *   1. First `classifyIntent` call goes through unchanged.
 *   2. If it throws `GatewayBusyError`, the placeholder is patched
 *      to "⏸ 已加入队列" and the call is re-issued with
 *      `streamingBehavior: 'followUp'`.
 *   3. The retry's `result` is returned so downstream code paths
 *      (tasks / scheduled / delegations) keep working.
 *
 * These tests pin all three contracts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { GatewayBusyError } from '../../../services/adapters/agent-server';

// Mock the redux hooks so we can observe the dispatched actions.
const dispatchSpy = vi.fn();
const fakeEmployees = [{ id: 'ceo-1', name: 'Alex', isCEO: true } as any];
const fakeMessages: any[] = [];

vi.mock('../../../store/hooks', () => ({
  useAppDispatch: () => dispatchSpy,
  // All selectors return the corresponding fake value via the
  // `useAppSelector((s) => s.x)` form; useCeoChat also reads
  // messages / activeSession / employees / modelState. Any unknown
  // selector falls through to `undefined` which is fine because
  // the hook treats absent data defensively.
  useAppSelector: (selector: any) => {
    if (typeof selector === 'function') {
      const s = {
        ceoChat: { messages: fakeMessages, activeSessionId: 'session-1' },
        employee: { items: fakeEmployees },
        model: { entries: [], activeModelIds: [] },
      };
      try {
        return selector(s);
      } catch {
        return undefined;
      }
    }
    return undefined;
  },
}));

// Stub out the ceo-chat-service helpers we don't want to actually run.
vi.mock('../../services/ceo-chat-service', () => ({
  getCeoEmployee: (employees: any[]) => employees.find((e) => e.isCEO) ?? null,
  runMemoryFallback: vi.fn(async () => ({ handled: false })),
}));

// Mock the classifyIntent entry point so we can simulate the
// "first call busy, second call ok" sequence deterministically.
const classifyIntentSpy = vi.fn();
vi.mock('../../services/intent-classifier', () => ({
  classifyIntent: (...args: any[]) => classifyIntentSpy(...args),
}));

// Stub out the task/thunk helpers that the hook would otherwise
// pull in via dynamic import. The skillRegistry pulls in the
// full module transitively through ceo-chat-service → skills, so
// we have to either expose every named export or use the
// importOriginal helper to keep the real factories around (which
// is fine — the test never invokes them; it only needs the
// factories to be importable so the module evaluation succeeds).
// ⚠️⚠️ 这里必须用**字符串**路径，不能写成 `vi.mock(import('...'), factory)`
//   —— 已实测（plan 065 Δ133，2026-10-01）：在 apps/desktop 的 vitest 1.6.1 下，
//   `vi.mock(import(...))` 会让 mocker 把一个 Promise 当成模块 id 去
//   `normalizeRequestId`，抛 `TypeError: id.replace is not a function`。
//
//   后果**不是**这个文件红，而是整个文件**收集到 0 条用例**然后「通过」——
//   下面这 9 条断言（CEO 忙重试用例）全部静默失效，退出码 0，CI 判绿。
//   本仓只有这一个文件用过该写法，别的文件都不受影响，所以它一直没被发现。
//
//   已验证：改成字符串路径后本文件 9/9 通过。**别改回去。**
vi.mock('../../../services/skills/schedulingTools', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    // Replace the actual side-effecting functions with no-ops so the
    // test doesn't try to call out to the LLM.
    scheduleTask: vi.fn(async () => ({ name: 'mock-task' })),
    listScheduledTasks: vi.fn(async () => []),
    cancelScheduledTask: vi.fn(async () => true),
  };
});
vi.mock('../../../features/task-center/taskCenter.thunks', async (importOriginal) => {
  const actual: any = await importOriginal();
  // Keep every thunk (and its RTK .pending/.fulfilled/.rejected
  // metadata) so the slice's extraReducers builder can still wire
  // up its cases. Only swap the side-effecting function form of
  // `loadScheduledTasks` for a no-op so the test doesn't dispatch
  // into the real store.
  return {
    ...actual,
    loadScheduledTasks: Object.assign(
      vi.fn(() => ({ type: 'noop' })),
      {
        pending: actual.loadScheduledTasks.pending,
        fulfilled: actual.loadScheduledTasks.fulfilled,
        rejected: actual.loadScheduledTasks.rejected,
      },
    ),
  };
});

import { useCeoChat } from '../useCeoChat';

beforeEach(() => {
  dispatchSpy.mockClear();
  classifyIntentSpy.mockReset();
});

describe('useCeoChat.send — v1.0.27-pi bug 022 cancel-then-retry', () => {
  it('catches GatewayBusyError and re-issues the call with streamingBehavior=followUp', async () => {
    // First call → SDK still busy. Second call → succeeds.
    classifyIntentSpy
      .mockRejectedValueOnce(
        new GatewayBusyError("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."),
      )
      .mockResolvedValueOnce({
        type: 'LLM_FALLBACK',
        params: {},
        confidence: 1,
        reply: 'Queued reply — late but here',
        llmCalled: true,
      } as any);

    const { result } = renderHook(() => useCeoChat());

    await act(async () => {
      await result.current.send('请再发一次');
    });

    // First attempt had no streamingBehavior; second had 'followUp'.
    expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
    expect(classifyIntentSpy.mock.calls[0][1].streamingBehavior).toBeUndefined();
    expect(classifyIntentSpy.mock.calls[1][1].streamingBehavior).toBe('followUp');
  });

  // v1.0.27-pi bug 022 follow-up — the OLD "patches the
  // placeholder to ⏸ 已加入队列" test is removed. The new
  // queue model doesn't patch the placeholder; the message
  // goes to `pendingQueue` and the QueueIndicator above the
  // input shows the queue. The retry-with-followUp test below
  // exercises the same GatewayBusyError → followUp path
  // through the queue model.

  it('forwards the real reply once the retry succeeds', async () => {
    classifyIntentSpy
      .mockRejectedValueOnce(
        new GatewayBusyError("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."),
      )
      .mockResolvedValueOnce({
        type: 'LLM_FALLBACK',
        params: {},
        confidence: 1,
        reply: 'final reply from queued turn',
        llmCalled: true,
      } as any);

    const { result } = renderHook(() => useCeoChat());

    await act(async () => {
      await result.current.send('test 2');
    });

    // Final updateCeoMessage for the placeholder should contain the
    // retry's real reply, NOT the queueing patch copy.
    const finalUpdate = [...dispatchSpy.mock.calls]
      .map((c) => c[0])
      .filter((a) => a?.type === 'ceoChat/updateCeoMessage')
      .pop();
    expect(finalUpdate).toBeDefined();
    expect(finalUpdate.payload.content).toBe('final reply from queued turn');
  });

  it('does NOT retry on non-busy errors (e.g. network failure) — let the catch path run', async () => {
    classifyIntentSpy.mockRejectedValueOnce(new Error('connection refused'));

    const { result } = renderHook(() => useCeoChat());

    await act(async () => {
      await result.current.send('test 3');
    });

    expect(classifyIntentSpy).toHaveBeenCalledTimes(1);
    // ponytail: v1.0.32 — error path now updates the existing
    // placeholder via `updateCeoMessage({id: pendingId, content:
    // '处理失败: …', status: 'failed'})` instead of appending a
    // second `addCeoMessage` bubble. The user-reported bug was
    // "the last execution result is lost": the previous path
    // left the empty placeholder behind and the user saw a
    // duplicate error message below it. Now both messages
    // collapse into the same bubble.
    const failedPatch = dispatchSpy.mock.calls
      .map((c) => c[0])
      .find(
        (a) =>
          a?.type === 'ceoChat/updateCeoMessage' &&
          typeof a?.payload?.content === 'string' &&
          a.payload.content.includes('处理失败') &&
          a.payload.id &&
          a.payload.status === 'failed',
      );
    expect(failedPatch).toBeDefined();
  });

  // v1.0.27-pi bug 022 — when the user clicks 停止, the LLM stream
  // throws `TypeError: Fetch is aborted` (Chrome 100+). Before this
  // fix, the catch fell through to the `处理失败` branch because the
  // abort detector only matched `Failed to fetch` / `NetworkError`.
  // Now the detector includes `Fetch is aborted` so the placeholder
  // is marked as stopped (not as a failed message).
  describe('v1.0.27-pi bug 022 — stop button no longer shows 处理失败: Fetch is aborted', () => {
    it('Chrome-style "TypeError: Fetch is aborted" is treated as a stop, not a failure', async () => {
      const abortErr = Object.assign(new Error('Fetch is aborted'), { name: 'TypeError' });
      classifyIntentSpy.mockRejectedValueOnce(abortErr);

      const { result } = renderHook(() => useCeoChat());

      await act(async () => {
        await result.current.send('test abort');
      });

      // Should NOT have shown "处理失败"
      const failedAdd = dispatchSpy.mock.calls
        .map((c) => c[0])
        .find(
          (a) =>
            a?.type === 'ceoChat/addCeoMessage' &&
            typeof a?.payload?.content === 'string' &&
            a.payload.content.includes('处理失败'),
        );
      expect(failedAdd).toBeUndefined();

      // SHOULD have dispatched either setMessageStopped (if a
      // placeholder exists) or the fall-back "⏹ 已停止" message.
      const stoppedPatch = dispatchSpy.mock.calls
        .map((c) => c[0])
        .find(
          (a) =>
            a?.type === 'ceoChat/setMessageStopped' ||
            (a?.type === 'ceoChat/addCeoMessage' &&
              typeof a?.payload?.content === 'string' &&
              a.payload.content.includes('已停止')),
        );
      expect(stoppedPatch).toBeDefined();
    });

    it('DOMException AbortError (name="AbortError") is treated as a stop, not a failure', async () => {
      const abortErr = Object.assign(new Error('This operation was aborted'), {
        name: 'AbortError',
      });
      classifyIntentSpy.mockRejectedValueOnce(abortErr);

      const { result } = renderHook(() => useCeoChat());

      await act(async () => {
        await result.current.send('test abort 2');
      });

      const failedAdd = dispatchSpy.mock.calls
        .map((c) => c[0])
        .find(
          (a) =>
            a?.type === 'ceoChat/addCeoMessage' &&
            typeof a?.payload?.content === 'string' &&
            a.payload.content.includes('处理失败'),
        );
      expect(failedAdd).toBeUndefined();
    });
  });

  // v1.0.27-pi bug 022 follow-up — the user reported that after
  // clicking 停止, the new "继续" send was eaten silently. Root
  // cause: `if (processingRef.current) return;` blocked new sends
  // during the 1-2s window while the cancelled turn's
  // `await classifyIntent` was still pending (waiting on the
  // server's cancel + the SDK's `_isAgentRunActive` to flip).
  //
  // The fix: drop the early-return; let a new send enqueue. The
  // hook's pendingQueue holds the message; the next turn's
  // finally drains the queue (auto-fires the next message with
  // `streamingBehavior: 'followUp'`). The host (CeoChat) renders
  // a small indicator above the input showing the queue and
  // offering 立即发送 (steer) / × buttons.
  describe('v1.0.27-pi bug 022 follow-up — message-queue model', () => {
    it('a new send while isProcessing is ENQUEUED (not silently dropped)', async () => {
      // First send: never resolves (simulates the 1-2s cancel
      // unwind). The second send lands while the first is still
      // hanging. With the old code, the second was eaten by
      // `if (processingRef.current) return;`. With the new code,
      // the second is enqueued and `classifyIntent` is NOT called
      // (it'll be called when the first send's finally drains
      // the queue).
      let resolveFirst: (v: any) => void = () => {};
      const firstPromise = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      classifyIntentSpy
        .mockReturnValueOnce(firstPromise as any)
        .mockResolvedValueOnce({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'queued reply',
          llmCalled: true,
        } as any);

      const { result } = renderHook(() => useCeoChat());

      // First send — never resolves in this test; simulates the
      // post-cancel await.
      act(() => {
        result.current.send('first msg');
      });

      // Second send — should be ENQUEUED, not dropped. After my
      // second `send()` call returns, the queue should have 1
      // entry.
      await act(async () => {
        await result.current.send('继续');
      });

      // The second call was enqueued, not directly sent — so
      // classifyIntent was called exactly ONCE (for the first
      // send, which is still hanging).
      expect(classifyIntentSpy).toHaveBeenCalledTimes(1);

      // The hook's public surface exposes the queue.
      expect(result.current.pendingQueue).toHaveLength(1);
      expect(result.current.pendingQueue[0].text).toBe('继续');

      // Resolve the first send. The finally drains the queue:
      // the queued "继续" is fired with `streamingBehavior:
      // 'followUp'`. classifyIntent is now called twice.
      await act(async () => {
        resolveFirst({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'first reply',
          llmCalled: true,
        } as any);
      });

      // Wait for the microtask-scheduled drain to complete.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
      expect(classifyIntentSpy.mock.calls[1][0]).toBe('继续');
      expect(classifyIntentSpy.mock.calls[1][1]?.streamingBehavior).toBe('followUp');
    });

    it('a stale in-flight send\'s finally does NOT clobber the new send\'s processing state', async () => {
      // Two concurrent sends. The first one finishes LATER than
      // the second one. The first one's finally must NOT set
      // isProcessing=false (which would cancel the new send's
      // spinner / clear the gate). With the new queue model,
      // the second send is enqueued (not a direct call), so the
      // first send's finally clearing state doesn't affect
      // anything — there's no "second cycle" yet. The drain
      // fires the queued send when the first finally completes.
      let resolveFirst: (v: any) => void = () => {};
      const firstPromise = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      classifyIntentSpy
        .mockReturnValueOnce(firstPromise as any)
        .mockResolvedValueOnce({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'second reply',
          llmCalled: true,
        } as any);

      const { result } = renderHook(() => useCeoChat());

      // Start first send (will hang).
      act(() => {
        result.current.send('first');
      });

      // Second send while busy — enqueued.
      await act(async () => {
        await result.current.send('second');
      });
      expect(result.current.pendingQueue).toHaveLength(1);

      // Now resolve the first send. Its finally:
      //   1. clears processingRef (the cycle is current)
      //   2. drains the queue → fires the queued "second" via
      //      _runSendCycle with 'followUp'
      await act(async () => {
        resolveFirst({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'first reply (late)',
          llmCalled: true,
        } as any);
      });
      // The drain is scheduled via Promise.resolve().then(); give
      // the microtask queue a few ticks to flush.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // No state flicker: the queue drained successfully and
      // the second send was accepted. We assert indirectly via
      // the call count (2: one for the original first, one for
      // the drained second).
      expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
      expect(result.current.pendingQueue).toHaveLength(0);
    });

    it('steerNext pops the queue head, aborts the current turn, and fires the next send', async () => {
      // First send: never resolves (simulates a long-running
      // turn). User queues "interrupt" then clicks 立即发送.
      // The cancel + drain should call classifyIntent again
      // with the queued text + followUp.
      let resolveFirst: (v: any) => void = () => {};
      const firstPromise = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      classifyIntentSpy
        .mockReturnValueOnce(firstPromise as any)
        .mockResolvedValueOnce({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'steered reply',
          llmCalled: true,
        } as any);

      const { result } = renderHook(() => useCeoChat());

      act(() => {
        result.current.send('long turn');
      });
      // Queue "interrupt"
      await act(async () => {
        await result.current.send('interrupt now');
      });
      expect(result.current.pendingQueue).toHaveLength(1);

      // Click 立即发送 → steerNext. The head is popped
      // immediately, then the cancel kicks off, then a microtask
      // schedules the cycle.
      await act(async () => {
        await result.current.steerNext();
      });
      expect(result.current.pendingQueue).toHaveLength(0);

      // Flush the microtask queue (the cancel + drain schedule).
      // We need several `await Promise.resolve()` ticks because
      // the drain's `_runSendCycle` is itself async — its
      // `await classifyIntent(...)` is a microtask, and the
      // follow-on finally block is another microtask.
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });

      // Resolve the first send so the new cycle's await settles.
      await act(async () => {
        resolveFirst({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'first reply (cancelled)',
          llmCalled: true,
        } as any);
      });
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });

      // The drain fired the queued "interrupt now" via
      // classifyIntent. v1.0.27-pi bug 022 follow-up — steerNext
      // uses `streamingBehavior: 'steer'` (not 'followUp') so
      // the SDK delivers the new message BEFORE the next LLM
      // call. Combined with the server-side `entry.session.
      // abortBash()` (called inside the abort callback), this
      // actually interrupts the running tool — see
      // pi-runtime.ts for the cancel-with-abortBash wiring.
      expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
      const lastCall = classifyIntentSpy.mock.calls[1];
      expect(lastCall[0]).toBe('interrupt now');
      expect(lastCall[1]?.streamingBehavior).toBe('steer');
    });

    it('removeFromQueue drops a specific entry without firing it', async () => {
      let resolveFirst: (v: any) => void = () => {};
      const firstPromise = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      classifyIntentSpy.mockReturnValueOnce(firstPromise as any);

      const { result } = renderHook(() => useCeoChat());

      act(() => {
        result.current.send('long');
      });
      await act(async () => {
        await result.current.send('will be dropped');
      });
      await act(async () => {
        await result.current.send('will run');
      });
      expect(result.current.pendingQueue).toHaveLength(2);

      // Drop the head (the "will be dropped" entry).
      const droppedId = result.current.pendingQueue[0].id;
      act(() => {
        result.current.removeFromQueue(droppedId);
      });
      expect(result.current.pendingQueue).toHaveLength(1);
      expect(result.current.pendingQueue[0].text).toBe('will run');

      // Resolve the first send; the queue drains the remaining
      // entry.
      await act(async () => {
        resolveFirst({
          type: 'LLM_FALLBACK',
          params: {},
          confidence: 1,
          reply: 'first reply',
          llmCalled: true,
        } as any);
      });
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });

      // classifyIntent was called twice (first + drained "will
      // run"). The dropped entry was never sent.
      expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
      const lastCall = classifyIntentSpy.mock.calls[1];
      expect(lastCall[0]).toBe('will run');
    });
  });
});
