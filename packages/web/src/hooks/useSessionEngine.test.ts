// @vitest-environment jsdom
/**
 * useSessionEngine 单元测试 — v1.0.26
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSessionEngine } from './useSessionEngine';
import { resetThreadManager } from '../services/session-engine/singleton';

let testCounter = 0;
function uid(): string { testCounter++; return `s-${testCounter}`; }

function createSendFn(delay = 0) {
  return (_sid: string, _text: string, _onEvent: unknown, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      const timer = setTimeout(() => {
        if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
        else resolve();
      }, delay);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
}

describe('useSessionEngine', () => {
  beforeEach(() => { resetThreadManager(); });

  it('creates engine on first sendMessage', async () => {
    const sendFn = vi.fn(createSendFn());
    const { result } = renderHook(() => useSessionEngine(sendFn));
    const sid = uid();
    await act(async () => { await result.current.sendMessage(sid, 'Hi'); });
    expect(sendFn).toHaveBeenCalledTimes(1);
  });

  it('tracks processing state', async () => {
    const sendFn = createSendFn(200);
    const { result } = renderHook(() => useSessionEngine(sendFn));
    const sid = uid();
    const sendPromise = result.current.sendMessage(sid, 'Slow');
    await waitFor(() => { expect(result.current.isProcessing(sid)).toBe(true); });
    await act(async () => { await sendPromise; });
    expect(result.current.isProcessing(sid)).toBe(false);
  });

  it('supports abort', async () => {
    // Test directly with SessionEngine to verify abort works at core level
    const { SessionEngine } = await import('../services/session-engine/engine');
    const events: unknown[] = [];
    const engine = new SessionEngine(
      { sessionId: 'test-abort', agentIds: [], onEvent: (e) => events.push(e) },
      createSendFn(5000),
    );
    engine.start();

    const sendPromise = engine.sendMessage('Abort me');
    engine.abortCurrentMessage();

    await expect(sendPromise).rejects.toThrow();
    expect(engine.status).toBe('idle');
  });

  it('supports cleanup', () => {
    const { result } = renderHook(() => useSessionEngine());
    act(() => { result.current.cleanup(uid()); });
    expect(result.current.activeSessions).toHaveLength(0);
  });

  it('works without sendFn', async () => {
    const { result } = renderHook(() => useSessionEngine());
    await act(async () => { await result.current.sendMessage(uid(), 'No sendFn'); });
    expect(result.current.isProcessing('x')).toBe(false);
  });
});
