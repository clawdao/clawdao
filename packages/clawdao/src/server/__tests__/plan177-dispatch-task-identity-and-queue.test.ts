/**
 * plan177-dispatch-task-identity-and-queue.test.ts
 * —— v1.0.39 / plan 177 的**根因守卫**。
 *
 * ## 用户报的 Bug（2026-12-09，原话）
 *
 * > 「我持续添加任务和派工，最后只能最后一条完成任务，前面的工作都被终止，
 * >  这是一个非常弱智的处理逻辑。我们前面处理过，为了防止一个任务派工两次
 * >  浪费 token，结果现在它居然**不区分是否一个任务**直接取消前面的派工了。」
 *
 * ## 真机取证（`~/.clawdao/dispatches.jsonl`，2026-12-09，363 单里 4 单被取代）
 *
 * | 旧单（被杀） | 被谁杀 | 同一件活？ |
 * |---|---|---|
 * | 10:08:07「limschain.com 反馈体系全流程排查」 | 10:08:42 同会话「Issue 工作台打通」 | ❌ |
 * | 10:08:42「Issue 工作台打通」 | 10:16:17 另一会话「上一版本遗留问题 plan」 | ❌ |
 * | 10:16:17「上一版本遗留问题 plan」 | 10:31:18 另一会话「CEO 会话派工标注 UI」 | ❌ |
 *
 * ## 这个文件守什么
 *
 * - **G1** ⭐⭐⭐ **不同的活 ⇒ 一个都不许顶掉**（本次 Bug 的病根，同会话 + 跨会话都守）；
 * - **G2** 同一件活（指纹相等）⇒ 仍然顶掉（plan 093/145/147/155 的原诉求不变）；
 * - **G3** CEO **显式指定** ⇒ 顶掉（跨会话 / 跨目录也认，但仍限同员工 + 还在跑）；
 * - **G4** 判据**不可得**（老快照没指纹 / 新单没指纹）⇒ 不顶掉（宁可并行也不误杀）；
 * - **G5** 任务指纹本身：归一只做 NFKC + 去空白；不同文本 ⇒ 指纹不同；
 * - **G6** ⭐⭐⭐ **排队**：满员不拒任务、不阻塞 CEO 回合；有空位自动启动；
 * - **G7** 排队中的单能被取消（`cancel_running_task` / 取代都走 `cancelQueued`）；
 * - **G8** 接线守卫：派工**必须**把指纹与显式 id 传进取代判据、快照**必须**带指纹。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { describe, expect, test, beforeEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  supersedeRunningDispatches,
  shouldSupersedeDispatch,
  isCrossSessionDuplicate,
  isSameTaskDispatch,
  isExplicitlySuperseded,
} from '../extensions/dispatch-supersede';
import {
  taskFingerprint,
  normalizeTaskText,
  isSameTaskFingerprint,
  dispatchTaskText,
} from '../extensions/dispatch-task-identity';
import { createDispatchQueue } from '../extensions/dispatch-queue';
import { planDispatchAdmission } from '../extensions/dispatch-admission';
import { stripComments } from './helpers/strip-comments';

const EXT_DIR = join(import.meta.dir, '..', 'extensions');

/** 员工 id（真机：Zuckerberg）。 */
const EMP_ID = '6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30';
const CEO_A = 'clawdao:ceo:ceo-1796810812069-1';
const CEO_B = 'clawdao:ceo:ceo-1796812029336-5';
const EMP_SESSION = 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:f20ba93d';
const PROJECT = '/Users/devuser/Documents/projects/Hub/clawdao';

/** 真机三连杀里的两件**不同的**活（逐字取自 dispatches.jsonl 的 taskPreview）。 */
const TASK_ISSUE = '【全流程排查 + 处理】ClawDao 客户端「发现 → Issue 工作台」与亿检链反馈体系的打通';
const TASK_PLAN = '【用户原话】把上一版本遗留的问题做成新版的 plan，优先解决它们';
const TASK_UI = '【用户原话（逐字保留）】「如图，已经派工的 CEO 会话没有明确标注」做一下 UI 的优化吧';

function snap(over: Record<string, unknown> = {}) {
  return {
    dispatchId: 'old-dispatch',
    sessionKey: CEO_A,
    employeeId: EMP_ID,
    employeeSessionKey: EMP_SESSION,
    status: 'running',
    taskTitle: '旧的活',
    projectPath: PROJECT,
    cwd: PROJECT,
    taskFingerprint: taskFingerprint(TASK_ISSUE),
    ...over,
  };
}

