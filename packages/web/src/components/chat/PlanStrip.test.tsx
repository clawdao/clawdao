import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import planReducer, { addPlanUpdate } from '../../store/slices/planSlice';
import { PlanStrip } from './PlanStrip';

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

function makeStore() {
  return configureStore({ reducer: { plan: planReducer } });
}

function renderStrip(sessionId: string | null | undefined) {
  return render(
    <Provider store={makeStore()}>
      <PlanStrip sessionId={sessionId} />
    </Provider>,
  );
}

describe('PlanStrip (Plan 044 W3)', () => {
  // ⚠️ v1.0.34 / plan 107 —— **这条断言反转了**（有意为之，见 plan 107 §0 R1）：
  // 旧行为「无计划 ⇒ 整条 return null」正是用户 2026-11-10 截图里
  // 「计划胶囊怎么没有了？」的直接原因 —— 「没有计划」与「没有这个功能」
  // 在界面上无法区分。现在：**无会话**才不渲染；**无计划**渲染空状态胶囊。
  it('renders nothing without a session id', () => {
    expect(renderStrip(null).container.firstChild).toBeNull();
    expect(renderStrip(undefined).container.firstChild).toBeNull();
  });

  it('⭐ 无计划 ⇒ 渲染**空状态**胶囊（不是什么都不画）', () => {
    const { container } = renderStrip('s-nobody');
    const pill = container.querySelector('[data-plan-strip]');
    expect(pill, '无计划时整条消失 ⇒ 用户以为功能被删了').not.toBeNull();
    expect(pill?.getAttribute('data-plan-strip')).toBe('empty');
    // ⚠️ 不许编造进度：`计划 0/0` 是在说「有一个空计划」= 假信息
    expect(container.textContent).toContain('计划 -');
    expect(container.textContent).not.toContain('0/0');
  });

  it('shows N/M progress + current step from the latest snapshot', () => {
    const store = makeStore();
    store.dispatch(
      addPlanUpdate({
        sessionId: 's-1',
        plan: {
          explanation: '整理代码库',
          plan: [
            { step: '分析现状', status: 'completed' },
            { step: '抽取公共代码', status: 'in_progress' },
            { step: '补文档', status: 'pending' },
          ],
        },
      }),
    );
    render(
      <Provider store={store}>
        <PlanStrip sessionId="s-1" />
      </Provider>,
    );
    expect(screen.getByText('计划 1/3')).toBeTruthy();
    expect(screen.getByText('抽取公共代码')).toBeTruthy();
  });

  it('expands into the PlanBlock checklist on click', () => {
    const store = makeStore();
    store.dispatch(
      addPlanUpdate({
        sessionId: 's-1',
        plan: { plan: [{ step: 'hidden-step', status: 'pending' }] },
      }),
    );
    render(
      <Provider store={store}>
        <PlanStrip sessionId="s-1" />
      </Provider>,
    );
    expect(screen.queryByText('hidden-step')).toBeNull();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('hidden-step')).toBeTruthy();
    expect(screen.getByText('计划清单')).toBeTruthy();
  });

  it('isolates sessions (cross-session guard)', () => {
    const store = makeStore();
    store.dispatch(
      addPlanUpdate({
        sessionId: 's-1',
        plan: { plan: [{ step: 'only-s1', status: 'in_progress' }] },
      }),
    );
    const { container } = render(
      <Provider store={store}>
        <PlanStrip sessionId="s-2" />
      </Provider>,
    );
    // plan 107 —— 别的会话的计划**不许**串过来：s-2 只能是空状态
    expect(container.querySelector('[data-plan-strip]')?.getAttribute('data-plan-strip')).toBe('empty');
    expect(container.textContent).not.toContain('only-s1');
    expect(container.textContent).not.toContain('计划 0/1');
  });
});
