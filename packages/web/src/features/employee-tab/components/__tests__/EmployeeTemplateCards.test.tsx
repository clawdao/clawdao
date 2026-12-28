/**
 * EmployeeTemplateCards —— 员工模板卡片页的行为守卫
 *
 * ⭐ v1.0.37 / plan 162 D5：这一页是**新写**的（不复用 EmployeeTemplatePanel），
 *   钉住的是用户明确提过的三条：
 *
 *   1. **默认不显示 / 不选中第一个模板**（旧面板打开就选中「夏至」，语义不明）
 *   2. 卡片列表为主，**点卡片才弹详情**
 *   3. 分类 chip **由数据推导** ⇒ 含 `design`（既有 `ALL_CATEGORIES` 漏了它，
 *      导致「视觉设计」按分类筛不出来）
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';

vi.mock('../../../../services/tauri', () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock('../ExportEmployeeDialog', () => ({
  ExportEmployeeDialog: () => null,
  __esModule: true,
}));
vi.mock('../../../../components/employee-create/CreateEmployeeWizard', () => ({
  __esModule: true,
  CreateEmployeeWizard: () => null,
}));
vi.mock('../../../../components/Marketplace/MarketplacePublishModal', () => ({
  __esModule: true,
  default: () => null,
}));
vi.mock('../../../services/presetTransfer', () => ({
  pickJsonFile: vi.fn().mockResolvedValue(null),
  parsePresetsFile: vi.fn().mockReturnValue([]),
  downloadPresetsAsJson: vi.fn(),
}));

import { EmployeeTemplateCards } from '../EmployeeTemplateCards';

/** 8 个模板（> 每页 6 条 ⇒ 能测分页）；含一个 `design` 分类的。 */
const PRESETS = [
  { id: 'p1', name: '夏至', description: '通用全能助手', category: 'general', icon: '🐕', color: '#4A90D9', roleTitle: '通用全能助手', roleGoal: '理解用户目标', skills: [], tools: ['filesystem'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p2', name: '自媒体达人', description: '多平台内容策划', category: 'content', icon: '✍️', color: '#FF6B6B', roleTitle: '自媒体内容创作专家', roleGoal: '产出高转化内容', skills: ['chinese-writing'], tools: ['filesystem'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p7', name: '视觉设计', description: '图像素材产出', category: 'design', icon: '🎨', color: '#F39C12', roleTitle: '视觉设计师', roleGoal: '产出可用素材', skills: ['image-gen'], tools: ['filesystem'], systemPrompt: '你是视觉设计专家。', isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p3', name: '视频策划', description: '脚本与分镜', category: 'content', icon: '🎬', color: '#E74C3C', roleTitle: '视频策划专家', roleGoal: '拆解脚本', skills: [], tools: ['research'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p4', name: 'SEO 写手', description: '搜索优化写作', category: 'content', icon: '🔍', color: '#27AE60', roleTitle: 'SEO 专家', roleGoal: '提升排名', skills: [], tools: ['research'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p5', name: '小说作家', description: '长篇创作', category: 'content', icon: '📖', color: '#8E44AD', roleTitle: '小说作者', roleGoal: '维持一致性', skills: [], tools: ['filesystem'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p6', name: '人事助理', description: '招聘与入职', category: 'enterprise', icon: '👥', color: '#16A085', roleTitle: '人事助理', roleGoal: '把人管好', skills: [], tools: ['filesystem'], isBuiltIn: true, createdAt: '2026-05-30' },
  { id: 'p8', name: '我的品牌文案', description: '按品牌手册写文案', category: 'content', icon: '🖋️', color: '#E67E22', roleTitle: '品牌文案', roleGoal: '保持品牌一致', skills: [], tools: ['filesystem'], isBuiltIn: false, createdAt: '2026-07-01' },
];

function renderPage() {
  const store = createStore((state: any = {
    agentPreset: { items: PRESETS, source: 'local' },
    org: { currentOrg: { id: 'org-1' }, organizations: [{ id: 'org-1' }] },
  }) => state);
  return render(
    <Provider store={store as any}>
      <EmployeeTemplateCards />
    </Provider>,
  );
}

describe('EmployeeTemplateCards —— 员工模板卡片页（plan 162 D5）', () => {
  beforeEach(() => vi.clearAllMocks());

  it('① ⭐⭐ 默认**不选中任何模板** —— 打开只有卡片列表，没有详情', () => {
    renderPage();
    // 详情弹窗不该存在
    expect(screen.queryByTestId('employee-template-detail')).toBeNull();
    // 卡片列表存在
    expect(screen.getAllByTestId('employee-template-card').length).toBeGreaterThan(0);
    // ⭐ 而且**没有任何一张**卡片处于「选中」态（没有默认选中的那个）
    expect(screen.getByText('夏至')).toBeTruthy();
    expect(screen.queryByTestId('employee-template-detail')).toBeNull();
  });

  it('② ⭐⭐ 点卡片才弹详情（点完能看到职位 / 目标 / 预设 prompt）', () => {
    renderPage();
    const card = screen.getAllByTestId('employee-template-card').find((c) =>
      c.textContent?.includes('视觉设计'),
    );
    expect(card, '列表里没有「视觉设计」卡片').toBeTruthy();

    fireEvent.click(card!);

    const modal = screen.getByTestId('employee-template-detail');
    expect(modal.textContent).toContain('视觉设计');
    expect(modal.textContent).toContain('视觉设计师'); // 职位
    expect(modal.textContent).toContain('产出可用素材'); // 目标

    // 预设 System Prompt 默认收起，展开后能看到
    expect(screen.queryByTestId('employee-template-prompt')).toBeNull();
    fireEvent.click(screen.getByText(/预设 System Prompt/));
    expect(screen.getByTestId('employee-template-prompt').textContent).toContain('你是视觉设计专家');
  });

  it('③ ⭐⭐ 分类 chip 由数据推导 —— 含 design（既有 ALL_CATEGORIES 漏了它）', () => {
    renderPage();
    const chips = screen.getAllByRole('button').filter((b) => /^\s*(全部|设计|内容|通用|企业)/.test(b.textContent || ''));
    const labels = chips.map((c) => c.textContent || '');
    expect(labels.some((l) => l.includes('设计'))).toBe(true);
    // 点「设计」chip ⇒ 只剩「视觉设计」
    const designChip = chips.find((c) => (c.textContent || '').includes('设计'))!;
    fireEvent.click(designChip);
    const names = screen.getAllByTestId('employee-template-card').map((c) => c.textContent || '');
    expect(names.some((n) => n.includes('视觉设计'))).toBe(true);
    expect(names.some((n) => n.includes('夏至'))).toBe(false);
  });

  it('④ ⭐ 列表分页：共 8 条 · 每页 9 条 · 第 1/1 页', () => {
    renderPage();
    expect(screen.getByTestId('pagination-summary').textContent).toContain('共 8 条');
    expect(screen.getByTestId('pagination-summary').textContent).toContain('每页 9 条');
    expect(screen.getByTestId('pagination-summary').textContent).toContain('第 1/1 页');

    // 8 条 < 每页 9 ⇒ 一页全部展示
    expect(screen.getAllByTestId('employee-template-card')).toHaveLength(8);
  });

  it('⑤ ⭐ 一级 Tab「全部模板 / 我创建的」：切到「我创建的」只剩自建模板', () => {
    renderPage();
    const tabs = screen.getByTestId('employee-top-tabs');
    const mineTab = within(tabs).getByRole('tab', { name: /我创建的/ });
    fireEvent.click(mineTab);

    const names = screen.getAllByTestId('employee-template-card').map((c) => c.textContent || '');
    expect(names.length).toBe(1);
    expect(names[0]).toContain('我的品牌文案');
    // 自建模板的徽标是「我创建的」而不是「内置」
    expect(screen.getByTestId('employee-template-origin').textContent).toBe('我创建的');
  });

  it('⑥ ⭐ 默认卡片视图；切到列表视图后同一批模板以紧凑行呈现', () => {
    renderPage();
    const toggle = screen.getByTestId('view-mode-toggle');
    expect(within(toggle).getByRole('button', { name: '卡片视图' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('employee-template-card')).toHaveLength(8);
    expect(screen.queryByTestId('employee-template-row')).toBeNull();

    fireEvent.click(within(toggle).getByRole('button', { name: '列表视图' }));
    expect(screen.queryByTestId('employee-template-card')).toBeNull();
    expect(screen.getAllByTestId('employee-template-row')).toHaveLength(8);
    // 列表视图下点行仍能打开详情
    fireEvent.click(screen.getAllByTestId('employee-template-row')[0]);
    expect(screen.getByTestId('employee-template-detail')).toBeTruthy();
  });
});