function spy() {
  const cancelled: string[] = [];
  const superseded: string[] = [];
  const cancelQueued: string[] = [];
  return {
    cancelled,
    superseded,
    cancelQueued,
    deps: {
      cancelActivePrompt: async (key: string) => {
        cancelled.push(key);
        return true;
      },
      supersedeDispatch: (id: string) => {
        superseded.push(id);
      },
      cancelQueued: (id: string) => {
        cancelQueued.push(id);
        return true;
      },
    },
  };
}

/* ------------------------------------------------------------------ G5 */

describe('plan 177 —— G5：任务指纹本身', () => {
  test('⭐⭐⭐ 不同的活 ⇒ 指纹不同（真机三连杀的三段原文）', () => {
    const a = taskFingerprint(TASK_ISSUE);
    const b = taskFingerprint(TASK_PLAN);
    const c = taskFingerprint(TASK_UI);
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(a).not.toBe(c);
  });

  test('⭐⭐ 换行 / 缩进 / 全角差异不算两件活（归一只做 NFKC + 去空白）', () => {
    expect(taskFingerprint('把 A 改成 B')).toBe(taskFingerprint('把 A\n  改成   B'));
    expect(normalizeTaskText('ＡＢＣ　１２３')).toBe('ABC123');
  });

  test('⭐⭐ 大小写不同 ⇒ 指纹不同（不许把两件活判成一件）', () => {
    expect(taskFingerprint('Fix Bug')).not.toBe(taskFingerprint('fix bug'));
  });

  test('⭐⭐⭐ 空文本 ⇒ 空指纹 ⇒ 判据不可得（不是同一件活）', () => {
    expect(taskFingerprint('')).toBe('');
    expect(taskFingerprint(undefined)).toBe('');
    expect(isSameTaskFingerprint('', '')).toBe(false);
    expect(isSameTaskFingerprint('abc', undefined)).toBe(false);
  });

  test('⭐⭐ 补充上下文不同 ⇒ 是不同的活（零误杀优先）', () => {
    expect(dispatchTaskText('任务', '上下文 A')).not.toBe(dispatchTaskText('任务', '上下文 B'));
    expect(taskFingerprint(dispatchTaskText('任务', '上下文 A'))).not.toBe(
      taskFingerprint(dispatchTaskText('任务', null)),
    );
  });
});

/* ------------------------------------------------------------------ G1 */

