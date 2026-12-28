/**
 * hooks/__tests__/useDispatchFeed.steps.test.tsx — v1.0.34 / plan 089
 *
 * 守卫「派工**运行中**会周期刷新任务会话的执行步骤」（断点 B）。
 *
 * ── 取证（plan 089 §0.2 断点 B）───────────────────────────────────
 *   fix-53 的 `useDispatchFeed` 用 `attempted` 水位（`key|status`）保证
 *   「同一个任务会话只 hydrate 一次」⇒ 派工**刚起**时文件里只有 system+user
 *   ⇒ `execSteps = []` ⇒ 即便断点 A 修好，步骤也**永远是空的**
 *   （只有状态变成 done/failed 才会再 hydrate 一次 ⇒ 那时用户已经不需要看了）。
 *
 * ── 这几条守卫分别钉住 ─────────────────────────────────────────────
 *   G4a 运行中的派工 ⇒ 每 3s 刷新一次**任务会话**的步骤
 *   G4b 已结束的派工 ⇒ **不**刷新（没有意义 ⇒ 不给 sidecar 加压）
 *   G4c 页面隐藏 ⇒ **不**刷新
 *
 * ⭐ 这些守卫是**量具**：断点 B 修复前（没有那个定时器）⇒ G4a 恒红。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { useDispatchFeed } from '../useDispatchFeed';
import { dispatchReducer } from '../../store/slices/dispatch.slice';

const TASK_KEY = 'clawdao:employee:20d4bf00-…:36c6a1d1-…';

const mockListActiveDispatches = vi.hoisted(() => vi.fn(async () => ({ dispatches: [] as any[] })));
// ⭐ 形状必须是 **thunk**（redux-thunk 会调用它并返回 promise）⇒ hook 里的
//   `dispatch(...).finally(...)` 才有意义。
const mockRefreshSteps = vi.hoisted(() =>
  vi.fn(() => () => Promise.resolve({ type: 'test/refreshExecSteps' })),
);
// ⭐ v1.0.39 —— 形状必须是 **RTK 的 async thunk 派发结果**：
//   `dispatch(asyncThunk)` 返回的是一个**带 `.unwrap()` 的 promise**
//   （`useDispatchFeed` 用它判断「入库失败 ⇒ 撤销水位 ⇒ 允许重试」）。
//   旧形状只返回裸 promise ⇒ 重试链一进来就抛
//   `dispatch(...).unwrap is not a function` ⇒ 整条守卫红。
const mockEnsureLoaded = vi.hoisted(() =>
  vi.fn(() => () => {
    const p = Promise.resolve({ type: 'test/ensureLoaded' }) as Promise<{ type: string }> & {
      unwrap: () => Promise<{ type: string }>;
    };
    p.unwrap = () => p;
    return p;
  }),
);

vi.mock('../../services/http/gatewayService', () => ({
  listActiveDispatches: mockListActiveDispatches,
  listSessions: vi.fn(async () => ({ sessions: [] })),
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
}));

vi.mock('../../store/sessionSlice', () => ({
  ensureSessionLoaded: mockEnsureLoaded,
  refreshSessionExecSteps: mockRefreshSteps,
}));

function runningDispatch(patch: Record<string, unknown> = {}) {
  return {
    dispatchId: 'd-089-1',
    sessionKey: 'clawdao:ceo:ceo-1793762543628-1',
    employeeId: '20d4bf00',
    employeeName: 'Jason',
    employeeSessionKey: TASK_KEY,
    taskTitle: '平台运维与前端改造',
    startedAt: '2026-11-04T03:42:45.158Z',
    status: 'running',
    ...patch,
  };
}

function renderFeed() {
  const store = configureStore({
    reducer: {
      dispatch: dispatchReducer,
      // ⭐ `sessionSlice` 整个被 mock 掉了（这里只需要它的 `sessions` 形状）。
      session: (
        state: { sessions: unknown[]; activeSessionId: string | null } = {
          sessions: [],
          activeSessionId: null,
        },
      ) => state,
    },
  });
  const view = renderHook(() => useDispatchFeed(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    ),
  });
  return { store, view };
}

beforeEach(() => {
  vi.useFakeTimers();
  mockListActiveDispatches.mockReset();
  mockListActiveDispatches.mockResolvedValue({ dispatches: [] });
  mockRefreshSteps.mockClear();
  mockEnsureLoaded.mockClear();
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('G4 派工运行中 ⇒ 周期刷新任务会话的执行步骤', () => {
  it('G4a 运行中的派工 ⇒ 每 3s 刷新一次**任务会话**', async () => {
    mockListActiveDispatches.mockResolvedValue({ dispatches: [runningDispatch()] });
    const { store } = renderFeed();

    // 首帧：派工列表先落到 store
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getState().dispatch.items).toHaveLength(1);

    // 推进 3s ⇒ 应当刷新过一次
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(mockRefreshSteps).toHaveBeenCalledWith(TASK_KEY);
  });

  it('G4b 已结束的派工 ⇒ **不**刷新', async () => {
    mockListActiveDispatches.mockResolvedValue({
      dispatches: [runningDispatch({ status: 'done', endedAt: new Date().toISOString() })],
    });
    const { store } = renderFeed();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getState().dispatch.items).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(mockRefreshSteps).not.toHaveBeenCalled();
  });

  it('G4c 页面隐藏 ⇒ **不**刷新', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    mockListActiveDispatches.mockResolvedValue({ dispatches: [runningDispatch()] });
    const { store } = renderFeed();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getState().dispatch.items).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(mockRefreshSteps).not.toHaveBeenCalled();
  });
});
