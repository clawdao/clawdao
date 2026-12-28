import { describe, it, expect, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { sessionSlice, setActiveSession, addMessage, updateSessionTitle, setSessionArchived, archiveSessions, archiveOrphanSessions } from './sessionSlice';
import projectReducer from './slices/project.slice';
import type { Session } from './sessionSlice';

describe('sessionSlice', () => {
  const initialState = sessionSlice.getInitialState();

  it('should handle setActiveSession', () => {
    const state = sessionSlice.reducer(initialState, setActiveSession('session-1'));
    expect(state.activeSessionId).toBe('session-1');
  });

  it('should handle createSession.fulfilled with characterId', () => {
    const session: Session = {
      id: 'sess-1',
      title: 'Test Session',
      agentIds: ['agent-1'],
      messages: [],
      characterId: 'char-1',
      avatarType: 'vrm',
      avatarModelUrl: 'https://example.com/model.vrm',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const state = sessionSlice.reducer(
      initialState,
      { type: 'session/create/fulfilled', payload: session }
    );
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0].characterId).toBe('char-1');
    expect(state.sessions[0].avatarType).toBe('vrm');
    expect(state.sessions[0].avatarModelUrl).toBe('https://example.com/model.vrm');
    expect(state.activeSessionId).toBe('sess-1');
  });

  it('should handle createSession.fulfilled without characterId', () => {
    const session: Session = {
      id: 'sess-2',
      title: 'No Char Session',
      agentIds: [],
      messages: [],
      characterId: null,
      avatarType: null,
      avatarModelUrl: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const state = sessionSlice.reducer(
      initialState,
      { type: 'session/create/fulfilled', payload: session }
    );
    expect(state.sessions[0].characterId).toBeNull();
    expect(state.sessions[0].avatarType).toBeNull();
  });

  it('should handle loadSessions.fulfilled restoring characterId', () => {
    const sessions: Session[] = [
      {
        id: 'sess-3',
        title: 'Loaded Session',
        agentIds: ['agent-2'],
        messages: [],
        characterId: 'char-2',
        avatarType: 'live2d',
        avatarModelUrl: null,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      },
    ];
    const state = sessionSlice.reducer(
      initialState,
      { type: 'session/load/fulfilled', payload: sessions }
    );
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0].characterId).toBe('char-2');
    expect(state.sessions[0].avatarType).toBe('live2d');
  });

  it('should handle addMessage', () => {
    const baseState = sessionSlice.reducer(
      initialState,
      {
        type: 'session/create/fulfilled',
        payload: {
          id: 'sess-msg',
          title: 'Msg Session',
          agentIds: [],
          messages: [],
          characterId: null,
          avatarType: null,
          avatarModelUrl: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as Session,
      }
    );
    const state = sessionSlice.reducer(
      baseState,
      addMessage({
        sessionId: 'sess-msg',
        message: {
          id: 'msg-1',
          role: 'user',
          content: 'Hello',
          timestamp: new Date().toISOString(),
        },
      })
    );
    const session = state.sessions.find((s) => s.id === 'sess-msg');
    expect(session?.messages).toHaveLength(1);
    expect(session?.messages[0].content).toBe('Hello');
  });

  it('should handle updateSessionTitle', () => {
    const baseState = sessionSlice.reducer(
      initialState,
      {
        type: 'session/create/fulfilled',
        payload: {
          id: 'sess-title',
          title: 'Old Title',
          agentIds: [],
          messages: [],
          characterId: null,
          avatarType: null,
          avatarModelUrl: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as Session,
      }
    );
    const state = sessionSlice.reducer(
      baseState,
      updateSessionTitle({ sessionId: 'sess-title', title: 'New Title' })
    );
    expect(state.sessions[0].title).toBe('New Title');
  });
});

// v1.0.28 bug 026 — 「已归档」bucket 相关 reducer + thunk
describe('sessionSlice — v1.0.28 bug 026 archived bucket', () => {
  function seedSession(id: string, projectId: string | null = null, archived = false): Session {
    return {
      id,
      title: `Session ${id}`,
      agentIds: [],
      messages: [],
      characterId: null,
      avatarType: null,
      avatarModelUrl: null,
      createdAt: '2026-07-19T10:00:00Z',
      updatedAt: '2026-07-19T10:00:00Z',
      projectId,
      archived,
    };
  }

  function seedProject(id: string, status: 'active' | 'archived' = 'active') {
    return {
      id,
      name: id,
      description: '',
      path: `/work/${id}`,
      sourceType: 'local' as const,
      tags: [],
      version: '1.0.0',
      createdAt: '2026-07-19T10:00:00Z',
      updatedAt: '2026-07-19T10:00:00Z',
      pinned: false,
      status,
    };
  }

  function makeStore() {
    return configureStore({
      reducer: { session: sessionSlice.reducer, project: projectReducer },
    });
  }

  function seedSessions(store: ReturnType<typeof makeStore>, sessions: Session[]) {
    store.dispatch({ type: 'session/load/fulfilled', payload: sessions });
  }

  function seedProjects(
    store: ReturnType<typeof makeStore>,
    projects: ReturnType<typeof seedProject>[],
  ) {
    store.dispatch({ type: 'project/setProjects', payload: projects });
  }

  it('setSessionArchived flips the flag and bumps updatedAt', () => {
    const store = makeStore();
    seedSessions(store, [seedSession('a', 'gone')]);
    const before = store.getState().session.sessions[0].updatedAt;

    // 用 setTimeout 1ms 隔开两个时间戳，避免 updatedAt 相同
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        store.dispatch(setSessionArchived({ sessionId: 'a', archived: true }));
        const after = store.getState().session.sessions[0];
        expect(after.archived).toBe(true);
        expect(after.updatedAt >= before).toBe(true);
        resolve();
      }, 5);
    });
  });

  it('archiveSessions batch is idempotent (skip already-archived rows)', () => {
    const store = makeStore();
    seedSessions(store, [
      seedSession('a', null, false),
      seedSession('b', null, true), // already archived
    ]);
    const beforeUpdated = { ...store.getState().session.sessions[1] }.updatedAt;
    store.dispatch(
      archiveSessions({ sessionIds: ['a', 'b'], archived: true }),
    );
    const sessions = store.getState().session.sessions;
    expect(sessions[0].archived).toBe(true);
    // b 已经是 true，archiveSessions 不应该重设（updatedAt 不变）
    expect(sessions[1].archived).toBe(true);
    expect(sessions[1].updatedAt).toBe(beforeUpdated);
  });

  it('archiveOrphanSessions flags sessions whose projectId points to a missing project', async () => {
    const store = makeStore();
    seedProjects(store, [seedProject('alpha')]);
    seedSessions(store, [
      seedSession('live', 'alpha'), // OK
      seedSession('orphan', 'gone'), // project missing
      seedSession('loose', null),    // 无 projectId,不算 orphan
    ]);

    const result = await store.dispatch(archiveOrphanSessions({}));
    const sessions = store.getState().session.sessions;
    expect(result.payload).toEqual({ archived: 1, restored: 0 });
    expect(sessions.find((s) => s.id === 'live')?.archived).toBeFalsy();
    expect(sessions.find((s) => s.id === 'orphan')?.archived).toBe(true);
    expect(sessions.find((s) => s.id === 'loose')?.archived).toBeFalsy();
  });

  it('archiveOrphanSessions also flags sessions whose project was archived (not deleted)', async () => {
    // 用户归档（而不是删除）project 时，session 的 projectId 仍能
    // 查到记录但 project 不再 active —— sidebar 一致性要求这些
    // session 也归入「已归档」bucket。
    const store = makeStore();
    seedProjects(store, [seedProject('alpha', 'archived')]);
    seedSessions(store, [seedSession('s', 'alpha')]);

    await store.dispatch(archiveOrphanSessions({}));
    expect(store.getState().session.sessions[0].archived).toBe(true);
  });

  it('archiveOrphanSessions is idempotent: re-scanning does not churn updatedAt', async () => {
    const store = makeStore();
    seedProjects(store, [seedProject('alpha')]);
    seedSessions(store, [seedSession('orphan', 'gone')]);

    await store.dispatch(archiveOrphanSessions({}));
    const first = store.getState().session.sessions[0].updatedAt;
    await store.dispatch(archiveOrphanSessions({}));
    const second = store.getState().session.sessions[0].updatedAt;
    expect(second).toBe(first); // 跳过已归档的,bumped 没发生
  });

  it('archiveOrphanSessions({ restore: true }) un-archives every archived session', async () => {
    const store = makeStore();
    seedProjects(store, [seedProject('alpha')]);
    seedSessions(store, [
      seedSession('a', 'gone', true),
      seedSession('b', null, true),
    ]);

    const result = await store.dispatch(archiveOrphanSessions({ restore: true }));
    const sessions = store.getState().session.sessions;
    expect(result.payload).toEqual({ archived: 0, restored: 2 });
    expect(sessions.every((s) => !s.archived)).toBe(true);
    // projectId 保留 —— 恢复后再让 selectActiveProjects 走一遍决定去
    // 应用组 / 任务组
    expect(sessions.find((s) => s.id === 'a')?.projectId).toBe('gone');
  });
});

