/**
 * InstalledAppsTab.test.tsx — 应用 Tab 简化后的行为（plan 052 D-4）
 *
 * ⚠️ 防的是**回退**：这个 Tab 的全部价值就是「不再让用户为每个员工
 * 手填连接配置」。一旦有人把 `ApplicationsTab`（baseUrl/apiKey 那套）
 * 挂回来、或把下拉换回逐字段表单，测试就该红。
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';

import { InstalledAppsTab } from '../InstalledAppsTab';
import type { AppLink } from '../../../services/character';

function renderTab(links: AppLink[], onChange = vi.fn()) {
  // ⭐ 用**真实 store + 真实 selector**，不 mock hooks ——
  //   上一版 mock 掉 useAppSelector 后测试挂在「state.project is undefined」，
  //   测的是我的夹具而不是组件。真实链路才回答「组件能不能跑」。
  const PROJECTS = [
    {
      id: 'proj-1',
      name: 'InfiniteTalk',
      path: '/Users/x/InfiniteTalk',
      description: '视频生成',
      sourceType: 'local',
      tags: [],
      status: 'active',
      pinned: false,
      updatedAt: '2026-01-02T00:00:00Z',
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'proj-2',
      name: '公众号自动发布',
      path: '/Users/x/wechat',
      description: '',
      sourceType: 'local',
      tags: [],
      status: 'active',
      pinned: false,
      updatedAt: '2026-01-01T00:00:00Z',
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  const store = createStore(
    (state: any = { project: { projects: PROJECTS, activeProjectId: 'proj-1' } }) =>
      state,
  );
  // 临时诊断

  return {
    onChange,
    ...render(
      <Provider store={store as any}>
        <InstalledAppsTab appLinks={links} onChange={onChange} />
      </Provider>,
    ),
  };
}

/** ⭐ 取真正的 <select>：
 *  `screen.getByText(/选择要关联的已安装应用/)` 命中的是**占位 option 本身**
 *  （testing-library 返回最深的匹配元素），对它 querySelectorAll('option')
 *  永远得到 [] —— 这是本条测试一开始假失败的真正原因。 */
function selectEl(container: HTMLElement): HTMLSelectElement {
  const el = container.querySelector('select');
  if (!el) throw new Error('没找到应用下拉');
  return el as HTMLSelectElement;
}

describe('InstalledAppsTab（plan 052 D-4）', () => {
  it('① ⭐⭐ 必须列出已安装应用供选择', () => {
    const { container } = renderTab([]);
    const values = Array.from(selectEl(container).querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean);
    expect(values).toContain('proj-1');
    expect(values).toContain('proj-2');
  });

  it('② ⭐⭐ ⭐ 不许再出现任何连接配置输入框（原设计的核心痛点）', () => {
    renderTab([]);
    // 原 ApplicationsTab 里的字段标签，一个都不该再出现
    for (const label of ['Base URL', 'API Key', 'API Secret', '服务器地址', '端口']) {
      expect(screen.queryByText(label), `不该再有「${label}」配置项`).toBeNull();
    }
    expect(screen.queryByText('连接配置')).toBeNull();
  });

  it('③ ⭐⭐ 选择 + 点「关联」⇒ 回调带上 projectId/name/path', () => {
    const { onChange, container } = renderTab([]);
    fireEvent.change(selectEl(container), { target: { value: 'proj-1' } });
    fireEvent.click(screen.getByText('关联'));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([
      { projectId: 'proj-1', name: 'InfiniteTalk', path: '/Users/x/InfiniteTalk' },
    ]);
  });

  it('④ ⭐ 已关联项显示在列表里，可解除', () => {
    const { onChange } = renderTab([
      { projectId: 'proj-1', name: 'InfiniteTalk', path: '/Users/x/InfiniteTalk' },
    ]);
    expect(screen.getByText('InfiniteTalk')).toBeTruthy();
    fireEvent.click(screen.getByText('解除关联'));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('⑤ ⭐⭐ 下拉里不该再出现已关联的应用（防重复关联）', () => {
    const { container } = renderTab([
      { projectId: 'proj-1', name: 'InfiniteTalk', path: '/x' },
    ]);
    const values = Array.from(selectEl(container).querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean);
    expect(values).not.toContain('proj-1');
    expect(values).toContain('proj-2');
  });

  it('⑥ ⭐ 空关联时给出明确空态', () => {
    renderTab([]);
    expect(screen.getByText('尚未关联任何应用')).toBeTruthy();
  });
});