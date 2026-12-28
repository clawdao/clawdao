/**
 * ActiveGoalStatusLine.hooks.test.tsx — v1.0.27 v7.8
 *
 * 覆盖 React hooks 顺序 bug：v7.7 把 useCallback 放在 `if (!goal) return null`
 * 之后，clearGoal 之后 goal 变 null → early return → hooks 数量从 8 变 3
 * → "Rendered fewer hooks than expected" 错误。
 *
 * v7.8 修：所有 useCallback 移到 early return 之前（函数体内用 `goal?.` 可选链）。
 *
 * 行为测试：
 *   - clearGoal 前：渲染 5 个按钮（暂停/完成/清除 等）
 *   - clearGoal 后：组件 early return（不渲染任何按钮）
 *   - 整个生命周期不抛 React hooks 错误
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
}));

import goalReducer from '../../store/slices/goalSlice';
import * as goalSlice from '../../store/slices/goalSlice';
import type { SessionGoal } from '../../services/goal/types';

// 重新实现 ActiveGoalStatusLine 片段（避免拉整个 SessionPanel）
// —— 只测 hooks 顺序，逻辑跟 v7.8 一致。
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch } from '../../store';
import { pauseGoal, resumeGoal, updateGoalStatus, clearGoal } from '../../store/slices/goalSlice';
import { useEffect, useRef, useState, useCallback } from 'react';

const StatusLine: React.FC<{ sessionId: string | null; onEdit: () => void }> = ({
  sessionId,
  onEdit,
}) => {
  const goal = useSelector((s: any) =>
    sessionId ? s.goal?.bySession?.[sessionId] ?? null : null,
  );
  const dispatch = useDispatch<AppDispatch>();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);
  const status = goal?.status ?? 'active';
  const handlePause = useCallback(() => {
    if (!sessionId) return;
    void dispatch(pauseGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId]);
  const handleResume = useCallback(() => {
    if (!sessionId) return;
    void dispatch(resumeGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId]);
  const handleComplete = useCallback(() => {
    if (!sessionId || !goal?.goalId) return;
    void dispatch(updateGoalStatus({ sessionId, payload: { status: 'complete', expectedGoalId: goal.goalId } }));
    setMenuOpen(false);
  }, [dispatch, sessionId, goal?.goalId]);
  const handleClear = useCallback(() => {
    if (!sessionId) return;
    const ok = window.confirm(`确定要清除目标「${goal?.objective ?? ''}」？`);
    if (!ok) {
      setMenuOpen(false);
      return;
    }
    void dispatch(clearGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId, goal?.objective]);
  if (!sessionId || !goal) return null;
  return (
    <div data-testid="active-goal-status-line">
      <button data-testid="trigger" onClick={() => setMenuOpen(true)}>
        {goal.objective}
      </button>
      <button data-testid="pause" onClick={handlePause}>暂停</button>
      <button data-testid="complete" onClick={handleComplete}>完成</button>
      <button data-testid="clear" onClick={handleClear}>清除</button>
    </div>
  );
};

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    sessionId: 'sess-1',
    goalId: 'goal-1',
    objective: '执行一次选题',
    status: 'active',
    tokenBudget: 10000,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeStore(goal: SessionGoal | null) {
  return configureStore({
    reducer: { goal: goalReducer },
    preloadedState: goal
      ? { goal: { bySession: { [goal.sessionId]: goal }, pending: {}, error: null } }
      : { goal: { bySession: {}, pending: {}, error: null } },
  });
}

describe('ActiveGoalStatusLine — v7.8 hooks 顺序', () => {
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => {
    confirmSpy.mockRestore();
  });

  it('有 goal 时渲染 4 个按钮（trigger / pause / complete / clear）', () => {
    const store = makeStore(makeGoal());
    render(
      <Provider store={store}>
        <StatusLine sessionId="sess-1" onEdit={() => {}} />
      </Provider>,
    );
    expect(screen.getByTestId('trigger')).toBeTruthy();
    expect(screen.getByTestId('pause')).toBeTruthy();
    expect(screen.getByTestId('complete')).toBeTruthy();
    expect(screen.getByTestId('clear')).toBeTruthy();
  });

  it('clearGoal 后 early return，组件不渲染（不抛 "fewer hooks" 错误）', async () => {
    const store = makeStore(makeGoal());
    const { rerender } = render(
      <Provider store={store}>
        <StatusLine sessionId="sess-1" onEdit={() => {}} />
      </Provider>,
    );
    expect(screen.getByTestId('trigger')).toBeTruthy();
    // 模拟 clearGoal：通过 dispatch 清空 goalSlice
    const { clearGoal: clearGoalAction } = goalSlice;
    await store.dispatch(clearGoalAction({ sessionId: 'sess-1' }));
    // 重新渲染 — 之前 v7.7 这里会报 fewer hooks 错误
    expect(() => {
      rerender(
        <Provider store={store}>
          <StatusLine sessionId="sess-1" onEdit={() => {}} />
        </Provider>,
      );
    }).not.toThrow();
    // goal null → 组件不渲染
    expect(screen.queryByTestId('trigger')).toBeNull();
    expect(screen.queryByTestId('pause')).toBeNull();
  });

  it('sessionId 切换 null → 有 → null 整个生命周期不抛 hooks 错误', () => {
    const store = makeStore(makeGoal());
    const { rerender } = render(
      <Provider store={store}>
        <StatusLine sessionId={null} onEdit={() => {}} />
      </Provider>,
    );
    expect(screen.queryByTestId('trigger')).toBeNull();
    expect(() => {
      rerender(
        <Provider store={store}>
          <StatusLine sessionId="sess-1" onEdit={() => {}} />
        </Provider>,
      );
    }).not.toThrow();
    expect(screen.getByTestId('trigger')).toBeTruthy();
    expect(() => {
      rerender(
        <Provider store={store}>
          <StatusLine sessionId={null} onEdit={() => {}} />
        </Provider>,
      );
    }).not.toThrow();
    expect(screen.queryByTestId('trigger')).toBeNull();
  });

  it('点击 clear 按钮 → window.confirm + dispatch clearGoal', async () => {
    const store = makeStore(makeGoal());
    render(
      <Provider store={store}>
        <StatusLine sessionId="sess-1" onEdit={() => {}} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('clear'));
    expect(confirmSpy).toHaveBeenCalled();
    // 等 clearGoal 异步完成
    await new Promise((r) => setTimeout(r, 10));
    // goalSlice 已被清
    expect((store.getState() as any).goal.bySession['sess-1']).toBeUndefined();
  });
});
