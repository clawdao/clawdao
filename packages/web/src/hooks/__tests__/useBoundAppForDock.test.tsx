/**
 * useBoundAppForDock.test.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Locks the dock's "current app" resolution rules:
 *
 *   route: 'stage'     → ceoSession.projectId  → activeProjectId
 *   route: 'sessions'  → sessionProjectId      → draftProjectId
 *                                          → activeProjectId
 *                                          → null
 *
 * 2026-09-10 hotfix-3 (sessions path): added the `activeProjectId`
 * fallback so the dock surfaces the file tree when the user picks
 * an app in the ChatInput's `<ProjectDirSelector />` chip but
 * hasn't opened / drafted a session yet.
 *
 * 2026-09-10 hotfix-4 (stage path): same fix landed for the boss
 * stage. The CEO session is usually project-less (CEO is its own
 * dimension from the user's app), so without the chip fallback
 * the boss stage's dock was permanently empty. Session-level
 * bindings (CEO / active session / draft) still win over the
 * chip, so a CEO session that has explicitly bound a project
 * keeps that binding even when the chip is on something else.
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { useBoundAppForDock } from '../useBoundAppForDock';
import projectReducer, { setActiveProject } from '../../store/slices/project.slice';
import ceoChatReducer from '../../store/slices/ceoChat.slice';
import sessionReducer from '../../store/sessionSlice';
import type { Project } from '../../apps/project/types';
import type { CeoChatState } from '../../store/slices/ceoChat.slice';
import type { SessionState } from '../../store/sessionSlice';
import type { ProjectState } from '../../store/slices/project.slice';

const PROJECTS: Project[] = [
  {
    id: 'app-session',
    name: 'session-app',
    description: '',
    path: '/Users/me/session-app',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    pinned: false,
    status: 'active',
  },
  {
    id: 'app-draft',
    name: 'draft-app',
    description: '',
    path: '/Users/me/draft-app',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    pinned: false,
    status: 'active',
  },
  {
    id: 'app-active',
    name: 'chip-app',
    description: '',
    path: '/Users/me/chip-app',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    pinned: false,
    status: 'active',
  },
];

interface PreloadedState {
  project: ProjectState;
  ceoChat: CeoChatState;
  session: SessionState;
}

function makeStore(preloaded: Partial<PreloadedState>) {
  const projectState: ProjectState = {
    projects: PROJECTS,
    activeProjectId: null,
    loading: false,
    error: null,
    ...preloaded.project,
  };
  const ceoChatState: CeoChatState = {
    sessions: [],
    activeSessionId: null,
    messages: [],
    pinnedIds: [],
    ...preloaded.ceoChat,
  };
  const sessionState: SessionState = {
    sessions: [],
    activeSessionId: null,
    draftProjectId: null,
    loading: false,
    error: null,
    ...preloaded.session,
  };
  return configureStore({
    reducer: {
      project: projectReducer,
      ceoChat: ceoChatReducer,
      session: sessionReducer,
    },
    preloadedState: {
      project: projectState,
      ceoChat: ceoChatState,
      session: sessionState,
    },
  });
}

function makeWrapper(store: ReturnType<typeof makeStore>) {
  return ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
}

describe('useBoundAppForDock — route: stage', () => {
  it('binds the active CEO session\'s project', () => {
    const store = makeStore({
      ceoChat: {
        sessions: [
          { id: 'ceo-1', title: 'CEO', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: 'app-session' },
        ],
        activeSessionId: 'ceo-1',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('ceo-session');
  });

  it('returns null when no CEO session is active', () => {
    const store = makeStore({});
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project).toBeNull();
    expect(result.current.source).toBeNull();
  });

  it('falls back to the chat-input chip when the CEO session has no projectId (hotfix-4)', () => {
    // This is the user's reported scenario: boss stage with a
    // project-less CEO session, and the chat-input chip has
    // already selected an app via `<ProjectDirSelector />`.
    // Without the fallback the boss-stage dock was permanently
    // empty; with it, the dock surfaces the file tree the
    // moment the chip is set.
    const store = makeStore({
      project: { activeProjectId: 'app-active' },
      ceoChat: {
        sessions: [
          // CEO session exists but has no projectId (the
          // common case — CEO is its own dimension from the
          // user's app).
          { id: 'ceo-1', title: 'CEO', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: null },
        ],
        activeSessionId: 'ceo-1',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-active');
    expect(result.current.source).toBe('active-project');
  });

  it('CEO session\'s projectId wins over the chat-input chip (hotfix-4)', () => {
    // The CEO session is the conversation context the user is
    // actually in; the chip is a separate "I want to work on
    // this app" signal. A CEO session that has explicitly
    // bound a project keeps that binding even when the chip
    // is on something else — otherwise the user would see the
    // dock yank away from their conversation every time they
    // touched the chip. Regression lock for the resolution
    // order.
    const store = makeStore({
      project: { activeProjectId: 'app-active' },
      ceoChat: {
        sessions: [
          { id: 'ceo-1', title: 'CEO', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: 'app-session' },
        ],
        activeSessionId: 'ceo-1',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('ceo-session');
  });

  it('re-runs the chip selection synchronously on the boss stage (hotfix-4)', () => {
    // Sanity check mirroring the sessions-path case: the
    // boss stage must also reflect `setActiveProject` flips
    // without a page refresh.
    const store = makeStore({
      ceoChat: {
        sessions: [
          { id: 'ceo-1', title: 'CEO', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: null },
        ],
        activeSessionId: 'ceo-1',
      },
    });
    const { result, rerender } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project).toBeNull();
    expect(result.current.source).toBeNull();

    act(() => {
      store.dispatch(setActiveProject('app-active'));
    });
    rerender();
    expect(result.current.project?.id).toBe('app-active');
    expect(result.current.source).toBe('active-project');
  });
});

describe('useBoundAppForDock — route: sessions (priority chain)', () => {
  it('priority 1: active session\'s projectId wins over draft + chip', () => {
    const store = makeStore({
      session: {
        sessions: [
          { id: 'sess-1', title: 'S', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: 'app-session' },
        ],
        activeSessionId: 'sess-1',
        draftProjectId: 'app-draft',
      },
      project: { activeProjectId: 'app-active' },
    });
    const { result } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('session-panel');
  });

  it('priority 2: draftProjectId wins when no active session has a project', () => {
    const store = makeStore({
      session: {
        sessions: [
          // Active session exists but has no projectId.
          { id: 'sess-1', title: 'S', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: null },
        ],
        activeSessionId: 'sess-1',
        draftProjectId: 'app-draft',
      },
      project: { activeProjectId: 'app-active' },
    });
    const { result } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-draft');
    expect(result.current.source).toBe('draft');
  });

  it('priority 3 (hotfix-3): activeProjectId wins when only the chip is set', () => {
    // The exact scenario from the bug report: the user picks an
    // app in the ChatInput's `<ProjectDirSelector />` chip
    // (which dispatches `setActiveProject`) and expects the
    // dock to immediately surface the file tree for that app,
    // even though no session has been opened / drafted yet.
    const store = makeStore({
      session: {
        // No active session and no draft.
        sessions: [],
        activeSessionId: null,
        draftProjectId: null,
      },
      project: { activeProjectId: 'app-active' },
    });
    const { result } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-active');
    expect(result.current.source).toBe('active-project');
  });

  it('returns null when nothing is bound', () => {
    const store = makeStore({});
    const { result } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project).toBeNull();
    expect(result.current.source).toBeNull();
  });

  it('activeProjectId does not override an active session with its own projectId', () => {
    // The chip should NEVER yank the dock away from a session
    // that the user is actively chatting in. Regression lock
    // for the "user in session A while chip shows app B" case.
    const store = makeStore({
      session: {
        sessions: [
          { id: 'sess-1', title: 'S', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: 'app-session' },
        ],
        activeSessionId: 'sess-1',
      },
      project: { activeProjectId: 'app-active' },
    });
    const { result } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('session-panel');
  });

  it('re-runs the chip selection synchronously: the dock updates when activeProjectId flips', () => {
    // Sanity check: a store update to `activeProjectId` while
    // nothing else is bound must propagate to the hook's
    // return value. (The empty state copy flips off and the
    // FileManager mounts.)
    const store = makeStore({
      session: { sessions: [], activeSessionId: null, draftProjectId: null },
    });
    const { result, rerender } = renderHook(() => useBoundAppForDock('sessions'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project).toBeNull();
    expect(result.current.source).toBeNull();

    act(() => {
      store.dispatch(setActiveProject('app-active'));
    });
    rerender();
    expect(result.current.project?.id).toBe('app-active');
    expect(result.current.source).toBe('active-project');
  });
});

/**
 * 2026-10-01 回归锁 — 用户报的场景：老板台上打开一个「已锁定」的旧
 * CEO 会话，输入框 chip 正常显示 `clawdao-wechat-agent 🔒`，右侧栏
 * FileManager 却恒显「当前没有选择应用文件夹」。
 *
 * 根因：项目列表是 localStorage（UUID 会被重新生成），CEO 会话落盘
 * 的 `projectPath` 才是磁盘真身 —— 同一个 path 在
 * `sessions/ceo/session-projects.json` 里甚至同时挂着两个不同 UUID。
 * 修复后 dock 必须和 chip 走同一套解析（path 优先 → id 兜底）。
 */
