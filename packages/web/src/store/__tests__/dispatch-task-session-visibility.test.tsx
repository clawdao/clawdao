/**
 * `store/__tests__/dispatch-task-session-visibility.test.tsx`
 *
 * —— v1.0.39 · 真机 2026-12-11 21:13 派工可见性守卫（**行为级**，不是读源码）。
 *
 * ── 用户现场（两张截图 + 批注）──────────────────────────────────────────
 *   ① 老板页右栏「任务」Tab：派工条目在（Codey / Rusty「进行中」）
 *      ⇒ 但点「查看执行 →」**点了没反应**。
 *   ② 员工页（多 Agent 会话）左栏：只有一条前端自建会话
 *      ⇒ **派工任务会话一条都没有**（用户批注「这里显示2个派工任务？但是没有看到任何1条」）。
 *
 * ── 为什么要写这个文件 ─────────────────────────────────────────────────
 *   现有的 fix-53 守卫（`services/session/__tests__/fix53-dispatch-session-project.test.ts`）
 *   全是**读源码**断言（`expect(src).toContain('ensureSessionLoaded')`）
 *   ⇒ 只要函数名还在就恒绿 ⇒ **钉不住任何行为**。
 *   本文件用**真 reducer + 真 thunk + 真 hook** 走一遍真实链路：
 *
 *     派工发生 → `useDispatchFeed` → `ensureSessionLoaded` → `upsertSession`
 *              → `state.session.sessions` ⇒ 员工页侧栏可见
 *
 *   ⇒ 以后谁把这条链路改断（漏 hint / 吞异常 / 不再入库），本文件会红。
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';

/** 派工建出来的**任务级会话** key（fix-53 形态：员工 + 任务 sessionId）。 */
const TASK_KEY = 'clawdao:employee:emp-codey:aa3f701b-c8ab-451b-80a9-3df59ed47793';
const EMP_ID = 'emp-codey';
/** 这次派工归属的应用（后端绑定表里的 projectId / projectPath）。 */
const PROJECT_ID = 'proj-clawdao';
const PROJECT_PATH = '/Users/x/Projects/clawdao';

const mockListSessions = vi.hoisted(() => vi.fn());
const mockGetSessionEntries = vi.hoisted(() => vi.fn());
const mockListActiveDispatches = vi.hoisted(() => vi.fn());
/** `loadSessionProjects` 单独可控 —— G4 要用它制造「入库失败」。 */
const mockLoadSessionProjects = vi.hoisted(() => vi.fn());

vi.mock('../../services/http/gatewayService', () => ({
  listSessions: mockListSessions,
  getSessionEntries: mockGetSessionEntries,
  listActiveDispatches: mockListActiveDispatches,
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
  renameSession: vi.fn(),
}));

vi.mock('../../services/session/sessionProjectStore', () => ({
  loadSessionProjects: mockLoadSessionProjects,
  persistSessionProject: vi.fn(async () => undefined),
}));

import sessionReducer, { ensureSessionLoaded, loadSessions, upsertSession } from '../sessionSlice';
import { dispatchReducer } from '../slices/dispatch.slice';
import projectReducer from '../slices/project.slice';
import { useDispatchFeed } from '../../hooks/useDispatchFeed';

/** 一条「正在跑」的派工快照（sidecar `/api/dispatches/active` 的形状）。 */
function runningDispatch(partial: Record<string, unknown> = {}) {
  return {
    dispatchId: 'd-visibility-1',
    sessionKey: 'clawdao:ceo:ceo-1796993972190-1',
    employeeId: EMP_ID,
    employeeName: 'Codey',
    employeeSessionKey: TASK_KEY,
    projectId: PROJECT_ID,
    projectPath: PROJECT_PATH,
    taskTitle: '扫描项目在 Windows 下的兼容性',
    startedAt: new Date().toISOString(),
    status: 'running',
    ...partial,
  };
}

