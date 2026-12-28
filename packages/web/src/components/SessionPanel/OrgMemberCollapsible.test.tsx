// @vitest-environment jsdom
/**
 * OrgMemberCollapsible.test.tsx — 2026-10-13
 *
 * 守「固定底栏」这条布局决策在组件自身的边界上成立：
 *   1. 折叠按钮（组织名 + 人数）恒可见 —— 它是用户展开组织 / 拖员工
 *      进对话的唯一入口，不能被会话列表滚走（宿主已把它提到
 *      `SessionPanel/index.tsx` 的 `shrink-0` 兄弟节点，见
 *      `SessionSidebar.orgFooter.test.tsx` 守结构）。
 *   2. 展开后的成员列表**自身限高 + 自身滚动** —— 底栏是 `shrink-0`
 *      不参与 flex 伸缩的，若成员列表不限高，员工一多底栏就会把会话
 *      列表挤成 0 高度，甚至把底栏自己顶出可视区。
 *   3. 「拖员工到对话框」提示必须在滚动区**之外** —— 否则它跟着列表
 *      一起滚走，等于没有提示。
 *   4. 组件自带 `border-t` 会和宿主的顶栏边框叠成双线；边框归宿主。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn(async () => []) }));

import orgReducer, { type OrgState } from '../../store/slices/org.slice';
import employeeReducer, { type EmployeeState } from '../../store/slices/employee.slice';
import { OrgMemberCollapsible } from './OrgMemberCollapsible';

const ORG = {
  id: 'org-1',
  name: '直播组织',
  description: '',
  logoUrl: '',
} as any;

const EMPLOYEES = [
  { id: 'e-1', name: '视频策划', title: 'member', orgId: 'org-1' },
  { id: 'e-2', name: 'Luna', title: '客服', orgId: 'org-1' },
  { id: 'e-3', name: 'Alex', title: 'CEO', orgId: 'org-1', isDirector: true },
] as any[];

function makeStore(currentOrg: any = ORG) {
  const org: OrgState = {
    currentOrg,
    organizations: currentOrg ? [currentOrg] : [],
    edges: [],
    edgesLoading: false,
    loading: false,
    error: null,
  };
  const employee: EmployeeState = {
    items: EMPLOYEES,
    loading: false,
    error: null,
    activeEmployeeId: null,
  };
  return configureStore({
    reducer: { org: orgReducer, employee: employeeReducer },
    preloadedState: { org, employee },
  });
}

function renderCollapsible(currentOrg: any = ORG) {
  return render(
    <Provider store={makeStore(currentOrg)}>
      <OrgMemberCollapsible />
    </Provider>,
  );
}

beforeEach(() => {
  try {
    // 默认折叠态由这个 key 驱动，清掉避免用例互相污染
    localStorage.removeItem('clawdao.session.orgMembersCollapsed');
  } catch { /* ignore */ }
});

afterEach(() => cleanup());

describe('OrgMemberCollapsible — 固定底栏布局契约', () => {
  it('折叠按钮恒可见：渲染组织名 + 人数 + 展开箭头（默认折叠时不列成员）', () => {
    renderCollapsible();
    const toggle = screen.getByRole('button', { name: /直播组织/ });
    expect(toggle).toBeTruthy();
    expect(toggle.textContent).toContain(String(EMPLOYEES.length));
    // 默认折叠 ⇒ 成员列表 / 提示都不在 DOM 里
    expect(screen.queryByText('视频策划')).toBeNull();
    expect(screen.queryByText(/拖员工到对话框/)).toBeNull();
  });

  it('组件自身不带顶边框（边框归宿主底栏，避免双线）', () => {
    const { container } = renderCollapsible();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toContain('border-t');
  });

  it('无 currentOrg 时不渲染（不占底栏空间）', () => {
    const { container } = renderCollapsible(null);
    expect(container.firstElementChild).toBeNull();
  });

  it('展开后：成员列表限高 + 自滚，且提示留在滚动区之外', () => {
    renderCollapsible();
    fireEvent.click(screen.getByRole('button', { name: /直播组织/ }));

    expect(screen.getByText('视频策划')).toBeTruthy();
    expect(screen.getByText('Luna')).toBeTruthy();

    // 成员列表容器：限高 + 自身滚动（用 testid 取，别链式翻 parentElement ——
    // 组件内部多包一层 div 就会静默取错节点）
    const memberList = screen.getByTestId('org-member-list');
    expect(memberList.className).toContain('overflow-y-auto');
    expect(memberList.className).toContain('max-h-');

    // 提示必须在该滚动容器之外（否则会随列表滚走）
    const hint = screen.getByText(/拖员工到对话框/);
    expect(memberList.contains(hint)).toBe(false);
  });
});
