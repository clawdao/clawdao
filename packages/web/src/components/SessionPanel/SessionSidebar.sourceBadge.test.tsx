// @vitest-environment jsdom
/**
 * SessionSidebar.sourceBadge.test.tsx —— ⭐ 2026-12-11（用户批注）
 *
 * 会话列表里要能一眼看出「这条不是我自己开的对话，是**定时任务 / 承接单**跑出来的」。
 * 判据真值在 `services/session/sessionSource.ts`（另有纯函数单测）；
 * 本文件守**接线**：侧栏那一行真的渲染出徽标，且普通会话不出现徽标。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup } from '@testing-library/react';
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

vi.mock('./OrgMemberCollapsible', () => ({ OrgMemberCollapsible: () => null }));
vi.mock('./NewProjectMenu', () => ({ NewProjectMenu: () => null }));
vi.mock('./ProjectActionsMenu', () => ({ ProjectActionsMenu: () => null }));
vi.mock('../GoalPanel/GoalIndicator', () => ({ GoalIndicator: () => null }));
vi.mock('../../store/slices/goalSlice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/slices/goalSlice')>();
  return { ...actual, fetchAllGoals: () => ({ type: 'goal/__mock_fetchAllGoals' }) };
});

import projectReducer, { type ProjectState } from '../../store/slices/project.slice';
import askQuestionReducer from '../../store/slices/askQuestion.slice';
import SessionSidebar from './SessionSidebar';
import type { Session } from '../../store/sessionSlice';

const MANAGED_KEY = 'clawdao:employee:issue-fixer:managed-CL-3-ab12cd34ef56';
const SCHEDULED_KEY =
  'clawdao:employee:emp-1:task-1f2e3d4c-5b6a-4789-8a0b-1c2d3e4f5a6b-m1abc2de-x7k2pq';
const PLAIN_KEY = 'clawdao:employee:emp-1';

function makeSession(over: Partial<Session> & Pick<Session, 'id'>): Session {
  return {
    title: '',
    agentIds: [],
    messages: [],
    characterId: null,
    avatarType: null,
    avatarModelUrl: null,
    createdAt: '2026-12-11T10:00:00Z',
    updatedAt: '2026-12-11T10:00:00Z',
    projectId: null,
    ...over,
  };
}

const noop = () => undefined;

function renderSidebar(sessions: Session[]) {
  const store = configureStore({
    reducer: { project: projectReducer, askQuestion: askQuestionReducer },
    preloadedState: {
      project: {
        projects: [],
        activeProjectId: null,
        loading: false,
        error: null,
      } as ProjectState,
    },
  });
  render(
    <Provider store={store}>
      <SessionSidebar
        sessions={sessions}
        activeSessionId={null}
        pins={[]}
        projectPins={new Set()}
        projects={{}}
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

describe('SessionSidebar —— 会话来源徽标', () => {
  it('⭐ 承接单执行会话 ⇒ 行上有「承接单」徽标', () => {
    renderSidebar([makeSession({ id: MANAGED_KEY, title: '修复 Windows 兼容性' })]);
    const badge = screen.getByTestId(`session-row-source-${MANAGED_KEY}`);
    expect(badge.textContent).toBe('承接单');
    expect(badge.getAttribute('data-source-kind')).toBe('managed');
  });

  it('⭐ 定时任务执行会话 ⇒ 行上有「定时」徽标', () => {
    renderSidebar([makeSession({ id: SCHEDULED_KEY, title: '每日简报' })]);
    const badge = screen.getByTestId(`session-row-source-${SCHEDULED_KEY}`);
    expect(badge.textContent).toBe('定时');
    expect(badge.getAttribute('data-source-kind')).toBe('scheduled');
  });

  it('⭐ 定时任务前端建的执行会话（标题前缀）也标', () => {
    renderSidebar([makeSession({ id: 's-fe-1', title: '定时 · 每日简报' })]);
    expect(screen.getByTestId('session-row-source-s-fe-1').textContent).toBe('定时');
  });

  it('⚠️ 普通对话不出现来源徽标', () => {
    renderSidebar([makeSession({ id: PLAIN_KEY, title: '帮我写个页面' })]);
    expect(screen.queryByTestId(`session-row-source-${PLAIN_KEY}`)).toBeNull();
  });

  // ⭐ 2026-12-12 —— 用户批注：「这个是定时任务，显示定时任务+日期标题 是不是更好点」
  //   → 最终口径：「最好是：定时任务+标题+时间」⇒ 三段式，不再是任务原文。
  it('⭐ 定时任务的执行会话 ⇒ 标题是「定时任务 · 标题 · MM-DD HH:mm」', () => {
    // 本地时间构造 ⇒ 期望文案与跑测时区无关。
    const createdAt = new Date(2026, 11, 11, 9, 5).toISOString();
    renderSidebar([
      makeSession({ id: SCHEDULED_KEY, title: '定时 · 读一遍今天的日报', createdAt }),
    ]);
    expect(screen.getByText('定时任务 · 读一遍今天的日报 · 12-11 09:05')).toBeTruthy();
    expect(screen.queryByText('定时 · 读一遍今天的日报')).toBeNull();
  });

  it('⭐ 定时会话被手动改名（无前缀）⇒ 中间段显示用户起的名字', () => {
    const createdAt = new Date(2026, 11, 11, 9, 5).toISOString();
    renderSidebar([makeSession({ id: SCHEDULED_KEY, title: '我的科技早报', createdAt })]);
    expect(screen.getByText('定时任务 · 我的科技早报 · 12-11 09:05')).toBeTruthy();
  });

  it('⚠️ 普通对话的标题不受影响', () => {
    renderSidebar([makeSession({ id: PLAIN_KEY, title: '帮我写个页面' })]);
    expect(screen.getByText('帮我写个页面')).toBeTruthy();
  });
});
