/**
 * sessionSlice.projectPersist.test.ts — v1.0.29-pi plan 23 stage 0
 *
 * Verifies the `updateSessionProjectId` thunk persists the binding to
 * the helper module (Tauri Store wrapper) and dispatches the redux
 * reducer. Best-effort failure mode is also covered so the UI does
 * not block on a slow disk.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

const mockPersist = vi.hoisted(() => vi.fn());
const mockLoad = vi.hoisted(() => vi.fn(async () => ({}) as Record<string, string>));

vi.mock('../../services/session/sessionProjectStore', () => ({
  persistSessionProject: mockPersist,
  loadSessionProjects: mockLoad,
}));

// Mock gatewayService / hydrateFromSidecar modules imported by loadSessions
vi.mock('../../services/http/gatewayService', () => ({
  listSessions: vi.fn(),
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
}));

vi.mock('../../services/chat/hydrateFromSidecar', () => ({
  hydrateSession: vi.fn(async () => null),
}));

import sessionReducer, {
  updateSessionProjectId,
  createSession,
  type SessionState,
} from '../sessionSlice';

function makeStore(projects: Array<{ id: string; path: string }> = []) {
  const projectReducer = (
    state: { projects: typeof projects; activeProjectId: string | null } = {
      projects,
      activeProjectId: null,
    }
  ) => state;

  return configureStore({
    reducer: {
      session: sessionReducer,
      project: projectReducer,
    },
  });
}

beforeEach(() => {
  mockPersist.mockReset();
  mockLoad.mockReset();
  mockPersist.mockResolvedValue(undefined);
  mockLoad.mockResolvedValue({});
});

describe('updateSessionProjectId thunk (plan 23 stage 0)', () => {
  it('persists the project binding to Tauri Store and dispatches setSessionProjectId', async () => {
    const store = makeStore([{ id: 'p-1', path: '/work/clawdao' }]);

    // Seed: run the actual creator thunk so the session is in the slice.
    const action = await store.dispatch(
      createSession({
        title: 's-1',
        agentIds: [],
        characterId: null,
        avatarType: null,
        avatarModelUrl: null,
      })
    );
    const realId = (action.payload as { id: string }).id;

    await store.dispatch(updateSessionProjectId({ sessionId: realId, projectId: 'p-1' }));

    // 1) Persist helper called with project path
    expect(mockPersist).toHaveBeenCalledTimes(1);
    expect(mockPersist).toHaveBeenCalledWith(realId, '/work/clawdao');

    // 2) Redux reflects the new binding
    const state = store.getState() as { session: SessionState };
    expect(state.session.sessions.find((s) => s.id === realId)?.projectId).toBe('p-1');
  });

  it('passes null when project is unbound (e.g. project deleted)', async () => {
    const store = makeStore([]);
    const action = await store.dispatch(
      createSession({
        title: 's-2',
        agentIds: [],
        characterId: null,
        avatarType: null,
        avatarModelUrl: null,
      })
    );
    const realId = (action.payload as { id: string }).id;

    await store.dispatch(updateSessionProjectId({ sessionId: realId, projectId: null }));

    expect(mockPersist).toHaveBeenCalledWith(realId, null);
    const state = store.getState() as { session: SessionState };
    expect(state.session.sessions.find((s) => s.id === realId)?.projectId).toBeNull();
  });

  it('tolerates persistence failure (best-effort) and still updates Redux', async () => {
    mockPersist.mockRejectedValueOnce(new Error('disk full'));
    const store = makeStore([{ id: 'p-1', path: '/work/x' }]);
    const action = await store.dispatch(
      createSession({
        title: 's-3',
        agentIds: [],
        characterId: null,
        avatarType: null,
        avatarModelUrl: null,
      })
    );
    const realId = (action.payload as { id: string }).id;

    await store.dispatch(updateSessionProjectId({ sessionId: realId, projectId: 'p-1' }));

    const state = store.getState() as { session: SessionState };
    expect(state.session.sessions.find((s) => s.id === realId)?.projectId).toBe('p-1');
  });
});
