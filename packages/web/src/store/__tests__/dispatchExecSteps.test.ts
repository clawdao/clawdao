/**
 * store/__tests__/dispatchExecSteps.test.ts — v1.0.34 / plan 089
 *
 * 守卫「被派工的会话**能拿到**执行步骤」这条数据链。
 *
 * ── 用户原话（2026-11-04 截图批注）───────────────────────────────
 *   「被派工的会话，没有图2那样的执行步骤，期望加上」
 *
 * ── 取证结论（plan 089 §0.2）──────────────────────────────────────
 *   断点 A：`ensureSessionLoaded` 只写 `sessionSlice` ⇒ 被派工的任务会话在
 *          **`chatSession`** 里没有条目 ⇒ `useSessionMetaForBubble` 返回 null
 *          ⇒ 气泡永远不渲染 `<ExecSummary>`。
 *   断点 B：fix-53 的 `attempted` 水位让任务会话**只 hydrate 一次**
 *          （派工刚起时文件还是空的）⇒ 步骤永远是空的。
 *
 * ── 这几条守卫分别钉住 ─────────────────────────────────────────────
 *   G1 `setSessionExecSteps`：写入 / **空数组不写** / 未知 key 不写
 *   G2 `refreshSessionExecSteps`：hydrate 出的步骤 ⇒ 落进
 *      `chatSession.sessions[key].meta.execSteps`（唯一落点）
 *   G3 `selectDispatchExecSteps`：卡片与气泡读**同一份**（任务会话 key 的那一份）
 *
 * ⭐ 这些守卫是**量具**：修复前 `setSessionExecSteps` 根本不存在 ⇒ 编译不过；
 *   断点 A 修复前 ⇒ G2/G3 拿不到步骤 ⇒ 红。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

const mockHydrate = vi.hoisted(() => vi.fn(async () => null as any));

vi.mock('../../services/http/gatewayService', () => ({
  listSessions: vi.fn(),
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
}));

vi.mock('../../services/chat/hydrateFromSidecar', () => ({
  hydrateSession: mockHydrate,
}));

vi.mock('../../services/session/sessionProjectStore', () => ({
  loadSessionProjects: vi.fn(async () => ({})),
  persistSessionProject: vi.fn(async () => undefined),
}));

vi.mock('../../services/http/gatewayService', () => ({
  listSessions: vi.fn(async () => ({ sessions: [] })),
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
}));

import sessionReducer, { refreshSessionExecSteps, ensureSessionLoaded } from '../sessionSlice';
import chatSessionReducer, {
  addSession,
  setSessionExecSteps,
  pushExecStep,
} from '../slices/chatSession.slice';
import { selectDispatchExecSteps } from '../slices/dispatch.slice';
import type { ExecStep } from '../../services/chat/types';

const TASK_KEY = 'clawdao:employee:20d4bf00-…:36c6a1d1-…';

function makeStep(patch: Partial<ExecStep> = {}): ExecStep {
  return {
    id: 'call-1',
    callId: 'call-1',
    kind: 'bash',
    command: 'bash',
    messageId: 'a1',
    status: 'completed',
    startedAt: '2026-11-04T03:45:00.000Z',
    ...patch,
  };
}

function makeStore() {
  return configureStore({
    reducer: {
      session: sessionReducer,
      chatSession: chatSessionReducer,
    },
  });
}

beforeEach(() => {
  mockHydrate.mockReset();
  mockHydrate.mockResolvedValue(null);
});

// ── G1 ────────────────────────────────────────────────────────────────

describe('G1 setSessionExecSteps（只写步骤的窄口）', () => {
  it('G1a 写入执行步骤', () => {
    const store = makeStore();
    store.dispatch(addSession({ sessionKey: TASK_KEY, role: 'employee' }));
    store.dispatch(setSessionExecSteps({ sessionKey: TASK_KEY, steps: [makeStep()] }));
    const steps = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0].callId).toBe('call-1');
  });

  it('G1b ⭐ 空数组 ⇒ **不写**（不许把实时路径推进来的步骤抹掉）', () => {
    const store = makeStore();
    store.dispatch(addSession({ sessionKey: TASK_KEY, role: 'employee' }));
    store.dispatch(
      pushExecStep({
        sessionKey: TASK_KEY,
        step: makeStep({ id: 'live-1', callId: 'live-1' }),
      }),
    );
    store.dispatch(setSessionExecSteps({ sessionKey: TASK_KEY, steps: [] }));
    const steps = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0].callId).toBe('live-1');
  });

  it('G1c 未知 session key ⇒ 不炸、不写', () => {
    const store = makeStore();
    expect(() =>
      store.dispatch(setSessionExecSteps({ sessionKey: 'no-such-session', steps: [makeStep()] })),
    ).not.toThrow();
    expect(store.getState().chatSession.sessions['no-such-session']).toBeUndefined();
  });
});

// ── G2 ────────────────────────────────────────────────────────────────

describe('G2 refreshSessionExecSteps（派工运行中周期刷新）', () => {
  it('G2a hydrate 出的步骤 ⇒ 落进 chatSession 的任务会话 meta', async () => {
    mockHydrate.mockResolvedValue({
      messages: [],
      meta: { compactions: [], labels: [], branchSummaries: [], modelChanges: [], thinkingLevelChanges: [], execSteps: [makeStep()] },
      byId: new Map(),
    });
    const store = makeStore();
    const count = await (store.dispatch(refreshSessionExecSteps(TASK_KEY)) as any).unwrap();
    expect(count).toBe(1);
    const steps = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0].command).toBe('bash');
    // hydrate 的入参就是**任务会话 key**（不是发起方会话 key）
    expect(mockHydrate).toHaveBeenCalledWith(TASK_KEY);
  });

  it('G2b hydrate 不到步骤 ⇒ **不写**（不覆盖已有步骤）', async () => {
    mockHydrate.mockResolvedValue({
      messages: [],
      meta: { compactions: [], labels: [], branchSummaries: [], modelChanges: [], thinkingLevelChanges: [], execSteps: [] },
      byId: new Map(),
    });
    const store = makeStore();
    store.dispatch(addSession({ sessionKey: TASK_KEY, role: 'employee' }));
    store.dispatch(pushExecStep({ sessionKey: TASK_KEY, step: makeStep({ id: 'live-1', callId: 'live-1' }) }));
    const count = await (store.dispatch(refreshSessionExecSteps(TASK_KEY)) as any).unwrap();
    expect(count).toBe(0);
    const steps = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps ?? [];
    expect(steps.map((s) => s.callId)).toEqual(['live-1']);
  });

  it('G2c hydrate 抛错 ⇒ thunk 不炸（派工卡片不能因为一次读失败而白屏）', async () => {
    mockHydrate.mockRejectedValue(new Error('sidecar unreachable'));
    const store = makeStore();
    await expect((store.dispatch(refreshSessionExecSteps(TASK_KEY)) as any).unwrap()).resolves.toBe(0);
  });

  it('G2d ⭐ 内容**没变** ⇒ 不 dispatch（不触发 localStorage 写盘）', async () => {
    const hydrated = {
      messages: [],
      meta: {
        compactions: [], labels: [], branchSummaries: [], modelChanges: [],
        thinkingLevelChanges: [], execSteps: [makeStep()],
      },
      byId: new Map(),
    };
    mockHydrate.mockResolvedValue(hydrated);
    const store = makeStore();
    await (store.dispatch(refreshSessionExecSteps(TASK_KEY)) as any).unwrap();

    // 第二次：磁盘内容一模一样 ⇒ 不该再写一次（写盘是持久化切片的副作用）
    const before = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps;
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    mockHydrate.mockResolvedValue({
      ...hydrated,
      meta: { ...hydrated.meta, execSteps: [makeStep()] },
    });
    await (store.dispatch(refreshSessionExecSteps(TASK_KEY)) as any).unwrap();
    const after = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps;
    expect(after).toBe(before);
    const wrote = dispatchSpy.mock.calls.filter((c) => {
      const a = c[0] as any;
      return a?.type === 'chatSession/setSessionExecSteps';
    });
    expect(wrote).toHaveLength(0);
  });
});

// ── G5（断点 A）────────────────────────────────────────────────────────

describe('G5 ensureSessionLoaded ⇒ 被派工会话进 chatSession（断点 A）', () => {
  it('G5a 任务会话被载入 ⇒ chatSession 里有它的执行步骤（气泡才可能渲染出来）', async () => {
    mockHydrate.mockResolvedValue({
      messages: [],
      meta: {
        compactions: [], labels: [], branchSummaries: [], modelChanges: [],
        thinkingLevelChanges: [], execSteps: [makeStep()],
      },
      byId: new Map(),
    });
    const store = makeStore();
    await (store.dispatch(ensureSessionLoaded({ sessionKey: TASK_KEY })) as any).unwrap();
    const steps = store.getState().chatSession.sessions[TASK_KEY]?.meta.execSteps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0].callId).toBe('call-1');
  });

  it('G5b hydrate 不到 ⇒ 不建条目（不凭空造一个空会话）', async () => {
    mockHydrate.mockResolvedValue(null);
    const store = makeStore();
    await (store.dispatch(ensureSessionLoaded({ sessionKey: TASK_KEY })) as any).unwrap();
    expect(store.getState().chatSession.sessions[TASK_KEY]).toBeUndefined();
  });
});

// ── G3 ────────────────────────────────────────────────────────────────

describe('G3 selectDispatchExecSteps（卡片与气泡读同一份）', () => {
  const dispatchItem = {
    dispatchId: 'd-1',
    sessionKey: 'clawdao:ceo:ceo-1',
    employeeId: '20d4bf00',
    employeeName: 'Jason',
    employeeSessionKey: TASK_KEY,
    taskTitle: '任务',
    startedAt: '2026-11-04T03:42:45.158Z',
    status: 'running' as const,
  };

  it('G3a 读的是**任务会话**那一份（不是发起方会话）', () => {
    const store = makeStore();
    store.dispatch(addSession({ sessionKey: TASK_KEY, role: 'employee' }));
    store.dispatch(setSessionExecSteps({ sessionKey: TASK_KEY, steps: [makeStep()] }));
    const steps = selectDispatchExecSteps(store.getState() as any, dispatchItem);
    expect(steps).toHaveLength(1);
    expect(steps[0].callId).toBe('call-1');
  });

  it('G3b 没有任务会话 ⇒ 稳定空数组（引用稳定 ⇒ 不会每次渲染都判定为「变了」）', () => {
    const store = makeStore();
    const a = selectDispatchExecSteps(store.getState() as any, dispatchItem);
    const b = selectDispatchExecSteps(store.getState() as any, dispatchItem);
    expect(a).toHaveLength(0);
    expect(a).toBe(b);
  });

  it('G3c 没有派工 ⇒ 稳定空数组', () => {
    const store = makeStore();
    expect(selectDispatchExecSteps(store.getState() as any, undefined)).toHaveLength(0);
  });
});