describe('plan 177 —— G1：⭐⭐⭐ 不同的活 ⇒ 一个都不许顶掉（本次 Bug 的病根）', () => {
  test('⭐⭐⭐ 同会话连派 4 件不同的活 ⇒ 一单都不许停（真机三连杀的形状）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap(), snap({ dispatchId: 'd2' }), snap({ dispatchId: 'd3' })],
        isSessionBusy: () => true,
      },
      { originSessionKey: CEO_A, taskFingerprint: taskFingerprint(TASK_PLAN) },
    );
    expect(stopped).toEqual([]);
    expect(s.cancelled).toEqual([]);
    expect(s.superseded).toEqual([]);
  });

  test('⭐⭐⭐ 跨会话 + 同目录 + 旧会话已闲，但**是不同的活** ⇒ 不停（plan 155 的四条全中也不够）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        // 旧会话闲着 + 员工还在跑 + 同目录 + 同员工 ⇒ plan 155 的四条全中。
        isSessionBusy: (key: string) => key === EMP_SESSION,
      },
      {
        originSessionKey: CEO_B,
        originPaths: [PROJECT],
        taskFingerprint: taskFingerprint(TASK_UI),
      },
    );
    expect(stopped).toEqual([]);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐⭐ 真机回放：10:16:17 那一单（plan）不该被 10:31:18 的 UI 优化顶掉', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [
          snap({
            dispatchId: '2f7df577',
            taskFingerprint: taskFingerprint(TASK_PLAN),
            projectPath: PROJECT,
            cwd: PROJECT,
          }),
        ],
        isSessionBusy: (key: string) => key === EMP_SESSION,
      },
      {
        nextDispatchId: 'ee605992',
        originSessionKey: CEO_B,
        originPaths: [PROJECT],
        taskFingerprint: taskFingerprint(TASK_UI),
      },
    );
    expect(stopped).toEqual([]);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 纯函数：指纹不同 ⇒ 同会话 / 跨会话都不命中', () => {
    const other = { taskFingerprint: taskFingerprint(TASK_UI) };
    expect(
      shouldSupersedeDispatch(snap(), EMP_ID, CEO_A, () => true, other),
    ).toBe(false);
    expect(
      isCrossSessionDuplicate(snap(), EMP_ID, CEO_B, {
        originPaths: [PROJECT],
        isSessionBusy: (k: string) => k === EMP_SESSION,
        identity: other,
      }),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ G2 */

describe('plan 177 —— G2：同一件活（指纹相等）⇒ 仍然顶掉（原诉求不变）', () => {
  test('⭐⭐⭐ 同会话重派**同一件活** ⇒ 上一单被终止', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: () => true,
      },
      { originSessionKey: CEO_A, taskFingerprint: taskFingerprint(TASK_ISSUE) },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelled).toEqual([EMP_SESSION]);
  });

  test('⭐⭐⭐ 跨会话重派**同一件活**（换会话重问）⇒ 旧单被终止（plan 155 不破）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: (key: string) => key === EMP_SESSION,
      },
      {
        originSessionKey: CEO_B,
        originPaths: [PROJECT],
        taskFingerprint: taskFingerprint(TASK_ISSUE),
      },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelled).toEqual([EMP_SESSION]);
  });

  test('⭐⭐ 排队中的同一件活 ⇒ 从队列里摘掉（cancelQueued），不调 cancelActivePrompt', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ status: 'queued' })],
      },
      { originSessionKey: CEO_A, taskFingerprint: taskFingerprint(TASK_ISSUE) },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelQueued).toEqual(['old-dispatch']);
    expect(s.cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G3 */

describe('plan 177 —— G3：CEO 显式指定 ⇒ 顶掉', () => {
  test('⭐⭐⭐ 文本不同但 CEO 点名 ⇒ 顶掉（跨会话 / 跨目录也认）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ projectPath: '/other/dir', cwd: '/other/dir' })],
        isSessionBusy: () => true,
      },
      {
        originSessionKey: CEO_B,
        taskFingerprint: taskFingerprint(TASK_UI),
        supersedesDispatchIds: ['old-dispatch'],
      },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelled).toEqual([EMP_SESSION]);
  });

  test('⭐⭐⭐ 显式指定**不是万能钥匙**：别的员工 / 已完成 / 已被取代 ⇒ 不动', () => {
    const identity = { supersedesDispatchIds: ['old-dispatch'] };
    expect(isExplicitlySuperseded(snap(), 'someone-else', identity)).toBe(false);
    expect(
      isExplicitlySuperseded(snap({ status: 'done' }), EMP_ID, identity, () => false),
    ).toBe(false);
    expect(
      isExplicitlySuperseded(
        snap({ status: 'failed', error: '被新派工取代（旧指令作废）' }),
        EMP_ID,
        identity,
        () => true,
      ),
    ).toBe(false);
  });

  test('⭐⭐ isSameTaskDispatch：显式 id 优先于指纹', () => {
    expect(isSameTaskDispatch({ dispatchId: 'x' }, { supersedesDispatchIds: ['x'] })).toBe(true);
    expect(isSameTaskDispatch({ dispatchId: 'x' }, { supersedesDispatchIds: ['y'] })).toBe(false);
    expect(isSameTaskDispatch({ dispatchId: 'x', taskFingerprint: 'f' }, { taskFingerprint: 'f' })).toBe(true);
    expect(isSameTaskDispatch({ dispatchId: 'x' }, {})).toBe(false);
  });
});

/* ------------------------------------------------------------------ G4 */