/** 后端 `/api/sessions` 的一行（任务会话：还没有任何消息，只有首行 user）。 */
function taskSessionRow(partial: Record<string, unknown> = {}) {
  return {
    key: TASK_KEY,
    name: '',
    path: '/tmp/sessions/task.jsonl',
    sessionId: 'aa3f701b-c8ab-451b-80a9-3df59ed47793',
    ownerId: EMP_ID,
    role: 'employee',
    legacyId: 'aa3f701b-c8ab-451b-80a9-3df59ed47793',
    legacyKey: TASK_KEY,
    cwd: PROJECT_PATH,
    created: new Date().toISOString(),
    modified: new Date().toISOString(),
    messageCount: 0,
    firstMessage: '(no messages)',
    active: false,
    projectId: PROJECT_ID,
    projectPath: PROJECT_PATH,
    ...partial,
  };
}

function makeStore() {
  return configureStore({
    reducer: {
      session: sessionReducer,
      dispatch: dispatchReducer,
      // ⚠️ 必须带 `project` slice：会话 → 应用的解析要靠 `knownProjectIds`
      //   （见 `services/session/sessionProjectResolve.ts`）⇒ 少了它，
      //   `projectId` 一律解析成 `null`（真机上是能解析出来的）。
      project: projectReducer,
    },
    preloadedState: {
      project: {
        projects: [
          {
            id: PROJECT_ID,
            name: 'clawdao',
            description: '',
            path: PROJECT_PATH,
            sourceType: 'local' as const,
            tags: [],
            version: '0.0.0',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
            pinned: false,
            status: 'active' as const,
          },
        ],
        activeProjectId: PROJECT_ID,
        loading: false,
        error: null,
      },
    } as never,
    middleware: (getDefault) =>
      getDefault({
        serializableCheck: false,
        immutableCheck: false,
      }),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mockListSessions.mockReset();
  mockGetSessionEntries.mockReset();
  mockListActiveDispatches.mockReset();
  mockLoadSessionProjects.mockReset();
  // 后端能查到这条任务会话（真机 `/api/sessions` 确实返回它）。
  mockListSessions.mockResolvedValue({ sessions: [taskSessionRow()] });
  // 会话刚建、还没跑出消息 ⇒ 正文为空（真机就是这个形状）。
  mockGetSessionEntries.mockResolvedValue({ sessionKey: TASK_KEY, entries: [] });
  // 前端 Store 里的「会话 → 应用路径」映射（正常情况）。
  mockLoadSessionProjects.mockResolvedValue({});
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * 把微任务队列**排干**。
 *
 * ⚠️ 为什么需要：`ensureSessionLoaded` 是一条长 await 链（动态 import ×4 +
 *   hydrate）⇒ 一次 `advanceTimersByTimeAsync(0)` 只能推进**一轮**微任务
 *   ⇒ thunk 的 reject 还没落地 ⇒ `useDispatchFeed` 的重试水位**还没撤销**
 *   ⇒ 下一轮轮询看起来像「没重试」（其实只是还没到）。
 */
async function flushAsync(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

describe('G1 —— 派工的任务会话必须**入库**（员工页侧栏可见的前提）', () => {
  it('G1a ⭐⭐ `ensureSessionLoaded` 把任务会话写进 `state.session.sessions`', async () => {
    const store = makeStore();
    await act(async () => {
      await store.dispatch(
        ensureSessionLoaded({
          sessionKey: TASK_KEY,
          projectId: PROJECT_ID,
          projectPath: PROJECT_PATH,
        }) as never,
      );
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    const row = sessions.find((s) => s.id === TASK_KEY);
    expect(row).toBeTruthy();
    // 归属的应用（侧栏分组用）—— 后端行带 projectId ⇒ 应解析成同一个应用。
    expect(row.projectId).toBe(PROJECT_ID);
    // 员工身份（会话行要显示是谁在跑）。
    expect(row.characterId).toBe(EMP_ID);
  });

  it('G1b ⭐⭐ 派工一开始 ⇒ `useDispatchFeed` 就会把任务会话入库（不用用户点任何东西）', async () => {
    mockListActiveDispatches.mockResolvedValue({ dispatches: [runningDispatch()] });
    const store = makeStore();

    renderHook(() => useDispatchFeed(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <Provider store={store}>{children}</Provider>
      ),
    });

    // 首帧拉一次派工列表 ⇒ 触发任务会话入库。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    expect(
      sessions.find((s) => s.id === TASK_KEY),
      '派工刚开始，员工页的会话列表里就该出现这条任务会话',
    ).toBeTruthy();
  });

  it('G1c ⭐ 入库**失败**时必须留痕并可重试（不许静默吞掉）', async () => {
    // 后端这一行取不到（会话文件还没落盘）⇒ 仍然要建一条**壳**记录。
    mockListSessions.mockResolvedValue({ sessions: [] });
    mockGetSessionEntries.mockRejectedValue(new Error('404 not found'));
    const store = makeStore();

    await act(async () => {
      await store.dispatch(
        ensureSessionLoaded({
          sessionKey: TASK_KEY,
          projectId: PROJECT_ID,
          projectPath: PROJECT_PATH,
        }) as never,
      );
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    expect(sessions.find((s) => s.id === TASK_KEY)).toBeTruthy();
  });
});

describe('G2 —— 点「查看执行 →」必须切到那条任务会话', () => {
  it('G2a ⭐⭐ `switchActiveSession` 后 `activeSessionId` 指向任务会话', async () => {
    const store = makeStore();
    await act(async () => {
      await store.dispatch(
        ensureSessionLoaded({
          sessionKey: TASK_KEY,
          projectId: PROJECT_ID,
          projectPath: PROJECT_PATH,
        }) as never,
      );
    });
    const { switchActiveSession } = await import('../sessionSlice');
    await act(async () => {
      await store.dispatch(switchActiveSession(TASK_KEY) as never);
    });
    expect((store.getState() as any).session.activeSessionId).toBe(TASK_KEY);
  });
});

describe('G3 —— 会话列表必须是「合并」而不是「整体替换」', () => {
  it('G3a ⭐⭐⭐ 后端的任务会话进来 + 前端自建的会话**不被冲掉**', async () => {
    const store = makeStore();
    // 前端自建、还没落盘的会话（真机上用户「新建会话」就是这种）。
    store.dispatch(
      upsertSession({
        id: 'local-uuid-1',
        title: '我自己新建的会话',
        agentIds: [],
        messages: [],
        characterId: null,
        avatarType: null,
        avatarModelUrl: null,
        projectId: null,
        createdAt: '2026-12-11T13:00:00.000Z',
        updatedAt: '2026-12-11T13:00:00.000Z',
      } as never),
    );

    await act(async () => {
      await store.dispatch(loadSessions() as never);
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    // ① 派工的任务会话进来了
    expect(sessions.find((s) => s.id === TASK_KEY), '派工任务会话必须出现在列表里').toBeTruthy();
    // ② 前端自建的会话没被冲掉（整体替换会把它抹掉）
    expect(
      sessions.find((s) => s.id === 'local-uuid-1'),
      '前端自建的会话不能被后端列表整体替换掉',
    ).toBeTruthy();
  });

  it('G3b ⭐⭐ 后端返回**空列表**时，本地会话一个都不能少', async () => {
    // sidecar 不可达 / 列表为空 ⇒ `retryListSessions()` 返回 []。
    mockListSessions.mockResolvedValue({ sessions: [] });
    const store = makeStore();
    store.dispatch(
      upsertSession({
        id: 'local-uuid-2',
        title: '本地会话',
        agentIds: [],
        messages: [],
        characterId: null,
        avatarType: null,
        avatarModelUrl: null,
        projectId: null,
        createdAt: '2026-12-11T13:00:00.000Z',
        updatedAt: '2026-12-11T13:00:00.000Z',
      } as never),
    );

    await act(async () => {
      await store.dispatch(loadSessions() as never);
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    expect(sessions.find((s) => s.id === 'local-uuid-2')).toBeTruthy();
  });
});

describe('G4 —— 入库失败必须**可重试**（不许一次错过就永久错过）', () => {
  it('G4a ⭐⭐⭐ 第一次入库失败 ⇒ 下一轮轮询会**再试一次**', async () => {
    // ⚠️ 必须每次返回**新数组**（真实 sidecar 每次都是新 JSON 对象）
    //   ⇒ 否则 `state.items` 引用不变 ⇒ `useSelector` 不触发重渲染
    //   ⇒ 那个 effect 根本不会重跑（量具会误判成「没重试」）。
    mockListActiveDispatches.mockImplementation(async () => ({
      dispatches: [runningDispatch()],
    }));
    // 让 `ensureSessionLoaded` 抛错（模拟 sidecar/Store 读不到）。
    mockLoadSessionProjects.mockRejectedValue(new Error('tauri store 不可用'));
    const store = makeStore();

    renderHook(() => useDispatchFeed(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <Provider store={store}>{children}</Provider>
      ),
    });

    // 首帧：拉派工列表 ⇒ 第一次入库尝试（失败）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flushAsync();
    const afterFirst = mockListSessions.mock.calls.length;
    expect(afterFirst, '首帧应该尝试过一次入库').toBeGreaterThan(0);

    // 8s 后的第二轮轮询 ⇒ 因为上一次失败，水位已撤销 ⇒ 必须**再试一次**。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    await flushAsync();
    expect(
      mockListSessions.mock.calls.length,
      '入库失败后必须允许重试（旧实现把水位记在尝试之前 ⇒ 永远不再试）',
    ).toBeGreaterThan(afterFirst);
  });

  it('G4b ⭐ 失败之后重试成功 ⇒ 任务会话最终**真的进了列表**', async () => {
    mockListActiveDispatches.mockImplementation(async () => ({
      dispatches: [runningDispatch()],
    }));
    mockLoadSessionProjects.mockRejectedValue(new Error('tauri store 不可用'));
    const store = makeStore();

    renderHook(() => useDispatchFeed(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <Provider store={store}>{children}</Provider>
      ),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flushAsync();
    expect(
      ((store.getState() as any).session.sessions as any[]).find((s) => s.id === TASK_KEY),
    ).toBeFalsy();

    // sidecar 恢复 ⇒ 重试成功。
    mockLoadSessionProjects.mockResolvedValue({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    await flushAsync();

    expect(
      ((store.getState() as any).session.sessions as any[]).find((s) => s.id === TASK_KEY),
      '重试成功后任务会话必须出现在员工页列表里',
    ).toBeTruthy();
  });
});

/**
 * ⭐ v1.0.39 · 真机 2026-12-12 —— 员工页列表**不许**出现 CEO 会话。
 *
 * ── 用户现场（员工页截图 + 批注）──────────────────────────────────────
 *   「置顶会话」第一条是老板页的那个 CEO 对话（标题 `[批注 1] 「我的模型」…`）
 *   ⇒ 用户批注：「这个是 CEO 会话吧，不能显示在『员工』页面里」。
 *
 * ── 根因 ───────────────────────────────────────────────────────────────
 *   `/api/sessions` 自 plan 140 起**也补扫 `sessions/ceo/`**（CEO 会话要被
 *   老板页恢复），返回行里带 `clawdao:ceo:*`；而 `loadSessions` 是员工页
 *   侧栏（`SessionPanel` → `SessionSidebar`）的唯一数据源，却**没有排除**它们。
 *
 *   ⇒ 本守卫：给后端两行（一条 CEO + 一条员工任务会话），跑真实的
 *     `loadSessions`，断言员工行进、CEO 行不进。
 */
describe('G9 员工会话列表排除 CEO 会话（`/api/sessions` 也返回 clawdao:ceo:*）', () => {
  const CEO_KEY = 'clawdao:ceo:ceo-1797084755028-1';

  it('CEO 行被跳过，员工任务会话照常进入列表', async () => {
    const store = makeStore();
    mockLoadSessionProjects.mockResolvedValue({});
    mockListSessions.mockResolvedValue({
      sessions: [
        // CEO 会话（`sessions/ceo/` 补扫出来的行）
        taskSessionRow({
          key: CEO_KEY,
          role: 'ceo',
          ownerId: 'ceo',
          name: '[批注 1] 「我的模型」…',
          path: '/tmp/sessions/ceo/ceo-1797084755028-1.jsonl',
        }),
        // 员工侧真实的任务会话
        taskSessionRow(),
      ],
    });

    await act(async () => {
      await store.dispatch(loadSessions() as never);
    });

    const sessions = (store.getState() as any).session.sessions as any[];
    expect(sessions.find((s) => s.id === TASK_KEY), '员工任务会话必须进列表').toBeTruthy();
    expect(
      sessions.find((s) => s.id === CEO_KEY),
      'CEO 会话属于老板页（ceoChat 切片）⇒ 不能出现在员工页侧栏',
    ).toBeFalsy();
  });
});
