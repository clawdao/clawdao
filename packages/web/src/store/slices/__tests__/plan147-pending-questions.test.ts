/**
 * store/slices/__tests__/plan147-pending-questions.test.ts
 * —— v1.0.37 / plan 147：待答问题清单（sidecar `GET /api/ask-user-question/pending`）
 *    并进弹窗队列的**行为级**守卫。
 *
 * ## 病根（真机 2026-11-24）
 *
 * `ask_user_question` 的弹窗事件只发到**提问所在会话**的 topic，
 * 而桌面端只为**当前打开的会话**持有 SSE ⇒ 用户不在那个员工任务会话时
 * **收不到事件** ⇒ 弹窗不出现（员工明说「弹窗没送到你那边」）。
 *
 * ⇒ sidecar 额外投一份给发起派工的 CEO 会话（快路径），
 *   前端再拉「全局待答清单」兜底（慢路径）⇒ 把问题补回**已有的**弹窗队列。
 *
 * ## 这些用例钉住的语义
 *
 * · 清单里的问题**复用** `pushQuestion` 的同款形状与去重规则；
 * · **已回答 / 已处理的 callId 不重复入队**；
 * · 清单多于队列上限（3）时**不挤掉用户正在答的那条**；
 * · 到期的条目不入队（提交必然 404）；
 * · 徽标索引认的是**会话自己的 key**（任务会话 `clawdao:employee:<emp>:<sid>`），
 *   **不是**员工级 topic（`clawdao:employee:<emp>`）—— 后者认不出是哪一单。
 */
import { describe, it, expect } from 'vitest';
import { sessionKeyEquals } from '../../../services/session/sessionIdentity';
import reducer, {
  indexPendingQuestions,
  popQuestion,
  pushQuestion,
  syncPendingQuestions,
  type AskUserQuestion,
  type PendingQuestion,
} from '../askQuestion.slice';

const EMP = 'emp-1';
const TASK_KEY = `clawdao:employee:${EMP}:task-9`;
const OTHER_TASK_KEY = `clawdao:employee:${EMP}:task-10`;

function makePending(over: Partial<PendingQuestion> = {}): PendingQuestion {
  return {
    callId: 'call-1',
    sessionKey: TASK_KEY,
    employeeId: EMP,
    projectId: 'proj-1',
    projectPath: '/work/alpha',
    question: '要按 A 还是 B？',
    header: '发布',
    options: [
      { label: 'A', description: '照现状' },
      { label: 'B', description: '改一版', recommended: true },
    ],
    multiSelect: false,
    timeoutMs: 60_000,
    createdAt: Date.now(),
    expiresAt: null,
    ...over,
  };
}

const initial = () => reducer(undefined, { type: '@@init' });

describe('plan 147 —— 待答清单并进弹窗队列', () => {
  it('清单里的问题进队列，形状与 pushQuestion 一致（弹窗 UI 零新增）', () => {
    const q = makePending();
    const state = reducer(initial(), syncPendingQuestions({ questions: [q] }));

    expect(state.queue).toHaveLength(1);
    const queued = state.queue[0] as AskUserQuestion;
    expect(queued.callId).toBe(q.callId);
    expect(queued.sessionKey).toBe(q.sessionKey);
    expect(queued.question).toBe(q.question);
    expect(queued.header).toBe(q.header);
    expect(queued.options).toEqual(q.options);
    expect(queued.multiSelect).toBe(false);
    expect(queued.timeoutMs).toBe(60_000);
    // receivedAt 用 sidecar 的 createdAt（不是「现在」）⇒ 两条来源的时间戳一致
    expect(queued.receivedAt).toBe(new Date(q.createdAt).toISOString());
  });

  it('同一条问题重复同步 ⇒ 队列里只有一条（按 callId 去重）', () => {
    const q = makePending();
    let state = reducer(initial(), syncPendingQuestions({ questions: [q] }));
    state = reducer(state, syncPendingQuestions({ questions: [q] }));
    state = reducer(state, syncPendingQuestions({ questions: [q] }));

    expect(state.queue).toHaveLength(1);
    expect(state.pending).toHaveLength(1);
  });

  it('已处理的 callId 不再入队（回答过的不再冒出来）', () => {
    const q = makePending();
    let state = reducer(initial(), syncPendingQuestions({ questions: [q] }));
    // 用户回答 ⇒ popQuestion 把 callId 记进 handledCallIds
    state = reducer(state, popQuestion({ callId: q.callId }));
    expect(state.queue).toHaveLength(0);

    // 下一次轮询里 sidecar 若还短暂地报着它 ⇒ 也不许再入队
    state = reducer(state, syncPendingQuestions({ questions: [q] }));
    expect(state.queue).toHaveLength(0);
    expect(state.pending).toHaveLength(0);
  });

  it('清单多于队列上限 ⇒ 不挤掉用户正在答的那一条', () => {
    const questions = [1, 2, 3, 4, 5].map((n) =>
      makePending({ callId: `call-${n}`, question: `问题 ${n}` }),
    );
    const state = reducer(initial(), syncPendingQuestions({ questions }));

    // 队列封顶 3
    expect(state.queue).toHaveLength(3);
    // ⭐ 队首（用户正在答的那条）**没有被挤掉**
    expect(state.queue[0].callId).toBe('call-1');
    // ⭐ 徽标仍能看到全部 5 条（清单是另一份真值）
    expect(state.pending).toHaveLength(5);
  });

  it('到期的条目既不入队、也不进清单（提交必然 404）', () => {
    const expired = makePending({
      callId: 'call-expired',
      expiresAt: Date.now() - 1_000,
      timeoutMs: 60_000,
    });
    const alive = makePending({ callId: 'call-alive' });
    const state = reducer(initial(), syncPendingQuestions({ questions: [expired, alive] }));

    expect(state.queue.map((q) => q.callId)).toEqual(['call-alive']);
    expect(state.pending.map((q) => q.callId)).toEqual(['call-alive']);
  });

  it('回答后徽标立刻消失（不必等下一次轮询）', () => {
    const q = makePending();
    let state = reducer(initial(), syncPendingQuestions({ questions: [q] }));
    expect(state.pending).toHaveLength(1);

    state = reducer(state, popQuestion({ callId: q.callId }));
    expect(state.pending).toHaveLength(0);
  });

  it('pushQuestion 与 syncPendingQuestions 共用同一套去重规则', () => {
    const q = makePending();
    // 先由 SSE（pushQuestion）进队列
    let state = reducer(initial(), pushQuestion({
      callId: q.callId,
      sessionKey: q.sessionKey,
      question: q.question,
      options: q.options,
      multiSelect: false,
      receivedAt: new Date(q.createdAt).toISOString(),
    }));
    expect(state.queue).toHaveLength(1);

    // 再被清单同步到 ⇒ 不能变成两条
    state = reducer(state, syncPendingQuestions({ questions: [q] }));
    expect(state.queue).toHaveLength(1);
  });
});

