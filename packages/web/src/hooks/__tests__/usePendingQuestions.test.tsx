/**
 * hooks/__tests__/usePendingQuestions.test.tsx — v1.0.37 / plan 147
 *
 * 守卫「全局待答问题清单」的轮询 hook：
 *
 *   G1 首帧就拉一次 ⇒ 待答问题进队列（弹窗能弹出来）
 *   G2 页面隐藏 ⇒ **不**拉（省电 + 不给 sidecar 加压）
 *   G3 页面重新可见 ⇒ 立刻补拉一次
 *   G4 拉取失败 ⇒ **不清空**已有清单（网络抖动不该让提示消失）
 *
 * ⭐ 这些用例是**行为级**的：断言的是「队列里有没有那条问题」，
 *   不是「源码里有没有某个字符串」。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { usePendingQuestions } from '../usePendingQuestions';
import askQuestionReducer from '../../store/slices/askQuestion.slice';

const mockListPendingQuestions = vi.hoisted(() =>
  vi.fn(async () => ({ questions: [] as any[] })),
);

vi.mock('../../services/http/gatewayService', () => ({
  listPendingQuestions: mockListPendingQuestions,
}));

const PENDING = {
  callId: 'call-hook-1',
  sessionKey: 'clawdao:employee:emp-1:task-1',
  employeeId: 'emp-1',
  projectPath: '/work/alpha',
  question: '要按 A 还是 B？',
  options: [{ label: 'A' }, { label: 'B' }],
  multiSelect: false,
  timeoutMs: 60_000,
  createdAt: Date.now(),
  expiresAt: null,
};

function makeStore() {
  return configureStore({
    reducer: { askQuestion: askQuestionReducer },
  });
}

function renderHookWithStore() {
  const store = makeStore();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return { store, ...renderHook(() => usePendingQuestions(), { wrapper }) };
}

/** 改 `document.visibilityState`（jsdom 里它是只读 getter）。 */
function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

beforeEach(() => {
  mockListPendingQuestions.mockReset();
  mockListPendingQuestions.mockResolvedValue({ questions: [] });
  setVisibility('visible');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePendingQuestions —— 待答清单轮询', () => {
  it('G1 首帧就拉一次，且问题进了弹窗队列（弹窗能弹出来）', async () => {
    mockListPendingQuestions.mockResolvedValue({ questions: [PENDING] });
    const { store } = renderHookWithStore();

    await waitFor(() => {
      expect(mockListPendingQuestions).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(store.getState().askQuestion.queue).toHaveLength(1);
    });
    expect(store.getState().askQuestion.queue[0].callId).toBe('call-hook-1');
    expect(store.getState().askQuestion.pending).toHaveLength(1);
  });

  it('G2 页面隐藏时不拉', async () => {
    vi.useFakeTimers();
    mockListPendingQuestions.mockResolvedValue({ questions: [] });
    renderHookWithStore();

    await vi.waitFor(() => expect(mockListPendingQuestions).toHaveBeenCalledTimes(1));
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mockListPendingQuestions).toHaveBeenCalledTimes(1);
  });

  it('G3 页面重新可见 ⇒ 立刻补拉一次', async () => {
    vi.useFakeTimers();
    mockListPendingQuestions.mockResolvedValue({ questions: [] });
    renderHookWithStore();

    await vi.waitFor(() => expect(mockListPendingQuestions).toHaveBeenCalledTimes(1));
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mockListPendingQuestions).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockListPendingQuestions).toHaveBeenCalledTimes(2);
  });

  it('G4 拉取失败 ⇒ 不清空已有清单（提示不消失）', async () => {
    mockListPendingQuestions.mockResolvedValueOnce({ questions: [PENDING] });
    const { store } = renderHookWithStore();
    await waitFor(() => {
      expect(store.getState().askQuestion.pending).toHaveLength(1);
    });

    mockListPendingQuestions.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    // 清单还在（没被清空）
    expect(store.getState().askQuestion.pending).toHaveLength(1);
  });
});
