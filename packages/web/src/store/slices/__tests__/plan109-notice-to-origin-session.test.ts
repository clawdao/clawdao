/**
 * ⭐⭐ v1.0.34 / plan 109 —— 「员工回报回到派工的那次会话」的守卫。
 *
 * ## 用户诉求（2026-11-11 截图）
 *
 * > 「CEO派工之后，员工回复应该在派工的会话里回复，但是现在来看是在当前的会话回复的，
 * > 这会给用户代理困扰」
 *
 * ## 根因
 *
 * 任务队列的三条通知（「⏳ 任务执行中」/「✅ 任务完成」/「❌ 任务失败」）过去用
 * `addCeoMessage(...)` 投递 —— **那个 action 没有会话参数** ⇒ 永远落进
 * 「此刻用户正在看的会话」⇒ 任务开始与结束之间用户切了会话，结果就落到另一个会话。
 *
 * ## 守卫清单
 *
 * - G1 `addCeoMessageToSession` 写**指定**会话；目标不存在 ⇒ **不**写进 active。
 * - G2 落点判据：任务自带的 `originSessionId` 优先，其次 active，都没有 ⇒ 不写。
 * - G3 ⭐ **行为级**：任务开始与结束之间用户切了会话 ⇒ 两条通知仍在**同一个**会话。
 * - G4 派工回报写回**它自己的**会话（当前会话不匹配也照写）。
 * - G5 重载（hydration）能读回 `custom_message`（派工回报 / 任务通知）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore, createSlice } from '@reduxjs/toolkit';

// ── 台架：照抄 taskQueue.slice.test.ts 的 mock 组合 ────────────────────────
// （taskQueue.slice 走 employeeAdapter / skillRegistry ⇒ 会拖进 agentRouter → store）
vi.mock('../../../services/piRuntimeManager', () => ({
  agentRuntime: {
    getAdapter: vi.fn().mockReturnValue({ execute: vi.fn() }),
    subscribe: vi.fn().mockReturnValue(() => {}),
    execute: vi.fn().mockResolvedValue({
      taskId: 'test',
      success: true,
      data: { message: 'Mocked adapter result' },
    }),
  },
}));

vi.mock('../../../services/adapters/employeeAdapter', () => ({
  buildEmployeeSystemPrompt: vi.fn().mockReturnValue('mock-system-prompt'),
  employeeAdapter: { execute: vi.fn() },
}));

vi.mock('../../../services/skillRegistry', () => ({
  getAllSkillToolDefinitions: vi.fn().mockReturnValue([]),
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-fs')>()),
  readTextFile: vi.fn().mockRejectedValue(new Error('no fs in test')),
}));

vi.mock('../../../store/sessionSlice', () => ({
  default: (state = {}) => state,
  createSession: vi.fn(() => ({
    type: 'session/create/fulfilled',
    payload: { id: 'mock-session-id' },
  })),
  addMessage: vi.fn(() => ({ type: 'session/addMessage', payload: undefined })),
  persistMessage: vi.fn(() => ({ type: 'session/persistMessage', payload: undefined })),
}));

// 落盘通道：测试里不碰真 sidecar。
vi.mock('../../../services/http/gatewayService', () => ({
  appendSessionCustomMessage: vi.fn().mockResolvedValue({ success: true }),
  getSessionEntries: vi.fn().mockResolvedValue({ entries: [] }),
}));

// bus 桥用的是**全局** store ⇒ 这里换成一个能记录 action 的假 store。
const { globalDispatched } = vi.hoisted(() => ({ globalDispatched: [] as any[] }));
vi.mock('../../../store', () => ({
  store: {
    dispatch: (action: any) => {
      globalDispatched.push(action);
      return action;
    },
    getState: () => ({
      // ⭐ 用户此刻正在看的是**另一个**会话（B）⇒ 回报仍必须回 A。
      ceoChat: { activeSessionId: 'session-B' },
      dispatch: {
        dispatchCompleted: (payload: any) => ({ type: 'dispatch/completed', payload }),
      },
    }),
  },
}));

import taskQueueReducer, {
  processNextTask,
  type TaskItem,
} from '../taskQueue.slice';
import ceoChatReducer, {
  addCeoMessageToSession,
  setActiveSession,
  type CeoChatSession,
} from '../ceoChat.slice';
import { resolveNoticeSessionId } from '../../../services/chat/taskNoticeTarget';
import { bucketEntries } from '../../../services/chat/hydrateFromSidecar';
import { sessionIdFromTopic } from '../../../services/session/sessionIdentity';
import { handleDispatchCompletedEvent } from '../../../services/bus/dispatchReportBridge';


// ── 假员工 / 设置（与既有测试同形）────────────────────────────────────────
function employeeReducer(state = { items: [] as any[] }) {
  return state;
}

function createSettingsReducerStub() {
  const slice = createSlice({
    name: 'settings',
    initialState: {
      settings: {
        schemaVersion: 1,
        language: 'zh-CN',
        theme: 'system',
        accentColor: '#636f1f',
        shortcuts: { voiceInput: '', screenshot: '', toggleOverlay: '', quickChat: '' },
        memory: { shortTermEnabled: true, shortTermThreshold: 20, longTermEnabled: false },
        audio: { inputDevice: 'default', outputDevice: 'default' },
        serverRuntime: {
          port: 18790,
          hostname: '127.0.0.1',
          heartbeatIntervalMs: 3000,
          reconnectMaxDelayMs: 30000,
        },
        agents: {},
        pipelines: [],
        permissions: { allowPlugins: [], denyPlugins: [] },
        taskExecution: { maxParallel: 3, timeoutSecs: 600 },
        autoEvolve: false,
        learningMode: 'disabled',
      },
    },
    reducers: {},
  });
  return slice.reducer;
}

function makeSession(id: string): CeoChatSession {
  const now = new Date().toISOString();
  return {
    id,
    title: `会话 ${id}`,
    createdAt: now,
    updatedAt: now,
    messages: [],
  } as unknown as CeoChatSession;
}

/** 两个会话：A（派工发起侧）、B（用户后来切过去的那个）。 */
function createStoreWithTwoSessions(task: TaskItem, activeSessionId = 'session-A') {
  const settings = createSettingsReducerStub();
  return configureStore({
    reducer: {
      taskQueue: taskQueueReducer,
      employee: employeeReducer,
      settings,
      ceoChat: ceoChatReducer,
    },
    preloadedState: {
      taskQueue: { items: [task], isProcessing: false } as any,
      employee: {
        items: [{ id: 'agent-1', name: 'Mock Agent', agentId: 'agent-1' }],
      },
      settings: undefined as any,
      ceoChat: {
        sessions: [makeSession('session-A'), makeSession('session-B')],
        activeSessionId,
        messages: [],
        pinnedIds: [],
        meta: {
          compactions: [],
          labels: [],
          branchSummaries: [],
          modelChanges: [],
          thinkingLevelChanges: [],
          execSteps: [],
          legacyExecSteps: [],
        },
      } as any,
    },
  });
}

function baseTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 't-1',
    content: '收集 AI 领域最近的最新资讯',
    displayContent: '收集 AI 领域最近的最新资讯',
    assignerId: 'ceo',
    assigneeId: 'agent-1',
    priority: 'normal',
    status: 'pending',
    dependsOn: [],
    executionLogs: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function textsOf(store: ReturnType<typeof createStoreWithTwoSessions>, sessionId: string): string[] {
  const session = store.getState().ceoChat.sessions.find((s) => s.id === sessionId);
  return (session?.messages ?? []).map((m) => m.content);
}

describe('① G1 —— addCeoMessageToSession：写指定会话，不碰 active', () => {
  it('写进指定会话；目标不是 active 时 active 的消息数组原样不动', () => {
    const store = configureStore({
      reducer: { ceoChat: ceoChatReducer },
      preloadedState: {
        ceoChat: {
          sessions: [makeSession('session-A'), makeSession('session-B')],
          activeSessionId: 'session-A',
          messages: [],
          pinnedIds: [],
          meta: {},
        } as any,
      },
    });

    store.dispatch(addCeoMessageToSession('session-B', '派工回报正文'));

    expect(textsOf(store as any, 'session-B')).toEqual(['派工回报正文']);
    expect(textsOf(store as any, 'session-A')).toEqual([]);
  });

  it('目标会话不存在 ⇒ **不**回落到 active 会话（这正是用户遇到的病）', () => {
    const store = configureStore({
      reducer: { ceoChat: ceoChatReducer },
      preloadedState: {
        ceoChat: {
          sessions: [makeSession('session-A')],
          activeSessionId: 'session-A',
          messages: [],
          pinnedIds: [],
          meta: {},
        } as any,
      },
    });

    store.dispatch(addCeoMessageToSession('session-ZZZ', '不该出现在任何会话里'));

    expect(textsOf(store as any, 'session-A')).toEqual([]);
  });
});

