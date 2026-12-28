/**
 * features/employee-tab/components/__tests__/EmployeeTab.pendingBadge.test.tsx
 * —— v1.0.37 / plan 147：**第一级**提示「有问题需要回答」（员工 Tab）。
 *
 * ## 用户诉求（2026-11-24）
 *
 * 「应该在 Tab 页面提醒一个 Tip，显示『有问题需要回答』，要逐级在标题上显示
 *   这个提示信息，方便用户从『员工』Tab -『项目分类』Tab - 会话标题
 *   逐级快速找到」
 *
 * ## 这个用例钉住的语义
 *
 * · 员工 Tab 的「员工列表」上出现「有问题需要回答」；
 * · 判据 = **待答问题的员工 = 员工卡片的 id**（`pending.employeeId`）；
 * · 别的员工有待答问题 ⇒ 这一级**不**亮（不是「全局有个问题就亮」）；
 * · 没有待答问题 ⇒ 不亮。
 *
 * ⭐ 行为级断言：渲染出来的文案 / 徽标，而不是源码里有没有某个字符串。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

// 子面板（懒加载 + 真依赖太重）——本用例只关心 **Tab 那一级的徽标**。
vi.mock('../../../../employees/EmployeeManager', () => ({
  EmployeeManagerPanel: () => null,
}));
vi.mock('../EmployeeTemplatePanel', () => ({
  EmployeeTemplatePanel: () => null,
}));
vi.mock('../../../org-editor/components/OrgEditorCanvas', () => ({
  OrgEditorCanvas: () => null,
}));
vi.mock('../../../role-settings', () => ({
  RuntimeMonitor: () => null,
}));
vi.mock('../HelpDrawer', () => ({
  HelpDrawer: () => null,
}));

import { EmployeeTab } from '../EmployeeTab';
import askQuestionReducer, { syncPendingQuestions } from '../../../../store/slices/askQuestion.slice';

const EMP_A = 'emp-a';
const EMP_B = 'emp-b';

function makePending(over: Record<string, unknown> = {}) {
  return {
    callId: 'call-1',
    sessionKey: 'clawdao:employee:emp-a:task-1',
    employeeId: EMP_A,
    question: '要按 A 还是 B？',
    options: [{ label: 'A' }, { label: 'B' }],
    multiSelect: false,
    timeoutMs: 60_000,
    createdAt: Date.now(),
    expiresAt: null,
    ...over,
  };
}

async function renderTab(
  pending: Array<Record<string, unknown>> = [],
  employees: Array<{ id: string }> = [],
) {
  const store = configureStore({
    reducer: {
      askQuestion: askQuestionReducer,
      // ⭐ 员工列表用桩（真实 slice 依赖 tauri）
      employee: (state = { items: employees } as any) => state,
    },
  });
  if (pending.length) {
    store.dispatch(syncPendingQuestions({ questions: pending as any }));
  }
  // ⭐ 懒加载的子面板在 act 里 settle ⇒ 不产生 "suspended resource" 警告
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <Provider store={store}>
        <EmployeeTab />
      </Provider>,
    );
  });
  return result;
}

beforeEach(() => {
  // nothing
});

afterEach(() => {
  cleanup();
});

describe('EmployeeTab —— 「有问题需要回答」（第一级）', () => {
  it('该员工有待答问题 ⇒ 员工 Tab 上出现「有问题需要回答」', async () => {
    await renderTab([makePending()], [{ id: EMP_A }]);

    // ⭐⭐⭐ 导航按钮上只放**紧凑数字角标**（真机视觉验收：带文案的胶囊会把
    //   `w-56`（224px）的导航挤爆，「员工列表」被压成两行 ⇒ 2026-11-24 改）。
    const badge = screen.getByTestId('employee-tab-pending-badge');
    expect(badge).toBeTruthy();
    expect(badge.textContent?.trim()).toBe('1');
    // ⭐ 文案不丢：悬停 / 无障碍名里仍是「有问题需要回答」。
    expect(badge.getAttribute('title')).toBe('有问题需要回答');
    expect(badge.getAttribute('aria-label')).toBe('有问题需要回答');

    // ⭐⭐⭐ **Tab 页面**顶部的独立 Tip 条 ⇒ 文案「有问题需要回答」一眼可见。
    const tip = screen.getByTestId('employee-tab-pending-tip');
    expect(tip).toBeTruthy();
    expect(tip.textContent).toContain('有问题需要回答');
  });

  it('没有待答问题 ⇒ 不出现这个提示', async () => {
    await renderTab([], [{ id: EMP_A }]);

    expect(screen.queryByTestId('employee-tab-pending-badge')).toBeNull();
    expect(screen.queryByTestId('employee-tab-pending-tip')).toBeNull();
    expect(screen.queryByText('有问题需要回答')).toBeNull();
  });

  it('待答问题属于**别的**员工 ⇒ 员工列表里没有这个员工的卡片 ⇒ 不亮', async () => {
    // 员工卡片只有 emp-b；待答问题挂在 emp-a ⇒ 这一级不该亮
    await renderTab([makePending({ employeeId: EMP_A })], [{ id: EMP_B }]);

    expect(screen.queryByTestId('employee-tab-pending-badge')).toBeNull();
    expect(screen.queryByTestId('employee-tab-pending-tip')).toBeNull();
  });

  it('员工列表还没加载出来 ⇒ 徽标仍然亮（不能凭空消失）', async () => {
    await renderTab([makePending()], []);

    const badge = screen.getByTestId('employee-tab-pending-badge');
    expect(badge.textContent?.trim()).toBe('1');
    expect(screen.getByTestId('employee-tab-pending-tip').textContent).toContain(
      '有问题需要回答',
    );
  });
});
