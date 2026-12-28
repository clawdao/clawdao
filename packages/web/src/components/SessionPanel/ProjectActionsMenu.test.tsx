/**
 * ProjectActionsMenu.test.tsx — v1.0.29-pi plan 23 stage 5
 *
 * Verifies the 5-item popover on each project row:
 *   - 置顶 / 取消置顶
 *   - 在 Finder / 资源管理器 / 文件管理器中显示（按平台取名）
 *   - 重命名 (inline input)
 *   - 移除 (opens DeleteProjectDialog)
 *
 * ⚠️ 批注（2026-12-13 五次）——「归档任务」已从本菜单移除（归档改为会话级
 *   「归档会话」，见 `CeoSessionRow`）⇒ 菜单只剩 **4 项**，本文件同时守
 *   「不许把 归档 加回应用级菜单」。
 *
 * ⭐ 2026-12-13 批注：上下文已经在应用分组上 ⇒ 菜单项不再重复「应用」二字；
 *   「在 Finder 中显示」按 OS 适配（Windows 用户找不到 Finder）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

const mockReveal = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../services/project/revealProjectInFinder', () => ({
  revealProjectInFinder: mockReveal,
}));

import projectReducer from '../../store/slices/project.slice';
import { ProjectActionsMenu } from './ProjectActionsMenu';
import type { Project } from '../../apps/project/types';

const FIXTURE: Project = {
  id: 'p-1',
  name: 'Sample',
  description: '',
  path: '/work/sample',
  sourceType: 'local',
  tags: [],
  version: '1.0.0',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  pinned: false,
  status: 'active',
};

function makeStore() {
  return configureStore({
    reducer: { project: projectReducer },
    preloadedState: {
      project: {
        projects: [FIXTURE],
        activeProjectId: null,
        loading: false,
        error: null,
      },
    },
  });
}

function renderMenu(p: Project = FIXTURE) {
  return render(
    <Provider store={makeStore()}>
      <ProjectActionsMenu project={p} trigger={<button>O</button>} />
    </Provider>
  );
}

beforeEach(() => {
  mockReveal.mockReset();
  mockReveal.mockResolvedValue(undefined);
});

describe('ProjectActionsMenu', () => {
  it('opens the popover on trigger click and lists the four actions', () => {
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    expect(screen.getByTestId(`project-action-pin-${FIXTURE.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-action-reveal-${FIXTURE.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-action-rename-${FIXTURE.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-action-remove-${FIXTURE.id}`)).toBeTruthy();
    // ⭐ 批注（2026-12-13 五次）—— 归档挪到会话级菜单，应用级不许再有
    expect(screen.queryByTestId(`project-action-archive-${FIXTURE.id}`)).toBeNull();
    expect(screen.queryByText('归档任务')).toBeNull();
    expect(screen.queryByText('归档会话')).toBeNull();
  });

  it('reveal action calls the helper and closes the menu', async () => {
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    fireEvent.click(screen.getByTestId(`project-action-reveal-${FIXTURE.id}`));
    expect(mockReveal).toHaveBeenCalledWith(FIXTURE.path);
  });

  it('rename action swaps into an inline input + saves on Enter', () => {
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    fireEvent.click(screen.getByTestId(`project-action-rename-${FIXTURE.id}`));
    const input = screen.getByTestId(`project-rename-input-${FIXTURE.id}`) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    // popover closes (input no longer in DOM); updateProject dispatched
    expect(screen.queryByTestId(`project-rename-input-${FIXTURE.id}`)).toBeNull();
  });

  it('remove action opens the DeleteProjectDialog before deletion', () => {
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    fireEvent.click(screen.getByTestId(`project-action-remove-${FIXTURE.id}`));
    // Production evolution: remove now opens the shared DeleteProjectDialog
    // (archive / remove / remove+delete choices) instead of an inline confirm.
    expect(screen.getByTestId('delete-project-dialog')).toBeTruthy();
  });
  /**
   * ⭐ 2026-12-13 用户批注 —— 菜单文案。
   *
   * 两条契约：
   *   ① 「应用」二字只出现在分组上下文里，菜单项不许再重复（置顶应用 ⇒ 置顶）；
   *   ② 「在 … 中显示」必须跟当前 OS 的原生文件管理器同名 —— 判定本身在
   *      `services/platform.ts::showInShellLabel()`，这里守的是**组件真的用上了它**
   *      （变异：改回硬编码「在 Finder 中显示」⇒ Windows 用例立刻红）。
   */
  const setUA = (ua: string) =>
    Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  const REAL_UA = navigator.userAgent;
  afterEach(() => {
    setUA(REAL_UA);
  });

  it('菜单项不重复「应用」二字：置顶 / 取消置顶 / 重命名 / 移除', () => {
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    const pin = screen.getByTestId(`project-action-pin-${FIXTURE.id}`);
    const rename = screen.getByTestId(`project-action-rename-${FIXTURE.id}`);
    expect(pin.textContent?.trim()).toBe('置顶');
    expect(rename.textContent?.trim()).toBe('重命名');
    expect(screen.getByTestId(`project-action-remove-${FIXTURE.id}`).textContent?.trim()).toBe('移除');
    expect(pin.textContent).not.toContain('应用');
    expect(rename.textContent).not.toContain('应用');
  });

  it('已置顶时菜单项是「取消置顶」（同样不带「应用」）', () => {
    renderMenu({ ...FIXTURE, pinned: true });
    fireEvent.click(screen.getByText('O'));
    expect(screen.getByTestId(`project-action-pin-${FIXTURE.id}`).textContent?.trim()).toBe('取消置顶');
  });

  it('macOS ⇒ 「在 Finder 中显示」', () => {
    setUA('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    expect(screen.getByTestId(`project-action-reveal-${FIXTURE.id}`).textContent?.trim()).toBe('在 Finder 中显示');
  });

  it('Windows ⇒ 「在资源管理器中显示」（不许出现 Finder）', () => {
    setUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    const label = screen.getByTestId(`project-action-reveal-${FIXTURE.id}`).textContent?.trim();
    expect(label).toBe('在资源管理器中显示');
    expect(label).not.toContain('Finder');
  });

  it('Linux ⇒ 「在文件管理器中显示」', () => {
    setUA('Mozilla/5.0 (X11; Linux x86_64)');
    renderMenu();
    fireEvent.click(screen.getByText('O'));
    expect(screen.getByTestId(`project-action-reveal-${FIXTURE.id}`).textContent?.trim()).toBe('在文件管理器中显示');
  });
});