describe('② G2 —— 落点判据（originSessionId 优先，其次 active，都没有就不写）', () => {
  it('origin 优先', () => {
    expect(
      resolveNoticeSessionId({ originSessionId: 'A', activeSessionId: 'B' }),
    ).toBe('A');
  });

  it('没有 origin ⇒ 用 active', () => {
    expect(resolveNoticeSessionId({ activeSessionId: 'B' })).toBe('B');
  });

  it('两者都没有 ⇒ null（不污染任何会话）', () => {
    expect(resolveNoticeSessionId({})).toBeNull();
    expect(resolveNoticeSessionId({ originSessionId: '  ', activeSessionId: '' })).toBeNull();
  });
});

describe('③ G3 —— ⭐ 行为级：任务执行期间用户切了会话，两条通知仍在同一个会话', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('「任务执行中」与「任务完成」都落在**发起会话**，不落进用户后来切过去的会话', async () => {
    // ⭐ 台架关键：员工执行到一半时，用户切到了 session-B
    //   （这正是用户截图里发生的事：06:13 开始 / 06:17 结束，中间隔了一次切会话）。
    const { employeeAdapter } = await import('../../../services/adapters/employeeAdapter');
    const adapterMock = vi.mocked(employeeAdapter.execute);

    const store = createStoreWithTwoSessions(
      baseTask({ originSessionId: 'session-A' }),
    );

    adapterMock.mockImplementation(async () => {
      // 模拟「用户中途切了会话」——发生在「任务执行中」之后、「任务完成」之前。
      store.dispatch(setActiveSession('session-B'));
      return { success: true, data: { text: '员工回话正文' } } as any;
    });

    await store.dispatch(processNextTask() as any);

    // 等后台回合结算（processNextTask 是 fire-and-forget 的 drain loop）。
    const start = Date.now();
    while (Date.now() - start < 2000) {
      await new Promise((r) => setTimeout(r, 10));
      if (store.getState().taskQueue.items[0]?.status === 'done') break;
    }

    const a = textsOf(store, 'session-A');
    const b = textsOf(store, 'session-B');

    // ① 开始通知与完成通知都在 A
    expect(a.some((t) => t.includes('任务执行中'))).toBe(true);
    expect(a.some((t) => t.includes('任务完成'))).toBe(true);
    // ② B 一条都没有（用户切过去的那个会话**不该**收到）
    expect(b).toEqual([]);
  });

  it('⭐ 派工会话 ≠ 任务开始时所在会话 ⇒ 通知仍回**派工会话**', async () => {
    // ⭐ 这是「结果回到派工的那次会话」的**硬判据**：
    //   派工在 A 发起 ⇒ 用户已经切到 B ⇒ 任务随后才跑完
    //   ⇒ 结果必须回 **A**，而不是 B（用户此刻正在看的那个）。
    const { employeeAdapter } = await import('../../../services/adapters/employeeAdapter');
    const adapterMock = vi.mocked(employeeAdapter.execute);
    adapterMock.mockResolvedValue({
      success: true,
      data: { text: '员工回话正文' },
    } as any);

    // 任务自带归属会话 A；**当前**活跃会话是 B。
    const store = createStoreWithTwoSessions(
      baseTask({ originSessionId: 'session-A' }),
      'session-B',
    );

    await store.dispatch(processNextTask() as any);
    const start = Date.now();
    while (Date.now() - start < 2000) {
      await new Promise((r) => setTimeout(r, 10));
      if (store.getState().taskQueue.items[0]?.status === 'done') break;
    }

    const a = textsOf(store, 'session-A');
    const b = textsOf(store, 'session-B');

    expect(a.some((t) => t.includes('任务执行中'))).toBe(true);
    expect(a.some((t) => t.includes('任务完成'))).toBe(true);
    // ⭐ 关键断言：当前正在看的 B **一条都不该有**。
    expect(b).toEqual([]);
  });
});

