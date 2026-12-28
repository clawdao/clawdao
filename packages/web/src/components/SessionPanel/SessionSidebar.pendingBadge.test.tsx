// @vitest-environment jsdom
/**
 * SessionSidebar.pendingBadge.test.tsx — v1.0.37 / plan 147
 *
 * **第二级**（应用分组）与**第三级**（会话标题）的「有问题需要回答」提示。
 *
 * ## 为什么第三级最容易做错
 *
 * 待答问题的 `sessionKey` 是**员工任务会话**的 key：
 * `clawdao:employee:<empId>:<sessionId>`。
 *
 * 而侧栏会话行的 `topicForSession()`（`SessionSidebar.tsx` 顶部）给的是
 * **员工级** topic `clawdao:employee:<empId>` ——
 *   ① 同一个员工的**所有**任务会话都撞这一个 key；
 *   ② sidecar 建的任务会话在 store 里 `employeeId` / `agentIds` 都是空的
 *      ⇒ `topicForSession()` 直接返回 `undefined`。
 * ⇒ 用它当判据 ⇒ 既认不出是哪一单，也会误伤同员工的其它会话。
 *
 * ⇒ 正确判据 = **会话自己的 key**（`session.id`）与待答清单的 `sessionKey`
 *   **归一后**相等（`sessionIdentity.sessionKeyIdOf`）。
 *   本文件把这个判据钉死（含「同员工的另一单不得误伤」的反例）。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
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
import askQuestionReducer, {
  syncPendingQuestions,
  type PendingQuestion,
} from '../../store/slices/askQuestion.slice';
import SessionSidebar from './SessionSidebar';
import type { Session } from '../../store/sessionSlice';
import type { Project, ProjectStatus } from '../../apps/project/types';

const EMP = 'emp-1';
const CWD = '/work/alpha';
/** 本单的任务会话 key（= 侧栏那一行的 `session.id`）。 */
const TASK_KEY = `clawdao:employee:${EMP}:task-9`;
/** 同一个员工的**另一单**（不得误伤）。 */
const OTHER_TASK_KEY = `clawdao:employee:${EMP}:task-10`;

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

function makePending(over: Partial<PendingQuestion> = {}): PendingQuestion {
  return {
    callId: 'call-1',
    sessionKey: TASK_KEY,
    employeeId: EMP,
    projectId: 'alpha',
    projectPath: CWD,
    question: '要按 A 还是 B？',
    options: [{ label: 'A' }, { label: 'B' }],
    multiSelect: false,
    timeoutMs: 60_000,
    createdAt: Date.now(),
    expiresAt: null,
    ...over,
  };
}

const noop = () => undefined;

function renderSidebar(
  sessions: Session[],
  pending: PendingQuestion[] = [],
  extra: { projects?: Record<string, string>; onSelect?: (id: string) => void } = {},
) {
  const store = configureStore({
    reducer: { project: projectReducer, askQuestion: askQuestionReducer },
    preloadedState: {
      project: {
        projects: [makeProject({ id: 'alpha', name: 'alpha', path: CWD })],
        activeProjectId: 'alpha',
        loading: false,
        error: null,
      } as ProjectState,
    },
  });
  if (pending.length) {
    store.dispatch(syncPendingQuestions({ questions: pending }));
  }
  const onSelect = extra.onSelect ?? vi.fn();
  render(
    <Provider store={store}>
      <SessionSidebar
        sessions={sessions}
        activeSessionId={null}
        pins={[]}
        projectPins={new Set()}
        projects={extra.projects ?? {}}
        onSelect={onSelect}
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
  return { onSelect };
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

describe('SessionSidebar —— 「有问题需要回答」（第二级 / 第三级）', () => {
  it('第二级：待答问题的 projectPath === 分组路径 ⇒ 分组标题上有徽标', () => {
    const session = makeSession({ id: TASK_KEY, title: '发布 ClawDao', projectId: 'alpha' });
    renderSidebar([session], [makePending()], { projects: { [TASK_KEY]: CWD } });

    const badge = screen.getByTestId(`sidebar-project-pending-badge-${CWD}`);
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('title')).toBe('有问题需要回答');
    expect(badge.textContent).toBe('1');
  });

  it('第二级：路径对不上 ⇒ 分组上没有徽标', () => {
    const session = makeSession({ id: TASK_KEY, title: '发布 ClawDao', projectId: 'alpha' });
    renderSidebar(
      [session],
      [makePending({ projectPath: '/work/other' })],
      { projects: { [TASK_KEY]: CWD } },
    );

    expect(screen.queryByTestId(`sidebar-project-pending-badge-${CWD}`)).toBeNull();
  });

  it('第三级：会话自己的 key 与待答清单的 sessionKey 对上 ⇒ 该行有徽标', () => {
    const session = makeSession({ id: TASK_KEY, title: '发布 ClawDao', projectId: 'alpha' });
    renderSidebar([session], [makePending()], { projects: { [TASK_KEY]: CWD } });

    const badge = screen.getByTestId(`session-row-pending-badge-${TASK_KEY}`);
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('title')).toBe('有问题需要回答');
  });

  it('⭐ 第三级：同一个员工的**另一单**任务会话不得误伤', () => {
    const mine = makeSession({ id: TASK_KEY, title: '本单', projectId: 'alpha' });
    const other = makeSession({ id: OTHER_TASK_KEY, title: '另一单', projectId: 'alpha' });
    renderSidebar([mine, other], [makePending()], {
      projects: { [TASK_KEY]: CWD, [OTHER_TASK_KEY]: CWD },
    });

    expect(screen.getByTestId(`session-row-pending-badge-${TASK_KEY}`)).toBeTruthy();
    expect(screen.queryByTestId(`session-row-pending-badge-${OTHER_TASK_KEY}`)).toBeNull();
  });

  it('第三级：会话 key 是规范形态（clawdao:session:<sid>）时也能对上', () => {
    const session = makeSession({ id: 'clawdao:session:task-9', title: '规范形态', projectId: 'alpha' });
    renderSidebar([session], [makePending()], { projects: { 'clawdao:session:task-9': CWD } });

    expect(screen.getByTestId('session-row-pending-badge-clawdao:session:task-9')).toBeTruthy();
  });

  it('没有待答问题 ⇒ 两级都没有徽标', () => {
    const session = makeSession({ id: TASK_KEY, title: '发布 ClawDao', projectId: 'alpha' });
    renderSidebar([session], [], { projects: { [TASK_KEY]: CWD } });

    expect(screen.queryByTestId(`sidebar-project-pending-badge-${CWD}`)).toBeNull();
    expect(screen.queryByTestId(`session-row-pending-badge-${TASK_KEY}`)).toBeNull();
  });

  it('⭐ 第三级可点击：点会话标题/徽标 ⇒ 选中该会话（弹窗由全局队列自动弹出）', () => {
    const session = makeSession({ id: TASK_KEY, title: '发布 ClawDao', projectId: 'alpha' });
    const { onSelect } = renderSidebar([session], [makePending()], {
      projects: { [TASK_KEY]: CWD },
    });

    fireEvent.click(screen.getByTestId(`session-row-pending-badge-${TASK_KEY}`));
    expect(onSelect).toHaveBeenCalledWith(TASK_KEY);
  });
});
