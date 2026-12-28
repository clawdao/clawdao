/**
 * runningIndex.test.ts — v1.0.39 / plan 195
 *
 * 应用分组头「运行中任务数」聚合口径（批注 2）的行为级守卫：
 *   · 数据源只有 registry 判据 + dispatch.slice 在途判据（不新造状态）；
 *   · 派工**按单**数（与 countRunningDispatches / 员工 Tab 角标同口径）；
 *   · 同一会话已被 registry 计过 ⇒ 派工不重复计；
 *   · 归档会话 / 已完成派工 / 无归属派工不计。
 */
import { describe, it, expect } from 'vitest';
import { indexRunningByProjectPath } from './runningIndex';
import type { DispatchItem } from '../../store/slices/dispatch.slice';
import type { Session } from '../../store/sessionSlice';

const CWD = '/work/alpha';
const OTHER_CWD = '/work/beta';
const TASK_KEY = 'clawdao:employee:emp-1:task-9';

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

const noRunning = () => false;

describe('indexRunningByProjectPath —— 应用分组运行中任务数', () => {
  it('registry 在跑的会话 ⇒ 归属应用 +1', () => {
    const idx = indexRunningByProjectPath({
      sessions: [makeSession({ id: 's-1' })],
      projectCwdBySessionId: { 's-1': CWD },
      isSessionRunning: (id) => id === 's-1',
    });
    expect(idx.get(CWD)).toBe(1);
  });

  it('在途派工（running / queued）按单数，projectPath 归属', () => {
    const idx = indexRunningByProjectPath({
      sessions: [],
      projectCwdBySessionId: {},
      dispatchItems: [
        makeDispatch({ dispatchId: 'd-1' }),
        makeDispatch({ dispatchId: 'd-2', status: 'queued' }),
      ],
      isSessionRunning: noRunning,
    });
    expect(idx.get(CWD)).toBe(2);
  });

  it('done / failed 派工不计（运行结束 ⇒ 徽标消失）', () => {
    const idx = indexRunningByProjectPath({
      sessions: [],
      projectCwdBySessionId: {},
      dispatchItems: [
        makeDispatch({ dispatchId: 'd-1', status: 'done' }),
        makeDispatch({ dispatchId: 'd-2', status: 'failed' }),
      ],
      isSessionRunning: noRunning,
    });
    expect(idx.size).toBe(0);
  });

  it('派工缺 projectPath ⇒ 按 employeeSessionKey / sessionKey 回查会话归属', () => {
    const idx = indexRunningByProjectPath({
      sessions: [makeSession({ id: TASK_KEY })],
      projectCwdBySessionId: { [TASK_KEY]: CWD },
      dispatchItems: [makeDispatch({ projectPath: undefined })],
      isSessionRunning: noRunning,
    });
    expect(idx.get(CWD)).toBe(1);

    const viaSessionKey = indexRunningByProjectPath({
      sessions: [makeSession({ id: 'ceo-main' })],
      projectCwdBySessionId: { 'ceo-main': OTHER_CWD },
      dispatchItems: [
        makeDispatch({ employeeSessionKey: undefined, sessionKey: 'ceo-main', projectPath: undefined }),
      ],
      isSessionRunning: noRunning,
    });
    expect(viaSessionKey.get(OTHER_CWD)).toBe(1);
  });

  it('⭐ 同一会话既在 registry 在跑、又有在途派工 ⇒ 不重复计', () => {
    const idx = indexRunningByProjectPath({
      sessions: [makeSession({ id: TASK_KEY })],
      projectCwdBySessionId: { [TASK_KEY]: CWD },
      dispatchItems: [makeDispatch()],
      isSessionRunning: (id) => id === TASK_KEY,
    });
    expect(idx.get(CWD)).toBe(1);
  });

  it('归档会话不计；无应用归属的会话 / 派工不进任何分组', () => {
    const idx = indexRunningByProjectPath({
      sessions: [
        makeSession({ id: 's-arch', archived: true }),
        makeSession({ id: 's-loose' }),
      ],
      projectCwdBySessionId: { 's-arch': CWD },
      dispatchItems: [makeDispatch({ projectPath: undefined, employeeSessionKey: 'not-in-list', sessionKey: 'not-in-list' })],
      isSessionRunning: () => true,
    });
    expect(idx.size).toBe(0);
  });

  it('多应用各自汇总，互不串数', () => {
    const idx = indexRunningByProjectPath({
      sessions: [makeSession({ id: 's-1' }), makeSession({ id: 's-2' })],
      projectCwdBySessionId: { 's-1': CWD, 's-2': OTHER_CWD },
      dispatchItems: [makeDispatch()],
      isSessionRunning: (id) => id === 's-2',
    });
    expect(idx.get(CWD)).toBe(1);
    expect(idx.get(OTHER_CWD)).toBe(1);
  });

  it('空输入 ⇒ 空 Map（不渲染任何徽标）', () => {
    const idx = indexRunningByProjectPath({
      sessions: [],
      projectCwdBySessionId: {},
      dispatchItems: null,
      isSessionRunning: noRunning,
    });
    expect(idx.size).toBe(0);
  });
});