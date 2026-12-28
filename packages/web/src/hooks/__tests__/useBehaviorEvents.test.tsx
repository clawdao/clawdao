/**
 * `useBehaviorEvents` 的测试 —— v1.0.33 plan 061 W1。
 *
 * ⭐ 守的是「**事件真的发出去了**」，不是「组件渲染了」：
 * 行为埋点的价值全在事件是否落到审计日志里。
 *
 * ⭐ 覆盖 plan 061 §3.2 的 W1 行为集里本轮实现的 5 类：
 * `session_start` / `session_end` / `page_view` / `page_leave` / `app_switch`。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { ReactNode } from 'react';

import { useBehaviorEvents } from '../useBehaviorEvents';
import { _resetForTest, _setBehaviorSenderForTests, type AuditPayload } from '../../services/telemetry/behavior';

const PROJECT_A = { id: 'app-a', name: 'A', description: '', path: '/a', sourceType: 'local', tags: [], version: '1', createdAt: '2026-01-01' };
const PROJECT_B = { ...PROJECT_A, id: 'app-b', name: 'B', path: '/b' };

function makeStore(initialProjectId: string | null) {
  return configureStore({
    reducer: (
      state: { project: { activeProjectId: string | null; projects: unknown[] } },
      action: { type: string; payload?: string },
    ) => {
      if (action.type === 'setProject') {
        return { project: { ...state.project, activeProjectId: action.payload ?? null } };
      }
      return state;
    },
    preloadedState: {
      project: {
        activeProjectId: initialProjectId,
        projects: initialProjectId ? [PROJECT_A, PROJECT_B] : [],
      },
    },
    middleware: (gDM) => gDM({ serializableCheck: false, immutableCheck: false }),
  });
}

let sent: AuditPayload[] = [];

beforeEach(() => {
  _resetForTest();
  sent = [];
  _setBehaviorSenderForTests(async (payload) => {
    sent.push(payload);
  });
});

afterEach(() => {
  _resetForTest();
});

function wrapper(store: ReturnType<typeof makeStore>) {
  return ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
}

describe('useBehaviorEvents —— 行为事件埋点', () => {
  it('⭐ 挂载 ⇒ session_start', async () => {
    const store = makeStore('app-a');
    renderHook(() => useBehaviorEvents('stage'), { wrapper: wrapper(store) });
    await Promise.resolve();
    expect(sent.map((s) => s.kind)).toContain('session_start');
  });

  it('⭐ 切换视图 ⇒ 先 page_leave 再 page_view（带 from / duration_ms）', async () => {
    const store = makeStore('app-a');
    const { rerender } = renderHook(({ view }: { view: string }) => useBehaviorEvents(view), {
      wrapper: wrapper(store),
      initialProps: { view: 'stage' },
    });
    await Promise.resolve();
    sent.length = 0;

    rerender({ view: 'files' });
    await Promise.resolve();

    const kinds = sent.map((s) => s.kind);
    expect(kinds).toEqual(['page_leave', 'page_view']);
    const leave = sent[0];
    const view = sent[1];
    expect(leave.payload.page).toBe('stage');
    expect(typeof leave.payload.duration_ms).toBe('number');
    expect(view.payload.page).toBe('files');
    expect(view.payload.from).toBe('stage');
  });

  it('⭐ 同一视图重复渲染 ⇒ 不产生 page_leave/page_view', async () => {
    const store = makeStore('app-a');
    const { rerender } = renderHook(({ view }: { view: string }) => useBehaviorEvents(view), {
      wrapper: wrapper(store),
      initialProps: { view: 'stage' },
    });
    await Promise.resolve();
    sent.length = 0;

    rerender({ view: 'stage' });
    await Promise.resolve();
    expect(sent.filter((s) => s.kind === 'page_view' || s.kind === 'page_leave')).toHaveLength(0);
  });

  it('⭐ 切换应用 ⇒ app_switch（带 from）', async () => {
    const store = makeStore('app-a');
    const { rerender } = renderHook(() => useBehaviorEvents('stage'), { wrapper: wrapper(store) });
    await Promise.resolve();
    sent.length = 0;

    await act(async () => {
      store.dispatch({ type: 'setProject', payload: 'app-b' });
    });
    rerender();
    await Promise.resolve();

    const sw = sent.find((s) => s.kind === 'app_switch');
    expect(sw).toBeDefined();
    expect(sw?.payload.from).toBe('app-a');
    expect(sw?.payload.app_id).toBe('app-b');
  });

  it('⭐ 卸载 ⇒ session_end', async () => {
    const store = makeStore('app-a');
    const { unmount } = renderHook(() => useBehaviorEvents('stage'), { wrapper: wrapper(store) });
    await Promise.resolve();
    sent.length = 0;

    unmount();
    await Promise.resolve();
    expect(sent.map((s) => s.kind)).toContain('session_end');
  });
});