describe('④ G4 —— 派工回报写回**它自己的**会话', () => {
  it('当前会话不是派工会话 ⇒ 回报仍然写进派工会话', () => {
    // 落点解析（bus topic → 前端会话 id）
    expect(sessionIdFromTopic('clawdao:ceo:ceo-1794324305235-1')).toBe(
      'ceo-1794324305235-1',
    );
    expect(sessionIdFromTopic('clawdao:session:abc-123')).toBe('abc-123');
    expect(sessionIdFromTopic(null)).toBeNull();
    expect(sessionIdFromTopic('')).toBeNull();
  });

  it('回报事件落在**派工会话**，而不是用户当前正在看的会话', () => {
    globalDispatched.length = 0;

    const handled = handleDispatchCompletedEvent({
      type: 'dispatch.completed',
      sessionKey: 'clawdao:ceo:ceo-1794324305235-1',
      employeeId: 'emp-1',
      employeeName: 'Alex',
      ok: true,
      reply: '干完了',
      text: '【员工回报 · Alex】干完了',
      at: new Date().toISOString(),
      dispatchId: 'd-1',
    });

    // ① 事件形状合法 ⇒ 桥**必须**处理它（不再被「当前会话 != 派工会话」挡掉）。
    expect(handled).toBe(true);

    // ② 投递动作的目标会话 = **派工会话**（= 事件里的 sessionKey 解析出来的那个），
    //    **不是** 用户当前正在看的 session-B。
    const notice = globalDispatched.find(
      (a) => a?.type === 'ceoChat/addCeoMessageToSession',
    );
    expect(notice).toBeDefined();
    expect(notice.payload.sessionId).toBe('ceo-1794324305235-1');
    expect(notice.payload.message.content).toBe('【员工回报 · Alex】干完了');
  });
});

describe('⑤ G5 —— 重载后仍看得见（custom_message 被渲染）', () => {
  it('dispatch-report / task-report 被渲染成对话正文', () => {
    const result = bucketEntries([
      { type: 'custom_message', id: 'c1', customType: 'dispatch-report', display: '【员工回报 · Alex】干完了', timestamp: '2026-11-11T00:00:00.000Z' } as any,
      { type: 'custom_message', id: 'c2', customType: 'task-report', display: '✅ 任务完成：xxx', timestamp: '2026-11-11T00:00:01.000Z' } as any,
    ]);
    expect(result.messages.map((m) => m.text)).toEqual([
      '【员工回报 · Alex】干完了',
      '✅ 任务完成：xxx',
    ]);
  });

  it('其它 custom 类型仍然跳过（不能把扩展条目变成对话气泡）', () => {
    const result = bucketEntries([
      { type: 'custom_message', id: 'c1', customType: 'session_project', display: 'x' } as any,
      { type: 'custom', id: 'c2', customType: 'whatever', data: {} } as any,
    ]);
    expect(result.messages).toHaveLength(0);
  });
});
