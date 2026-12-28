/**
 * BossProjectGroupHeader.test.tsx —— 老板页「应用」分组行的应用级 ⋯ 菜单。
 *
 * ⭐ 批注（2026-12-13 四次）：「老板页面的『应用』类别那一行缺少这个针对
 * 应用的下拉按钮」（截图对照员工页：⋯ → 置顶 / 在 Finder 中显示 /
 * 重命名 / 移除；「归档任务」已挪到会话菜单）。
 *
 * 这个量具钉三件事：
 *   G1 有应用真身 ⇒ 渲染 ⋯，点开就是员工页**同一份**五项菜单；
 *   G2 「+ 为应用创建新会话」与 ⋯ 并存、互不吞点击；
 *   G3 找不到应用真身 ⇒ 不渲染 ⋯（不拿空 id 去 dispatch）。
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('../../../services/project/revealProjectInFinder', () => ({
  revealProjectInFinder: vi.fn(async () => undefined),
}));

import projectReducer from '../../../store/slices/project.slice';
import { BossProjectGroupHeader } from '../BossProjectGroupHeader';
import type { Project } from '../../../apps/project/types';

const FIXTURE: Project = {
  id: 'p-1',
  name: 'clawdao',
  description: '',
  path: '/work/clawdao',
  sourceType: 'local',
  tags: [],
  version: '1.0.0',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  status: 'active',
};

const ACTIONS_TESTID = 'boss-project-actions-/work/clawdao';
const NEW_SESSION_TESTID = 'boss-project-new-session-/work/clawdao';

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

function renderHeader(
  overrides: Partial<React.ComponentProps<typeof BossProjectGroupHeader>> = {},
) {
  const onCreateSession = vi.fn();
  render(
    <Provider store={makeStore()}>
      <BossProjectGroupHeader
        name="clawdao"
        count={3}
        collapsed={false}
        onToggle={() => {}}
        onCreateSession={onCreateSession}
        createSessionTestId={NEW_SESSION_TESTID}
        project={FIXTURE}
        actionsTestId={ACTIONS_TESTID}
        {...overrides}
      />
    </Provider>,
  );
  return { onCreateSession };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BossProjectGroupHeader —— 老板页应用分组头（批注 2026-12-13 四次）', () => {
  it('G1 渲染 ⋯，点开后是员工页同款四项应用操作（归档已挪到会话菜单）', () => {
    renderHeader();
    fireEvent.click(screen.getByTestId(ACTIONS_TESTID));

    expect(screen.getByTestId(`project-action-pin-${FIXTURE.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-action-reveal-${FIXTURE.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-action-rename-${FIXTURE.id}`)).toBeTruthy();
    // 批注（2026-12-13 五次）—— 归档不在应用级菜单里了（改为会话级）
    expect(screen.queryByTestId(`project-action-archive-${FIXTURE.id}`)).toBeNull();
    expect(screen.getByTestId(`project-action-remove-${FIXTURE.id}`)).toBeTruthy();
  });

  it('G2 「+ 为应用创建新会话」与 ⋯ 并存，点「+」只建会话', () => {
    const { onCreateSession } = renderHeader();

    fireEvent.click(screen.getByTestId(NEW_SESSION_TESTID));

    expect(onCreateSession).toHaveBeenCalledTimes(1);
    // 点「+」不应该顺带把 ⋯ 菜单打开
    expect(screen.queryByTestId(`project-action-pin-${FIXTURE.id}`)).toBeNull();
  });

  it('G3 找不到应用真身 ⇒ 不渲染 ⋯（避免空 id dispatch）', () => {
    renderHeader({ project: null });
    expect(screen.queryByTestId(ACTIONS_TESTID)).toBeNull();
    // 分组本身仍然可见（折叠 / 「+」不受影响）
    expect(screen.getByText('clawdao')).toBeTruthy();
    expect(screen.getByTestId(NEW_SESSION_TESTID)).toBeTruthy();
  });
});
