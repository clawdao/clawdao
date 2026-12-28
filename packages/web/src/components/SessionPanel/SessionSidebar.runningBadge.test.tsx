// @vitest-environment jsdom
/**
 * SessionSidebar.runningBadge.test.tsx — v1.0.39 / plan 195
 *
 * 用户批注（2026-12-13）的行为级守卫：
 *   · 批注 2 —— 应用分组头汇总「运行中任务数」徽标 + 淡蓝背景；
 *     **折叠态也可见**（不用展开就知道哪个应用在跑活）；
 *   · 批注 3 —— 派工执行中的会话行用**动效** spinner（animate-spin）
 *     替代静态红色数字徽标；运行结束 ⇒ 徽标 / 背景都消失。
 *
 * 状态来源复用现有机制：`dispatch.slice`（sidecar 投影）与
 * `chatTaskRegistry`（在飞回合）⇒ 本文件同时钉住两条来源。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup, act } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOpts?: string | { defaultValue?: string }) => {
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

// Subcomponents pulled in by SessionSidebar — keep their render graph out.
vi.mock('./OrgMemberCollapsible', () => ({ OrgMemberCollapsible: () => null }));
vi.mock('./NewProjectMenu', () => ({ NewProjectMenu: () => null }));
vi.mock('./ProjectActionsMenu', () => ({ ProjectActionsMenu: () => null }));
vi.mock('../GoalPanel/GoalIndicator', () => ({ GoalIndicator: () => null }));
vi.mock('../../store/slices/goalSlice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/slices/goalSlice')>();
  return {
    ...actual,
    fetchAllGoals: () => ({ type: 'goal/__mock_fetchAllGoals' }),
  };
});

import projectReducer, { type ProjectState } from '../../store/slices/project.slice';
import askQuestionReducer from '../../store/slices/askQuestion.slice';
import {
  dispatchReducer,
  dispatchStarted,
  dispatchCompleted,
  type DispatchItem,
} from '../../store/slices/dispatch.slice';
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';
import SessionSidebar from './SessionSidebar';
import type { Session } from '../../store/sessionSlice';
import type { Project, ProjectStatus } from '../../apps/project/types';

const CWD = '/work/alpha';
const TASK_KEY = 'clawdao:employee:emp-1:task-9';

function makeProject(): Project {
  return {
    id: 'alpha',
    name: 'alpha',
    path: CWD,
    description: '',
    sourceType: 'local' as const,
    tags: [],
    version: '1.0.0',
    createdAt: '2026-12-13T10:00:00Z',
    updatedAt: '2026-12-13T10:00:00Z',
    pinned: false,
    status: 'active' as ProjectStatus,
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
    createdAt: '2026-12-13T10:00:00Z',
    updatedAt: '2026-12-13T10:00:00Z',
    projectId: null,
    ...over,
  };
}

function makeDispatch(over: Partial<DispatchItem> = {}): DispatchItem {
  return {
    dispatchId: 'd-1',
    sessionKey: 'clawdao:employee:ceo',
    employeeId: 'emp-1',
    employeeName: 'Zuckerberg',
    employeeSessionKey: TASK_KEY,
    projectPath: CWD,
    taskTitle: '修文章',
    startedAt: '2026-12-13T10:00:00Z',
    status: 'running',
    ...over,
  };
}

const noop = () => undefined;

function renderSidebar(sessions: Session[], projects: Record<string, string> = {}) {
  const store = configureStore({
    reducer: { project: projectReducer, askQuestion: askQuestionReducer, dispatch: dispatchReducer },
    preloadedState: {
      project: {
        projects: [makeProject()],
        activeProjectId: 'alpha',
        loading: false,
        error: null,
      } as ProjectState,
    },
  });
  const result = render(
    <Provider store={store}>
      <SessionSidebar
        sessions={sessions}
        activeSessionId={null}
        pins={[]}
        projectPins={new Set()}
        projects={projects}
        onSelect={noop}
        onDelete={noop}
        onRename={noop}
        togglePin={noop}
        onAssignProject={noop}
        onRemoveProject={noop}
        onRestoreArchived={noop}
        onArchive={noop}
      />
    </Provider>,
  );
  return { ...result, store };
}

beforeEach(() => {
  try {
    localStorage.removeItem('clawdao.projects.v1');
    localStorage.removeItem('clawdao.sessionPanel.collapsedProjects');
  } catch { /* ignore */ }
});

afterEach(() => {
  cleanup();
  chatTaskRegistry.__resetForTests();
});