describe('plan 177 —— G4：判据不可得 ⇒ 不顶掉（宁可并行也不误杀）', () => {
  test('⭐⭐⭐ 老快照没有指纹 ⇒ 一单都不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ taskFingerprint: undefined })],
        isSessionBusy: () => true,
      },
      { originSessionKey: CEO_A, taskFingerprint: taskFingerprint(TASK_ISSUE) },
    );
    expect(stopped).toEqual([]);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐⭐ 新单没算指纹 ⇒ 一单都不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      { ...s.deps, listActiveDispatches: () => [snap()], isSessionBusy: () => true },
      { originSessionKey: CEO_A },
    );
    expect(stopped).toEqual([]);
    expect(s.cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G6 */

describe('plan 177 —— G6：⭐⭐⭐ 满员排队（不拒任务、不阻塞 CEO 回合）', () => {
  test('⭐⭐⭐ 准入：满员 ⇒ 不放行但**可排队**（不是拒绝）', async () => {
    const result = await planDispatchAdmission({
      cap: 2,
      canQueue: true,
      resolve: async () => ({ superseded: [] }),
      pickSuperseded: (r) => r.superseded,
      inflightOf: () => 2,
    });
    expect(result.admitted).toBe(false);
    expect(result.reason).toBe('QUEUED');
  });

  test('⭐⭐ 准入：员工被**显式**关掉扩容 ⇒ 才真的拒绝', async () => {
    const result = await planDispatchAdmission({
      cap: 2,
      canQueue: false,
      resolve: async () => ({ superseded: [] }),
      pickSuperseded: (r) => r.superseded,
      inflightOf: () => 2,
    });
    expect(result.admitted).toBe(false);
    expect(result.reason).toBe('CONCURRENCY_LIMIT_REACHED');
  });

  test('⭐⭐⭐ 准入**不再阻塞**：没有 waitForSlot / now 入参（CEO 回合不会被卡 2 小时）', async () => {
    // ⭐ 行为级：满员时这个函数**立刻**返回（不 await 任何等待）。
    const started = Date.now();
    await planDispatchAdmission({
      cap: 1,
      canQueue: true,
      resolve: async () => ({ superseded: [] }),
      pickSuperseded: (r) => r.superseded,
      inflightOf: () => 1,
    });
    expect(Date.now() - started).toBeLessThan(50);
  });

  test('⭐⭐⭐ 队列：FIFO + 有空位才启动 + 启动时**同步占槽**', () => {
    const queue = createDispatchQueue();
    const started: string[] = [];
    let inflight = 2; // cap=2，已满
    const mk = (id: string) => ({
      dispatchId: id,
      employeeId: EMP_ID,
      launch: () => {
        inflight += 1; // ⭐ 契约：launch 必须同步占槽
        started.push(id);
      },
    });

    expect(queue.enqueue(mk('q1'))).toBe(1);
    expect(queue.enqueue(mk('q2'))).toBe(2);
    // 满员 ⇒ 一个都不启动
    expect(queue.drain(EMP_ID, { cap: 2, inflightOf: () => inflight })).toBe(0);
    expect(started).toEqual([]);

    // 腾出一个槽位 ⇒ 只启动一单（另一单还在等）
    inflight -= 1;
    expect(queue.drain(EMP_ID, { cap: 2, inflightOf: () => inflight })).toBe(1);
    expect(started).toEqual(['q1']);
    expect(queue.sizeOf(EMP_ID)).toBe(1);

    // 再腾一个 ⇒ 启动第二单
    inflight -= 1;
    expect(queue.drain(EMP_ID, { cap: 2, inflightOf: () => inflight })).toBe(1);
    expect(started).toEqual(['q1', 'q2']);
    expect(queue.sizeOf(EMP_ID)).toBe(0);
  });

  test('⭐⭐ 队列：别的员工的排队单不受影响', () => {
    const queue = createDispatchQueue();
    const started: string[] = [];
    queue.enqueue({ dispatchId: 'a', employeeId: 'emp-a', launch: () => started.push('a') });
    queue.enqueue({ dispatchId: 'b', employeeId: 'emp-b', launch: () => started.push('b') });
    expect(queue.drain('emp-a', { cap: 1, inflightOf: () => 0 })).toBe(1);
    expect(started).toEqual(['a']);
    expect(queue.sizeOf('emp-b')).toBe(1);
  });

  test('⭐⭐⭐ 队列：取消排队单 ⇒ 之后不会被启动', () => {
    const queue = createDispatchQueue();
    const started: string[] = [];
    queue.enqueue({ dispatchId: 'q1', employeeId: EMP_ID, launch: () => started.push('q1') });
    expect(queue.cancel('q1')).toBe(true);
    expect(queue.cancel('q1')).toBe(false);
    expect(queue.drain(EMP_ID, { cap: 2, inflightOf: () => 0 })).toBe(0);
    expect(started).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G8 */

describe('plan 177 —— G8：接线守卫（防止根因被改回去）', () => {
  test('⭐⭐⭐ 派工**必须**把任务指纹传进两处取代调用点', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8'));
    expect(code).toContain('taskFingerprint(');
    expect(code.match(/taskFingerprint: fingerprint/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(code).toContain('supersedesDispatchIds');
  });

  test('⭐⭐⭐ 取代判据**必须**要求任务身份（不许只看「同员工 + 还在跑」）', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-supersede.ts'), 'utf-8'));
    expect(code).toContain('isSameTaskDispatch(');
    // 同会话与跨会话两条路径都必须过身份判据。
    expect(code.match(/isSameTaskDispatch\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  test('⭐⭐⭐ 快照必须带 taskFingerprint（否则判据不可得）', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8'));
    expect(code).toMatch(/taskFingerprint\?: string;/);
    expect(code).toContain('publishQueuedDispatch');
  });

  test('⭐⭐⭐ 派工工具必须暴露 supersedesDispatchIds 参数', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8'));
    expect(code).toContain('supersedesDispatchIds: Type.Optional');
  });

  test('⭐⭐⭐ 满员必须**排队**而不是拒绝 / 阻塞', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-admission.ts'), 'utf-8'));
    expect(code).toContain("'QUEUED'");
    // ⛔ 旧的「阻塞等空位」必须已经删掉（它会把 CEO 回合卡住）。
    expect(code).not.toContain('waitForSlot');
  });
});

beforeEach(() => {
  /* 纯函数守卫，不需要重置全局表 */
});