describe('useBoundAppForDock — 已锁定旧 CEO 会话（2026-10-01 回归锁）', () => {
  it('session projectId 已失效时按 projectPath 命中项目', () => {
    const store = makeStore({
      ceoChat: {
        sessions: [
          {
            id: 'ceo-locked',
            title: '请检查 AGENTS.',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
            messages: [],
            // 旧 UUID：localStorage 项目列表被清过，已不在列表里
            projectId: 'stale-uuid-from-old-localstorage',
            projectPath: '/Users/me/session-app',
          },
        ],
        activeSessionId: 'ceo-locked',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('ceo-session');
  });

  it('path 带结尾斜杠也能命中（trailing separator 容错）', () => {
    const store = makeStore({
      ceoChat: {
        sessions: [
          {
            id: 'ceo-locked',
            title: 'T',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
            messages: [],
            projectId: 'stale-uuid',
            projectPath: '/Users/me/session-app/',
          },
        ],
        activeSessionId: 'ceo-locked',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
  });

  it('只有 projectId（无 path）的老行仍按 id 解析，行为不回归', () => {
    const store = makeStore({
      ceoChat: {
        sessions: [
          { id: 'ceo-1', title: 'CEO', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [], projectId: 'app-session' },
        ],
        activeSessionId: 'ceo-1',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-session');
    expect(result.current.source).toBe('ceo-session');
  });

  it('CEO 绑定完全解析不到项目时降级到 chip，而不是空态', () => {
    const store = makeStore({
      project: { activeProjectId: 'app-active' },
      ceoChat: {
        sessions: [
          {
            id: 'ceo-locked',
            title: 'T',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
            messages: [],
            projectId: 'stale-uuid',
            projectPath: '/Users/me/gone-from-list',
          },
        ],
        activeSessionId: 'ceo-locked',
      },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project?.id).toBe('app-active');
    expect(result.current.source).toBe('active-project');
  });

  it('activeProjectId 指向已删除项目时返回 null（不硬造 Project）', () => {
    const store = makeStore({
      project: { activeProjectId: 'also-stale' },
    });
    const { result } = renderHook(() => useBoundAppForDock('stage'), {
      wrapper: makeWrapper(store),
    });
    expect(result.current.project).toBeNull();
    expect(result.current.source).toBeNull();
  });
});