describe('SessionSidebar —— 运行中任务可见性（批注 2 / 批注 3）', () => {
  it('批注 2+3：在途派工 ⇒ 分组徽标计数 + 淡蓝背景 + 会话行动效 spinner', () => {
    const session = makeSession({ id: TASK_KEY, title: '在 ddn-hub 仓库' });
    const { store, container } = renderSidebar([session], { [TASK_KEY]: CWD });
    act(() => { store.dispatch(dispatchStarted(makeDispatch())); });

    const groupBadge = screen.getByTestId(`sidebar-project-running-badge-${CWD}`);
    expect(groupBadge.textContent).toBe('1');
    // 动效判据：spinner 的 animate-spin 圆环（不是静态数字胶囊）。
    expect(groupBadge.querySelector('.animate-spin')).toBeTruthy();
    expect(container.querySelector('[data-running="true"]')).toBeTruthy();

    const rowBadge = screen.getByTestId('session-row-dispatch-running-dot');
    expect(rowBadge.querySelector('.animate-spin')).toBeTruthy();
    expect(rowBadge.textContent).toBe('1');
  });

  it('批注 3：派工结束 ⇒ 行徽标 / 分组徽标 / 背景全部消失', () => {
    const session = makeSession({ id: TASK_KEY, title: '在 ddn-hub 仓库' });
    const { store, container } = renderSidebar([session], { [TASK_KEY]: CWD });
    act(() => { store.dispatch(dispatchStarted(makeDispatch())); });
    expect(screen.getByTestId('session-row-dispatch-running-dot')).toBeTruthy();

    act(() => { store.dispatch(dispatchCompleted({ dispatchId: 'd-1', ok: true })); });
    expect(screen.queryByTestId('session-row-dispatch-running-dot')).toBeNull();
    expect(screen.queryByTestId(`sidebar-project-running-badge-${CWD}`)).toBeNull();
    expect(container.querySelector('[data-running="true"]')).toBeNull();
  });

  it('批注 2：分组折叠时徽标仍可见（不用展开就知道哪个应用在跑活）', () => {
    localStorage.setItem('clawdao.sessionPanel.collapsedProjects', JSON.stringify([CWD]));
    const session = makeSession({ id: TASK_KEY, title: '在 ddn-hub 仓库' });
    const { store } = renderSidebar([session], { [TASK_KEY]: CWD });
    act(() => { store.dispatch(dispatchStarted(makeDispatch())); });

    expect(screen.getByTestId(`sidebar-project-running-badge-${CWD}`)).toBeTruthy();
    // 折叠 ⇒ 会话行不渲染，但分组徽标还在。
    expect(screen.queryByTestId('session-row-dispatch-running-dot')).toBeNull();
  });

  it('registry 在飞回合同样驱动分组徽标；回合结束 ⇒ 消失', () => {
    const session = makeSession({ id: 's-live', title: '员工自己跑的一轮' });
    const { container } = renderSidebar([session], { 's-live': CWD });
    act(() => {
      chatTaskRegistry.register({ sessionId: 's-live', aborter: () => ({ cancelled: true }) });
    });
    expect(screen.getByTestId(`sidebar-project-running-badge-${CWD}`).textContent).toBe('1');
    expect(container.querySelector('[data-running="true"]')).toBeTruthy();

    act(() => { chatTaskRegistry.finish('s-live'); });
    expect(screen.queryByTestId(`sidebar-project-running-badge-${CWD}`)).toBeNull();
    expect(container.querySelector('[data-running="true"]')).toBeNull();
  });

  it('同应用两单在途 ⇒ 分组徽标按单数 2（与员工 Tab 角标同口径）', () => {
    const a = makeSession({ id: TASK_KEY, title: '单 A' });
    const b = makeSession({ id: 'clawdao:employee:emp-1:task-10', title: '单 B' });
    const { store } = renderSidebar([a, b], {
      [TASK_KEY]: CWD,
      'clawdao:employee:emp-1:task-10': CWD,
    });
    act(() => {
      store.dispatch(dispatchStarted(makeDispatch({ dispatchId: 'd-1' })));
      store.dispatch(dispatchStarted(makeDispatch({
        dispatchId: 'd-2',
        employeeSessionKey: 'clawdao:employee:emp-1:task-10',
      })));
    });
    expect(screen.getByTestId(`sidebar-project-running-badge-${CWD}`).textContent).toBe('2');
  });

  it('没有在跑的任务 ⇒ 两级都没有运行徽标、无背景提示', () => {
    const session = makeSession({ id: TASK_KEY, title: '安静的一行' });
    const { container } = renderSidebar([session], { [TASK_KEY]: CWD });
    expect(screen.queryByTestId(`sidebar-project-running-badge-${CWD}`)).toBeNull();
    expect(screen.queryByTestId('session-row-dispatch-running-dot')).toBeNull();
    expect(container.querySelector('[data-running="true"]')).toBeNull();
  });
});