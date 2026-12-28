/**
 * useProjectRuntime.test.tsx — Plan fix-01 (v1.0.29) · hotfix-5
 *
 * 2026-09-10 hotfix-5 regression lock. Previously
 * `useProjectRuntime` only accepted `string`, so callers that
 * wanted to show an empty state when no app was bound had to
 * choose between:
 *
 *   (a) skip the hook when unbound (works while the hook is
 *       never called, but the moment the bound/unbound
 *       transition happens React sees the hook count change
 *       and throws "Rendered more hooks than during the
 *       previous render" — exactly what `CurrentAppTab` hit
 *       the moment chip selection started driving the dock);
 *
 *   (b) call the hook with a fake path string (fires a real
 *       IPC for a non-existent project).
 *
 * `null` is the only correct answer. The hook now accepts
 * `string | null` and short-circuits every side effect when
 * the path is null while keeping the hook count stable.
 *
 * These tests pin:
 *   1. `useProjectRuntime(null)` is safe (no side effects,
 *      runState === 'stopped').
 *   2. Switching the path from `null` to a real string and
 *      back does not change the hook count.
 *   3. `start()` / `stop()` are no-ops when path is null.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { NO_START_COMMAND_ERROR, useProjectRuntime } from '../useProjectRuntime';

// `useProjectRuntime` imports `listen` from @tauri-apps/api/event
// and `getProjectRuntimeState` / `startProject` / `stopProject`
// from ./runtime (which in turn invoke Tauri commands). Mock the
// surface we touch so the test doesn't need a Tauri runtime.
const listenMock = vi.fn(async () => () => {});
const getProjectRuntimeStateMock = vi.fn(async () => null);
const startProjectMock = vi.fn(async () => true);
const stopProjectMock = vi.fn(async () => true);

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args),
  emit: vi.fn(),
}));

vi.mock('../runtime', () => ({
  RUNTIME_EVENT: 'project:runtime:state',
  getProjectRuntimeState: (...args: unknown[]) => getProjectRuntimeStateMock(...args),
  startProject: (...args: unknown[]) => startProjectMock(...args),
  stopProject: (...args: unknown[]) => stopProjectMock(...args),
}));

beforeEach(() => {
  listenMock.mockClear();
  getProjectRuntimeStateMock.mockClear();
  startProjectMock.mockClear();
  stopProjectMock.mockClear();
});

describe('useProjectRuntime — null path (hotfix-5)', () => {
  it('returns runState=stopped and fires no side effects when path is null', () => {
    const { result } = renderHook(() => useProjectRuntime(null));
    expect(result.current.runState).toBe('stopped');
    expect(result.current.pid).toBeNull();
    expect(result.current.entryUrl).toBeNull();
    expect(result.current.error).toBeNull();
    // No IPC: neither Tauri command nor event listener
    // should be touched when the dock is empty.
    expect(getProjectRuntimeStateMock).not.toHaveBeenCalled();
    expect(listenMock).not.toHaveBeenCalled();
  });

  it('start() and stop() are no-ops when path is null', async () => {
    const { result } = renderHook(() => useProjectRuntime(null));
    const started = await result.current.start();
    expect(started).toBe(false);
    await result.current.stop();
    expect(startProjectMock).not.toHaveBeenCalled();
    expect(stopProjectMock).not.toHaveBeenCalled();
  });

  it('switching from null → path → null does not change the hook count', () => {
    // The exact transition that crashed CurrentAppTab before
    // hotfix-5. Before the fix, the empty-state branch
    // returned before calling useProjectRuntime; the moment
    // the user picked an app in the chip, the next render
    // called useProjectRuntime and React threw "Rendered more
    // hooks than during the previous render". With the fix,
    // the hook is called on every render and the count is
    // stable across the transition. We can't observe the hook
    // count directly, but we can verify the renderHook wrapper
    // doesn't throw the React-Dev-mode "Rendered more hooks"
    // error during this sequence — which is the actual
    // regression we care about.
    const { result, rerender } = renderHook(
      ({ path }: { path: string | null }) => useProjectRuntime(path),
      { initialProps: { path: null as string | null } },
    );
    expect(result.current.runState).toBe('stopped');
    rerender({ path: '/Users/me/app' });
    expect(getProjectRuntimeStateMock).toHaveBeenCalledWith('/Users/me/app');
    rerender({ path: null });
    expect(result.current.runState).toBe('stopped');
  });

  it('path null → /Users/me/app triggers the recovery IPC exactly once', () => {
    // Recovery: only happens on the first transition, not on
    // re-render while the same path is bound.
    const { rerender } = renderHook(
      ({ path }: { path: string | null }) => useProjectRuntime(path),
      { initialProps: { path: null as string | null } },
    );
    expect(getProjectRuntimeStateMock).not.toHaveBeenCalled();
    rerender({ path: '/Users/me/app' });
    expect(getProjectRuntimeStateMock).toHaveBeenCalledTimes(1);
    rerender({ path: '/Users/me/app' });
    expect(getProjectRuntimeStateMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * ⭐ 2026-12-07：真机上报「点启动毫无反应」——
 * `project_start` 回 400 时 `start()` 直接 reject，而调用点是
 * `void runtime.start()` / `await runtime.start()`（无 catch）
 * ⇒ unhandledrejection，UI 一声不吭。
 * 现在 `start()` **不许 reject**，失败必须写进 `error` 状态。
 */
describe('useProjectRuntime — 启动失败必须看得见（2026-12-07）', () => {
  const startingDto = {
    path: '/p',
    state: 'starting' as const,
    pid: 4242,
    port: null,
    entryUrl: null,
    startedAt: '2026-12-07T00:00:00Z',
    error: null,
  };

  it('⭐ start() 抛错 ⇒ 不 reject、runState=error、error 带真实原因', async () => {
    startProjectMock.mockImplementationOnce(async () => {
      throw new Error('端口 8787（被 node 占用）已被其它程序占用');
    });
    const { result } = renderHook(() => useProjectRuntime('/p'));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.start();
    });

    expect(ok).toBe(false);
    expect(result.current.runState).toBe('error');
    expect(result.current.error).toContain('已被其它程序占用');
  });

  it('⭐ 没有启动脚本（startProject 回 null）⇒ error 用统一文案', async () => {
    startProjectMock.mockImplementationOnce(async () => null);
    const { result } = renderHook(() => useProjectRuntime('/p'));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.start();
    });

    expect(ok).toBe(false);
    expect(result.current.runState).toBe('error');
    expect(result.current.error).toBe(NO_START_COMMAND_ERROR);
  });

  it('⭐ 启动成功 ⇒ 状态取自 project_start 返回值，并轮询到 running（事件无人发射）', async () => {
    startProjectMock.mockImplementationOnce(async () => startingDto);
    const { result } = renderHook(() => useProjectRuntime('/p'));

    await act(async () => {
      await result.current.start();
    });
    expect(result.current.runState).toBe('starting');
    expect(result.current.pid).toBe(4242);

    // 轮询周期 1s ⇒ 给它一个真实 tick。
    getProjectRuntimeStateMock.mockImplementation(async () => ({
      ...startingDto,
      state: 'running',
      port: 8787,
      entryUrl: 'http://localhost:8787/',
    }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1200));
    });

    expect(result.current.runState).toBe('running');
    expect(result.current.entryUrl).toBe('http://localhost:8787/');
    // 还原默认实现，别影响后面的用例。
    getProjectRuntimeStateMock.mockImplementation(async () => null);
  }, 10000);
});
