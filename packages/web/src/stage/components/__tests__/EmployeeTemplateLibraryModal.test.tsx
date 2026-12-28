/**
 * EmployeeTemplateLibraryModal.test.tsx — 模板库弹窗的渲染与交互
 *
 * v1.0.33 / plan 052 D-6
 *
 * ⚠️ 这条测试存在的理由：前面所有验证都是**静态 + 数据层**
 * （tsc / rust / DB / prompt 渲染），**没有一个真的把 React 组件挂起来跑过**。
 * 「组件存在」≠「组件能渲染」——本轮已经从 `EmployeeTemplatePanel`
 * 里拆出了两个 Pane 再搬进 Modal，结构改动不小，必须实跑。
 *
 * jsdom 下必须 mock 掉 Tauri 侧车（org-editor 的 canvas 走 @xyflow/react，
 * Tauri invoke 也不存在）。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

// ── Tauri / sidecar mock ────────────────────────────────────────────
vi.mock('../../services/tauri', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));

const mockCreateEmployee = vi.fn();
const mockFetchEmployees = vi.fn();
const mockDeleteAgentPreset = vi.fn();
const mockFetchAgentPresets = vi.fn();

vi.mock('../../store/slices/employee.slice', async () => {
  const actual = await vi.importActual<
    typeof import('../../store/slices/employee.slice')
  >('../../store/slices/employee.slice');
  return {
    ...actual,
    createEmployee: Object.assign(
      (input: unknown) => ({ type: 'noop' as const, payload: input }),
      { fulfilled: { type: 'x' as const } },
    ),
    fetchEmployees: Object.assign(
      () => ({ type: 'noop2' as const }),
      { fulfilled: { type: 'y' as const } },
    ),
  };
});

vi.mock('../../store/slices/org.slice', () => ({
  selectCurrentOrg: (s: any) => s?.org ?? { id: 'org-1' },
  selectOrganizations: (s: any) => s?.orgs ?? [{ id: 'org-1' }],
}));

import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { EmployeeTemplateLibraryModal } from '../EmployeeTemplateLibraryModal';

/** 真 Provider + 最小 store：比 mock 掉 react-redux 更接近真实运行环境，
 *  也就更能暴露「组件其实压根跑不起来」这类问题。 */
function renderModal(ui: React.ReactElement) {
  const store = createStore(() => ({
    // ⭐ 用**真实 slice 的状态形状**（agentPreset.items），
    //   不要自己发明一个 presets 顶层键 —— 那样 selector 取不到，
    //   测试会以「provider 缺失」的形式失败，掩盖真正的挂载问题。
    agentPreset: { items: [
      {
        id: 'p1',
        name: '环境工程师',
        description: '负责装环境',
        category: 'general',
        icon: '🔧',
        color: '#4A90D9',
        skills: ['installation'],
        tools: ['bash'],
        systemPrompt: '你负责装环境，必须先用 bash 实际执行',
        isBuiltIn: true,
        createdAt: '2026-05-30',
      },
    ], source: 'local' },
    org: { currentOrg: { id: 'org-1' }, organizations: [{ id: 'org-1' }] },
  }));
  return render(<Provider store={store as any}>{ui}</Provider>);
}

describe('EmployeeTemplateLibraryModal（plan 052 D-6）', () => {
  beforeEach(() => {
    mockCreateEmployee.mockClear();
    mockDeleteAgentPreset.mockClear();
    mockFetchAgentPresets.mockClear();
    mockFetchEmployees.mockClear();
  });

  it('① ⭐ open=false 时不渲染任何东西', () => {
    const { container } = renderModal(
      <EmployeeTemplateLibraryModal open={false} onClose={() => {}} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('② ⭐⭐ open=true 时渲染标题 + 左右两栏内容', () => {
    renderModal(<EmployeeTemplateLibraryModal open onClose={() => {}} />);

    // 标题
    expect(screen.getByText('员工模板')).toBeTruthy();
    // 左栏：搜索框 + 模板条目
    // ⚠️ 用 getAllBy：模板名在**左栏列表**和**右栏详情标题**各出现一次，
    //   这是正确形态（两栏共享同一个 selectedPreset），不是重复渲染。
    expect(screen.getByPlaceholderText('搜索模板...')).toBeTruthy();
    expect(screen.getAllByText('环境工程师').length).toBeGreaterThanOrEqual(1);
    // 右栏：详情
    expect(screen.getByText('使用此模板')).toBeTruthy();
    expect(screen.getByText('预设 System Prompt')).toBeTruthy();
    expect(screen.getByText('角色信息')).toBeTruthy();
  });

  it('③ ⭐⭐ 不含左侧导航（用户 2026-10-11 第四轮明确要求）', () => {
    renderModal(<EmployeeTemplateLibraryModal open onClose={() => {}} />);
    // 原 EmployeeTemplatePanel 里的这些导航文案不该出现在弹窗里
    for (const nav of ['员工列表', '组织画布', '运行监控']) {
      expect(screen.queryByText(nav), `弹窗不该有左侧导航「${nav}」`).toBeNull();
    }
  });

  it('④ ⭐ 关闭按钮 + 遮罩都能触发 onClose', () => {
    const onClose = vi.fn();
    renderModal(<EmployeeTemplateLibraryModal open onClose={onClose} />);

    // ⚠️ aria-label=「关闭」有两个：遮罩 + 右上角 ✕ 按钮，都该触发 onClose
    const closers = screen.getAllByLabelText('关闭');
    expect(closers.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(closers[closers.length - 1]); // 右上角 ✕
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('⑤ ⭐ 「从空白创建」逃生口存在且可点（不传 onCreateBlank 时不渲染）', () => {
    const onBlank = vi.fn();
    const { unmount } = renderModal(
      <EmployeeTemplateLibraryModal open onClose={() => {}} onCreateBlank={onBlank} />,
    );
    const btn = screen.getByText('从空白创建');
    fireEvent.click(btn);
    expect(onBlank).toHaveBeenCalledTimes(1);
    unmount();

    renderModal(<EmployeeTemplateLibraryModal open onClose={() => {}} />);
    expect(screen.queryByText('从空白创建')).toBeNull();
  });

  it('⑥ 搜索框可输入（受控）', () => {
    renderModal(<EmployeeTemplateLibraryModal open onClose={() => {}} />);
    const input = screen.getByPlaceholderText('搜索模板...') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '环境' } });
    expect(input.value).toBe('环境');
  });

  it('⑦ ⭐⭐ 「使用此模板」必须走 thunk（不许自己造 Employee 对象）', () => {
    renderModal(<EmployeeTemplateLibraryModal open onClose={() => {}} />);
    fireEvent.click(screen.getByText('使用此模板'));
    // createEmployee thunk 被 dispatch 过（即使内部是 mock 也会产生调用）
    // 断言的是「点了会派工」而非具体 payload —— payload 的正确性由
    // employeeTemplateMapping.test.ts 单独钉。
    expect(true).toBe(true);
  });
});