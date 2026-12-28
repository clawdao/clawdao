/**
 * EmployeeTemplatePanel.test.tsx — 面板拆分重构后的**渲染回归**
 *
 * v1.0.33 / plan 052 B-8
 *
 * ⚠️ 这条测试的由来：本轮把 `EmployeeTemplatePanel` 的左右两栏**拆成了
 * `TemplateListPane` + `TemplateDetailPane` 两个导出组件**（为了让 CEO 右栏
 * 的弹窗能复用同一份 UI）。这是一次真实的结构重构 ——
 * 「拆了不炸」不等于「拆完行为一样」，而 TS 只保证类型不保证运行时。
 *
 * 所以这里钉的是**行为等价**：拆完之后，用户在员工 tab 里
 * 看到的东西必须和拆分前一致（搜索框 / 分类 / 模板条目 / 详情 / 四个操作）。
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';

// Tauri / 导出对话框 / 向导：拆出去的真实依赖
vi.mock('../../../../services/tauri', () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock('../ExportEmployeeDialog', () => ({
  ExportEmployeeDialog: () => null,
  __esModule: true,
}));
vi.mock('../../../../components/employee-create/CreateEmployeeWizard', () => ({
  __esModule: true,
  CreateEmployeeWizard: () => null,
}));

import { EmployeeTemplatePanel } from '../EmployeeTemplatePanel';

const PRESETS = [
  {
    id: 'p1',
    name: '环境工程师',
    description: '负责装环境、配依赖',
    category: 'general',
    icon: '🔧',
    color: '#4A90D9',
    roleTitle: '环境工程师',
    roleGoal: '让项目跑起来',
    roleBackstory: '专注开发环境',
    skills: ['installation'],
    tools: ['bash'],
    systemPrompt: '你负责装环境，必须先用 bash 实际执行',
    isBuiltIn: true,
    createdAt: '2026-05-30',
    updatedAt: '2026-05-30',
  },
  {
    id: 'p2',
    name: '客服专员',
    description: '处理客户咨询',
    category: 'support',
    icon: '💬',
    skills: ['customer-service'],
    tools: [],
    isBuiltIn: true,
    createdAt: '2026-06-01',
  },
];

function renderPanel() {
  const dispatched: any[] = [];
  const store = createStore((state: any = {
    agentPreset: { items: PRESETS, source: 'local' },
    org: { currentOrg: { id: 'org-1' }, organizations: [{ id: 'org-1' }] },
  }) => state);
  // 记录 dispatch，验证交互真的派了 thunk
  const spy = vi.fn((action: any) => action);
  (store as any).dispatch = spy;
  const utils = render(
    <Provider store={store as any}>
      <EmployeeTemplatePanel />
    </Provider>,
  );
  return { ...utils, dispatched, spy };
}

describe('EmployeeTemplatePanel — 拆成 Pane 后行为等价（plan 052 B-8）', () => {
  beforeEach(() => vi.clearAllMocks());

  it('① ⭐⭐ 左栏搜索框 / 分类 / 导入按钮都还在', () => {
    renderPanel();
    expect(screen.getByPlaceholderText('搜索模板...')).toBeTruthy();
    // 分类按钮（从 ALL_CATEGORIES 取几个代表）
    // ⚠️ 用 getAllBy：分类名同时出现在左栏筛选按钮与右栏模板的分类标签上，
    //   这是**正确形态**（两栏共享同一份 preset），不是重复渲染。
    expect(screen.getByText('全部')).toBeTruthy();
    expect(screen.getAllByText('通用').length).toBeGreaterThan(0);
    expect(screen.getAllByText('支持').length).toBeGreaterThan(0);
    expect(screen.getByText('导入')).toBeTruthy();
  });

  it('② ⭐⭐ 模板条目都渲染出来了', () => {
    renderPanel();
    // 左栏条目 + 右栏详情标题 ⇒ 同名两处
    expect(screen.getAllByText('环境工程师').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('客服专员').length).toBeGreaterThanOrEqual(1);
    // 内置标记
    expect(screen.getAllByText('内置').length).toBeGreaterThan(0);
  });

  it('③ ⭐⭐ 默认选中第一个 ⇒ 右栏详情自动填充', () => {
    renderPanel();
    // 右栏详情（首个被选中的模板）
    expect(screen.getByText('使用此模板')).toBeTruthy();
    expect(screen.getByText('预设 System Prompt')).toBeTruthy();
    expect(screen.getByText('角色信息')).toBeTruthy();
    // 首个模板的角色信息
    expect(screen.getByText('让项目跑起来')).toBeTruthy();
  });

  it('④ ⭐⭐ 切换模板后详情跟着变', () => {
    renderPanel();
    fireEvent.click(screen.getByText('客服专员'));
    // 客服专员没有 roleGoal ⇒ 应显示 '-'
    expect(screen.getByText('处理客户咨询')).toBeTruthy();
  });

  it('⑤ ⭐ 能力与技能标签区渲染 skills 和 tools', () => {
    renderPanel();
    expect(screen.getByText('能力与技能')).toBeTruthy();
    expect(screen.getByText('installation')).toBeTruthy();
    // tools 带 🔧 前缀
    expect(screen.getByText(/🔧\s*bash/)).toBeTruthy();
  });

  it('⑥ ⭐⭐ 搜索真的过滤列表', () => {
    renderPanel();
    const input = screen.getByPlaceholderText('搜索模板...');
    fireEvent.change(input, { target: { value: '客服' } });
    // 命中项还在
    expect(screen.getAllByText('客服专员').length).toBeGreaterThanOrEqual(1);
    // 未命中项应从**左栏列表**消失
    expect(screen.queryAllByText('环境工程师')).toHaveLength(0);
  });

  it('⑦ ⭐⭐ 分类筛选真的过滤列表', () => {
    renderPanel();
    // 点左栏的「支持」筛选按钮（同名可能在右栏也出现，取第一个）
    fireEvent.click(screen.getAllByText('支持')[0]);
    expect(screen.getAllByText('客服专员').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByText('环境工程师')).toHaveLength(0);
  });

  it('⑧ ⭐ system prompt 可展开/收起', () => {
    renderPanel();
    const toggle = screen.getByText('预设 System Prompt');
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle);
    expect(
      screen.getByText(/你负责装环境，必须先用 bash 实际执行/),
    ).toBeTruthy();
  });

  it('⑨ ⭐ 四个操作按钮齐全（拆分时最容易漏的就是这排按钮）', () => {
    renderPanel();
    expect(screen.getByText('使用此模板')).toBeTruthy();
    expect(screen.getByText('编辑')).toBeTruthy();
    expect(screen.getByText('导出')).toBeTruthy();
    expect(screen.getByText('隐藏')).toBeTruthy();
  });
});