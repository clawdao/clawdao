/**
 * CreateProjectMenu.test.tsx — v1.0.29-pi plan 23 stage 5
 *
 * Component-level smoke tests for the extracted popover. Verifies:
 *  - Popover is hidden until trigger click
 *  - All three actions (新空白 / 选现有 / 清空项目) render
 *  - Search filters the project list
 *  - Selecting an existing project dispatches setActiveProject
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
}));

vi.mock('../../services/project/revealProjectInFinder', () => ({
  revealProjectInFinder: vi.fn(async () => undefined),
}));

import projectReducer from '../../store/slices/project.slice';
import { CreateProjectMenu } from '../common/CreateProjectMenu';
import { ProjectSettingsHostProvider } from '../../apps/project/components/ProjectSettingsHost';
import { revealProjectInFinder } from '../../services/project/revealProjectInFinder';

import type { Project, ProjectStatus } from '../../apps/project/types';

function makeStore(projects: Array<Partial<Project> & Pick<Project, 'id' | 'name' | 'path'>> = []) {
  const seeds: Project[] = projects.map((p) => ({
    description: '',
    sourceType: 'local',
    sourceUrl: undefined,
    coverPath: undefined,
    tags: [],
    author: undefined,
    version: '1.0.0',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    pinned: false,
    status: 'active' as ProjectStatus,
    ...p,
  }));
  return configureStore({
    reducer: { project: projectReducer },
    preloadedState: {
      project: {
        projects: seeds,
        activeProjectId: null,
        loading: false,
        error: null,
      },
    },
  });
}

function renderWith(menu: React.ReactElement, store = makeStore()) {
  // v1.0.32 — CreateProjectMenu 的齿轮入口现在调 host 的 useProjectSettings()，
  // 必须在 Provider 里。测试不关心 onSave 逻辑，只要求 hook 不抛错。
  const noopSave = () => undefined;
  return render(
    <Provider store={store}>
      <ProjectSettingsHostProvider onSave={noopSave}>{menu}</ProjectSettingsHostProvider>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CreateProjectMenu', () => {
  it('renders the host trigger', () => {
    renderWith(
      <CreateProjectMenu trigger={<button>OPEN</button>} />
    );
    expect(screen.getByText('OPEN')).toBeTruthy();
  });

  it('opens the popover on trigger click and shows the two project-create actions', () => {
    renderWith(
      <CreateProjectMenu trigger={<button>OPEN</button>} />
    );
    fireEvent.click(screen.getByText('OPEN'));
    expect(screen.getByText('新建空白应用')).toBeTruthy();
    expect(screen.getByText('使用现有文件夹')).toBeTruthy();
    // v1.0.29-pi visual review 2026-07-19 — the "全局问答模式"
    // clear action was removed from this popover (kept only 2
    // actions). ActiveProject clear still available via the
    // legacy `<ProjectDirSelector />` path if needed.
    expect(screen.queryByText(/全局问答模式/)).toBeNull();
  });

  it('filters the project list when searching', () => {
    const store = makeStore([
      { id: 'p-1', name: 'Alpha', path: '/work/alpha' },
      { id: 'p-2', name: 'Beta', path: '/work/beta' },
    ]);
    renderWith(<CreateProjectMenu trigger={<button>O</button>} />, store);
    fireEvent.click(screen.getByText('O'));
    fireEvent.change(screen.getByTestId('create-project-search'), {
      target: { value: 'beta' },
    });
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.getByText('Beta')).toBeTruthy();
  });

  it('clicking the 打开 button opens the project dir via revealProjectInFinder', async () => {
    const store = makeStore([
      { id: 'p-1', name: 'Alpha', path: '/work/alpha' },
    ]);
    renderWith(<CreateProjectMenu trigger={<button>O</button>} />, store);
    fireEvent.click(screen.getByText('O'));
    const openBtn = screen.getByTestId('create-project-open-p-1');
    expect(openBtn).toBeTruthy();
    fireEvent.click(openBtn);
    await vi.waitFor(() => {
      expect(vi.mocked(revealProjectInFinder)).toHaveBeenCalledWith('/work/alpha');
    });
  });

  // v1.0.32 — 点击齿轮按钮把同一个项目送到全局唯一的 ProjectSettings 实例。
  // 验证：弹窗能被打开、传入的 Project 的输入框值正常初始化。
  it('clicking the settings (齿轮) button opens the global ProjectSettings instance', async () => {
    const store = makeStore([
      { id: 'p-1', name: 'Alpha', path: '/work/alpha' },
    ]);
    renderWith(<CreateProjectMenu trigger={<button>O</button>} />, store);
    fireEvent.click(screen.getByText('O'));
    const settingsBtn = screen.getByTestId('create-project-settings-p-1');
    expect(settingsBtn).toBeTruthy();
    fireEvent.click(settingsBtn);
    // 弹窗打开后，ProjectSettings 异步读 project.json。用真实数据
    // （name）验证弹窗确实被填上了，而不是别的 portal。
    await vi.waitFor(() => {
      expect(screen.getByDisplayValue('Alpha')).toBeTruthy();
    });
  });
});