describe('plan 147 —— 三级徽标的索引', () => {
  it('员工 / 应用路径 / 会话 三个维度都能索引到', () => {
    const index = indexPendingQuestions([makePending()]);

    expect(index.byEmployeeId.get(EMP)).toBe(1);
    expect(index.byProjectPath.get('/work/alpha')).toBe(1);
    // 会话维度认的是**归一后的会话 id**（任务会话的 `<sid>`）
    expect(index.bySessionId.get('task-9')).toBe(1);
  });

  it('清单没带 employeeId 时 ⇒ 从 sessionKey 反解出员工（同一份真值）', () => {
    const index = indexPendingQuestions([makePending({ employeeId: undefined })]);
    expect(index.byEmployeeId.get(EMP)).toBe(1);
  });

  it('应用维度按**路径**索引；projectId 只作兜底', () => {
    const byPath = indexPendingQuestions([makePending()]);
    expect(byPath.byProjectPath.get('/work/alpha')).toBe(1);
    expect(byPath.byProjectPath.get('proj-1')).toBeUndefined();

    // 只带 projectId ⇒ 用调用方给的映射兜底
    const byId = indexPendingQuestions(
      [makePending({ projectPath: undefined })],
      { projectIdToPath: new Map([['proj-1', '/work/alpha']]) },
    );
    expect(byId.byProjectPath.get('/work/alpha')).toBe(1);
  });

  it('⭐ 同一员工的**另一单**任务会话不算数（员工级 topic 认不出是哪一单）', () => {
    const index = indexPendingQuestions([makePending()]);
    // 本单
    expect(index.bySessionId.get('task-9')).toBe(1);
    // ⭐ 同员工的另一单 ⇒ 不得误伤
    expect(index.bySessionId.get('task-10')).toBeUndefined();
    // 员工级 topic（`clawdao:employee:<emp>`）归一后是 `<emp>`，不是会话 id
    expect(index.bySessionId.get(EMP)).toBeUndefined();
    expect(index.bySessionId.has('clawdao:employee:emp-1')).toBe(false);
  });

  it('会话 key 的两种形态归一后能对上（`clawdao:session:<sid>` ↔ `clawdao:employee:<emp>:<sid>`）', () => {
    const index = indexPendingQuestions([makePending()]);
    // 侧栏那一行的 id 若是规范形态，归一后同样是 `task-9`
    expect(index.bySessionId.get('task-9')).toBe(1);
    expect(OTHER_TASK_KEY).toContain('task-10');

    // ⭐ 同一会话的两种形态 ⇒ `sessionKeyEquals` 认得出是同一个
    expect(sessionKeyEquals(TASK_KEY, 'clawdao:session:task-9')).toBe(true);
    // ⭐ 同一员工的另一单 ⇒ 不是同一个会话
    expect(sessionKeyEquals(TASK_KEY, OTHER_TASK_KEY)).toBe(false);
    // ⭐ 员工级 topic ⇒ 不是某个任务会话
    expect(sessionKeyEquals(TASK_KEY, `clawdao:employee:${EMP}`)).toBe(false);
  });
});
