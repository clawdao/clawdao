// @vitest-environment jsdom
/**
 * SessionSidebar.archive.test.tsx — v1.0.28 bug 026
 *
 * Regression: when a session's `projectId` points to a project that no
 * longer exists in `projectSlice.projects` (deleted / archived / stale
 * data from before the cleanup logic landed), the session used to
 * either:
 *   (a) drop into the loose 「任务」 bucket with a confusing
 *       `<project cwd="...">` placeholder title, or
 *   (b) materialise an empty project group with no real project record,
 *       so the `⋯` and `+` actions had nothing to bind to.
 *
 * The fix is a two-step pipeline:
 *   1) `useSessionMeta` → `archiveOrphanSessions` thunk detects sessions
 *      whose projectId can't be resolved to an active project, and
 *      marks them with `archived: true` (data preserved, projectId
 *      preserved).
 *   2) `SessionSidebar` filters archived sessions OUT of the main
 *      groups (置顶 / 应用 / 任务) and INTO a dedicated "归档"
 *      collapsible section. The user can restore or delete from there.
 *
 * This test exercises the *sidebar* half of the pipeline: it does
 * not dispatch the thunk — it just hands the sidebar a mix of
 * archived / non-archived sessions and verifies the rendering.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOpts?: string | { defaultValue?: string }) => {
      // 兼容两种调用方式：t(key, 'fallback') 或 t(key, { defaultValue })
      if (typeof fallbackOrOpts === 'string') return fallbackOrOpts;
      return fallbackOrOpts?.defaultValue ?? key;
    },
  }),
}));

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: vi.fn(async () => ({
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
    })),
  },
}));

// Subcomponents pulled in by SessionSidebar — keep their full render
// graph out of this regression test so we only assert sidebar behaviour.
vi.mock('./OrgMemberCollapsible', () => ({
  OrgMemberCollapsible: () => null,
}));
vi.mock('./NewProjectMenu', () => ({
  NewProjectMenu: () => null,
}));
vi.mock('./ProjectActionsMenu', () => ({
  ProjectActionsMenu: () => null,
}));
vi.mock('../GoalPanel/GoalIndicator', () => ({
  GoalIndicator: () => null,
}));
vi.mock('../../store/slices/goalSlice', async (importOriginal) => {
  // 只把 fetchAllGoals 替成 no-op（避免 useEffect 真去抓远端），保留 default reducer
  // 与其它 selector 让 rootStore 能正常 mount。
  const actual = await importOriginal<typeof import('../../store/slices/goalSlice')>();
  return {
    ...actual,
    fetchAllGoals: () => ({ type: 'goal/__mock_fetchAllGoals' }),
  };
});

import projectReducer, { type ProjectState } from '../../store/slices/project.slice';
import SessionSidebar from './SessionSidebar';
import type { Session } from '../../store/sessionSlice';
import type { Project, ProjectStatus } from '../../apps/project/types';

function makeProject(over: Partial<Project> & Pick<Project, 'id' | 'name' | 'path'>): Project {
  return {
    description: '',
    sourceType: 'local' as const,
    tags: [],
    version: '1.0.0',
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:00:00Z',
    pinned: false,
    status: 'active' as ProjectStatus,
    ...over,
  };
}

function makeSession(over: Partial<Session> & Pick<Session, 'id'>): Session {
  return {
    title: '',
    agentIds: [],
    messages: [],
    characterId: null,
    avatarType: null,
    avatarModelUrl: null,
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:00:00Z',
    projectId: null,
    ...over,
  };
}

function makeStore(projects: Project[] = []) {
  const state: ProjectState = {
    projects,
    activeProjectId: projects[0]?.id ?? null,
    loading: false,
    error: null,
  };
  return configureStore({ reducer: { project: projectReducer }, preloadedState: { project: state } });
}

const noop = () => undefined;

function renderSidebar(
  sessions: Session[],
  extra: {
    pins?: string[];
    projects?: Record<string, string>;
    onRestoreArchived?: (id: string) => void;
    onArchive?: (id: string) => void;
  } = {}
) {
  const onRestore = extra.onRestoreArchived ?? vi.fn();
  const onArchive = extra.onArchive ?? vi.fn();
  return {
    onRestore,
    onArchive,
    ...render(
      <Provider store={makeStore([makeProject({ id: 'alpha', name: 'alpha', path: '/work/alpha' })])}>
        <SessionSidebar
          sessions={sessions}
          activeSessionId={null}
          pins={extra.pins ?? []}
          projectPins={new Set()}
          projects={extra.projects ?? {}}
          onSelect={noop}
          onDelete={noop}
          onRename={noop}
          togglePin={noop}
          onAssignProject={noop}
          onRemoveProject={noop}
          onRestoreArchived={onRestore}
          onArchive={onArchive}
        />
      </Provider>
    ),
  };
}

beforeEach(() => {
  try {
    localStorage.removeItem('clawdao.projects.v1');
    localStorage.removeItem('clawdao.sessionPanel.collapsedProjects');
  } catch { /* ignore */ }
});

afterEach(() => {
  cleanup();
});

describe('SessionSidebar — v1.0.28 bug 026 archived session bucket', () => {
  it('keeps archived sessions out of the main (置顶 / 应用 / 任务) groups', () => {
    // 3 sessions: a live one bound to alpha, an archived orphan, and a
    // loose task. The archived one must not pollute the main groups.
    const archived = makeSession({
      id: 's-archived',
      title: '<project cwd="/Users/devuser/.claude/projects/deleted-app">',
      projectId: 'deleted', // orphan-ish: project not in store
      archived: true,
    });
    const live = makeSession({ id: 's-live', title: '有效会话', projectId: 'alpha' });
    const loose = makeSession({ id: 's-loose', title: '无项目会话', projectId: null });
    const projectsMap: Record<string, string> = { 's-live': '/work/alpha' };

    renderSidebar([live, archived, loose], { projects: projectsMap });

    // 主分组正常
    expect(screen.getByText('alpha')).toBeTruthy();
    expect(screen.getByText('任务')).toBeTruthy();
    // loose session 渲染在 任务 区
    const tasksHeader = screen.getByText('任务').parentElement!;
    expect(within(tasksHeader.parentElement!).getByText('无项目会话')).toBeTruthy();
    // 关键断言：archived session 只出现在「归档」分组里（不在主分组内）
    const archiveSection = screen.getByTestId('sidebar-archived-section');
    expect(within(archiveSection).getByText(archived.title!)).toBeTruthy();
    expect(screen.queryAllByText(archived.title!)).toHaveLength(1);
  });

  /**
   * ⭐ 批注（2026-12-13 十一次）——「归档」和「应用」一样是**分组名**，
   *   不是折叠按钮：用同一个 SectionHeader、行始终列出（恢复入口在行菜单里）。
   */
  it('「归档」是一个普通分组名（不是折叠按钮），归档行始终列出', () => {
    const archived1 = makeSession({
      id: 's-archive-1',
      title: '归档 A',
      projectId: 'gone-1',
      archived: true,
    });
    const archived2 = makeSession({
      id: 's-archive-2',
      title: '归档 B',
      projectId: 'gone-2',
      archived: true,
    });
    const live = makeSession({ id: 's-live', title: '主会话', projectId: 'alpha' });
    const projectsMap: Record<string, string> = { 's-live': '/work/alpha' };

    renderSidebar([live, archived1, archived2], { projects: projectsMap });

    // 分组名出现，且不再有折叠按钮
    const section = screen.getByTestId('sidebar-archived-section');
    expect(section.textContent).toMatch(/归档/);
    expect(screen.queryByTestId('sidebar-archive-toggle')).toBeNull();

    // 行始终列出（不需要先展开）
    expect(screen.getByTestId(`sidebar-archive-row-${archived1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`sidebar-archive-row-${archived2.id}`)).toBeTruthy();
  });

  it('exposes a "恢复" action on each archived row that calls onRestoreArchived', () => {
    const archived = makeSession({
      id: 's-restore-me',
      title: '可恢复',
      projectId: 'gone',
      archived: true,
    });

    const { onRestore } = renderSidebar([archived], { projects: {} });

    // 行始终可见（归档已是普通分组，不需要先展开）
    // 打开 ⋯ 菜单
    fireEvent.click(screen.getByTestId(`sidebar-archive-actions-${archived.id}`));
    // 点恢复
    fireEvent.click(screen.getByTestId(`sidebar-archive-restore-${archived.id}`));

    expect(onRestore).toHaveBeenCalledWith(archived.id);
  });

  it('hides pinned archived sessions from the 置顶 section', () => {
    // 即便之前置顶过,archived=true 之后也不能进 置顶 区。
    const alpha = makeProject({ id: 'alpha', name: 'alpha', path: '/work/alpha' });
    const pinnedArchived = makeSession({
      id: 's-pinned-archived',
      title: '置顶的归档',
      projectId: 'gone',
      pinned: undefined, // pin 不在 Session 上,只看 pins 数组
      archived: true,
    });
    const pinnedLive = makeSession({
      id: 's-pinned-live',
      title: '置顶的正常',
      projectId: 'alpha',
      archived: false,
    });
    const projectsMap: Record<string, string> = { 's-pinned-live': '/work/alpha' };

    render(
      <Provider store={makeStore([alpha])}>
        <SessionSidebar
          sessions={[pinnedLive, pinnedArchived]}
          activeSessionId={null}
          pins={['s-pinned-live', 's-pinned-archived']}
          projectPins={new Set()}
          projects={projectsMap}
          onSelect={noop}
          onDelete={noop}
          onRename={noop}
          togglePin={noop}
          onAssignProject={noop}
          onRemoveProject={noop}
          onRestoreArchived={noop}
          onArchive={noop}
        />
      </Provider>
    );

    // 正常置顶会话出现
    expect(screen.getByText('置顶的正常')).toBeTruthy();
    // 归档的置顶会话不在「置顶」区，而是落在「归档」分组里
    const archiveSection = screen.getByTestId('sidebar-archived-section');
    expect(within(archiveSection).getByText('置顶的归档')).toBeTruthy();
  });
  /**
   * ⭐ 批注（2026-12-13 五次）——「归档任务」改名「归档会话」并挪到会话 ⋯ 菜单。
   *
   * 员工页与老板页同步：这里的行菜单必须给出「归档会话」，点下去把**这条会话**
   * 交给父组件（父组件 dispatch archived:true ⇒ 行落进「已归档」区，可恢复）。
   */
  it('⭐ 会话 ⋯ 菜单里有「归档会话」，点了只调 onArchive（不误删 / 不误选中）', () => {
    const live = makeSession({ id: 's-live', title: '干活中的会话' });
    const { onArchive, onRestore } = renderSidebar([live], { onArchive: vi.fn() });

    fireEvent.click(screen.getByTitle('操作'));
    const item = screen.getByTestId('employee-session-archive');
    expect(item.textContent?.trim()).toBe('归档会话');
    fireEvent.click(item);

    expect(onArchive).toHaveBeenCalledWith('s-live');
    expect(onRestore).not.toHaveBeenCalled();
  });
});
