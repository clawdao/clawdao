/**
 * plan155-duplicate-dispatch-terminate.test.ts —— v1.0.37 / plan 155 的**根因守卫**。
 *
 * ## 用户报的 Bug（2026-11-27）
 *
 * > 「clawdao 当前在执行 3 个任务，有两个是重复的，
 * > 但是 CEO 并没有将它重复派工的任务去终止一个。
 * > 这可能是功能的缺失，请检查处理。」
 *
 * ## ① 的真机取证（`~/.clawdao/dispatches.jsonl` + CEO 会话 JSONL）
 *
 * ```
 * 10:23:19  派工 8600f6b2  CEO 会话 …-1795742869000-20  Zuckerberg  clawdao-limschain-agent
 * 10:23:53  ⭐ 用户**在另一个会话**把同一段诉求**又发了一遍**（逐字相同）
 * 10:24:37  派工 7e77bcbb   CEO 会话 …-1795746169849-25  Zuckerberg  clawdao-limschain-agent
 * 10:25:42  派工 第 1 批    CEO 会话 …-1795746169849-25  Zuckerberg  clawdao-limschain-agent
 * 10:48:08  派工 第 2/3 批   CEO 会话 …-1795746169849-25  Zuckerberg  clawdao-limschain-agent
 * 11:01:39  派工 第 4 批    CEO 会话 …-1795746169849-25  Zuckerberg  clawdao-limschain-agent
 * 10:59     ⚠️ 8600f6b2 **仍在跑** ⇒ 同一件活同时有**两个**员工会话在写同一片目录
 * ```
 *
 * ## 病根
 *
 * plan 145（2026-11-23）把「取代」的作用域收窄到**同一个发起会话**，
 * 起因是「两个 CEO 会话互相把对方的在途派工杀掉」。
 * ⇒ **跨会话的重复派工，从来没有任何机制会停它** ⇒ 功能缺口。
 *
 * ## 这个文件守什么
 *
 * - **G1** 跨会话「同一件活的遗留」（同员工 + 同目录 + 旧会话已闲 + 旧单还在跑）
 *   ⇒ **必须**停掉（① 的正解）；
 * - **G2** 跨会话但**目录不同** ⇒ **不动**（plan 145 真机互杀现场的护栏）；
 * - **G3** 跨会话 + 同目录，但**旧会话还在跑** ⇒ **不动**（那是并行的另一件活）；
 * - **G4** 跨会话 + 同目录，但**旧单早已结束** ⇒ **不动**（不许误杀已完成的单）；
 * - **G5** **不知道目录**（任一侧没有）⇒ **不动**（宁可并行也不误杀）；
 * - **G6** **判据不可得**（没注入 `isSessionBusy`）⇒ **不动**；
 * - **G7** 同会话的老行为**一字不变**（plan 093 / 145 / 147 不破）；
 * - **G8** 接线守卫：派工**必须**把工作目录传进去、快照**必须**带 cwd；
 * - **G9** ⭐ **判据不许退化成「只按员工过滤」**（防空抽断言）。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  supersedeRunningDispatches,
  shouldSupersedeDispatch,
  isCrossSessionDuplicate,
  originWorkingRoots,
} from '../extensions/dispatch-supersede';
import { SUPERSEDED_DISPATCH_ERROR, SUPERSEDED_DISPATCH_REASON } from '../extensions/dispatch-async';
// ⭐⭐⭐ v1.0.39 / plan 177 —— 「同一件活」的任务指纹（取代的**必要**条件）。
import { taskFingerprint } from '../extensions/dispatch-task-identity';

const EXT_DIR = join(import.meta.dir, '..', 'extensions');

/** 员工 id（真机：Zuckerberg）。 */
const EMP_ID = '6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30';
/** 旧会话（真机：10:23 那一单的发起会话）。 */
const CEO_OLD = 'clawdao:ceo:ceo-1795742869000-20';
/** 新会话（真机：用户重问的那一个）。 */
const CEO_NEW = 'clawdao:ceo:ceo-1795746169849-25';
/** 真机的项目目录（两边都在这一片目录上干活）。 */
const PROJECT = '/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent';
/** 员工任务会话（一单一会话）。 */
const EMP_SESSION_OLD = 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:63adffee';
const EMP_SESSION_NEW = 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:b21d75e1';
/** ⭐ plan 177 —— 「同一件活」的指纹（取代判据的必要条件）。 */
const SAME_TASK = taskFingerprint('同一件活');
/** 判据上下文里的任务身份。 */
const IDENTITY = { taskFingerprint: SAME_TASK };

// ⭐⭐⭐ **用仓里共享的剥注释 helper**（不许每个守卫文件各抄一份）。
//
// ⚠️⚠️ 实测坑（2026-11-27）：正则版 `stripComments` 在大文件上会**吃掉一大半内容**
//   （`pi-runtime.ts` 287 KB → 108 KB）⇒ 守卫会**假红 / 假绿**。
//   共享 helper 是状态机版，保留字符串字面量。
import { stripComments } from './helpers/strip-comments';

/** 造一个「在途派工快照」（形状与 `dispatch-async` 的快照一致）。 */
function snap(over: Record<string, unknown> = {}) {
  return {
    dispatchId: 'old-dispatch',
    sessionKey: CEO_OLD,
    employeeId: EMP_ID,
    employeeSessionKey: EMP_SESSION_OLD,
    status: 'running',
    taskTitle: '旧的活',
    taskFingerprint: SAME_TASK,
    projectPath: PROJECT,
    startedAt: '2026-11-27T02:23:19.616Z',
    ...over,
  };
}

/** 记录被取消 / 被标记取代的派工。 */
function spy() {
  const cancelled: string[] = [];
  const superseded: string[] = [];
  const reasons: Array<string | undefined> = [];
  return {
    cancelled,
    superseded,
    reasons,
    deps: {
      cancelActivePrompt: async (key: string, reason?: string) => {
        cancelled.push(key);
        reasons.push(reason);
        return true;
      },
      supersedeDispatch: (id: string) => {
        superseded.push(id);
      },
    },
  };
}

/* ------------------------------------------------------------------ G1 */

describe('plan 155 —— G1：跨会话「同一件活的遗留」⇒ 必须停掉', () => {
  test('⭐⭐⭐ 行为级：同员工 + 同目录 + 旧会话已闲 + 旧单还在跑 ⇒ 旧单被终止', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        // ⭐ 员工的旧会话还在跑（旧单确实没停）⇒ 旧单确实在跑。
        // ⭐ 旧 CEO 会话**闲着**（用户已经换会话重问了）⇒ 它是遗留。
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { nextDispatchId: 'new-dispatch', originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );

    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.dispatchId).toBe('old-dispatch');
    expect(s.cancelled).toEqual([EMP_SESSION_OLD]);
    expect(s.superseded).toEqual(['old-dispatch']);
  });

  test('⭐⭐ 中止原因必须**如实**（不是「用户点了停止」）', async () => {
    const s = spy();
    await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(s.reasons).toHaveLength(1);
    expect(s.reasons[0]).toBe(SUPERSEDED_DISPATCH_REASON);
    expect(s.reasons[0]).not.toContain('用户点了停止');
  });

  test('⭐⭐ 纯函数判据：跨会话 + 同员工 + 同目录 + 旧会话闲着 ⇒ 命中', () => {
    expect(
      isCrossSessionDuplicate(
        snap(),
        EMP_ID,
        CEO_NEW,
        { originPaths: [PROJECT], identity: IDENTITY, isSessionBusy: (k) => k === EMP_SESSION_OLD },
      ),
    ).toBe(true);
  });

  test('⭐⭐ 目录比较必须**归一**（大小写 / 尾斜杠差异不算不同目录）', () => {
    expect(
      isCrossSessionDuplicate(
        snap({ projectPath: `${PROJECT}/` }),
        EMP_ID,
        CEO_NEW,
        { originPaths: [PROJECT.toUpperCase()], identity: IDENTITY, isSessionBusy: (k) => k === EMP_SESSION_OLD },
      ),
    ).toBe(true);
  });
});

/* ------------------------------------------------------------------ G2 */

describe('plan 155 —— G2：跨会话但**目录不同** ⇒ 不动（plan 145 护栏）', () => {
  test('⭐⭐⭐ plan 145 真机互杀现场：limschain × livewall ⇒ 一个都不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [
          snap({ projectPath: '/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent' }),
        ],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      {
        originSessionKey: CEO_NEW,
        originPaths: ['/Users/devuser/Documents/projects/Agents/clawdao-livewall-agent'],
        taskFingerprint: SAME_TASK,
      },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
    expect(s.superseded).toEqual([]);
  });

  test('⭐⭐ 纯函数判据：目录不同 ⇒ 不命中', () => {
    expect(
      isCrossSessionDuplicate(
        snap({ projectPath: '/other/project' }),
        EMP_ID,
        CEO_NEW,
        { originPaths: [PROJECT], identity: IDENTITY, isSessionBusy: (k) => k === EMP_SESSION_OLD },
      ),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ G3 */

describe('plan 155 —— G3：旧会话**还在跑** ⇒ 不动（那是并行的另一件活）', () => {
  test('⭐⭐⭐ 别的会话正在指挥 ⇒ 它的在途单不许被这一单顶掉', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        // ⭐ 旧 CEO 会话**正在跑**（用户同时在两个会话里指挥）。
        isSessionBusy: (key) => key === EMP_SESSION_OLD || key === CEO_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 纯函数判据：旧会话 busy ⇒ 不命中', () => {
    expect(
      isCrossSessionDuplicate(
        snap(),
        EMP_ID,
        CEO_NEW,
        { originPaths: [PROJECT], identity: IDENTITY, isSessionBusy: () => true },
      ),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ G4 */

describe('plan 155 —— G4：旧单**早已结束** ⇒ 不动（不许误杀已完成的单）', () => {
  test('⭐⭐⭐ 快照已结算 + 员工会话也不在跑 ⇒ 不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ status: 'done' })],
        isSessionBusy: () => false,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 纯函数判据：快照 done + 会话不活跃 ⇒ 不命中', () => {
    expect(
      isCrossSessionDuplicate(
        snap({ status: 'done' }),
        EMP_ID,
        CEO_NEW,
        { originPaths: [PROJECT], identity: IDENTITY, isSessionBusy: () => false },
      ),
    ).toBe(false);
  });

  test('⭐⭐ 已被取代过的单 ⇒ 不重复处理', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ status: 'failed', error: SUPERSEDED_DISPATCH_ERROR })],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G5 */

describe('plan 155 —— G5：判据**不可得** ⇒ 不动（宁可并行也不误杀）', () => {
  test('⭐⭐⭐ 旧单**不知道目录** ⇒ 不动（宁可并行也不误杀）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ projectPath: undefined, cwd: undefined })],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 新单**不知道目录** ⇒ 不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 没注入 isSessionBusy ⇒ 判据不可得 ⇒ 不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      { ...s.deps, listActiveDispatches: () => [snap()] },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐ 别的员工的单 ⇒ 不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      'someone-else',
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G6 */

describe('plan 155 —— G6：同会话的老行为**一字不变**（plan 093 / 145 / 147 不破）', () => {
  test('⭐⭐⭐ 同一会话重派 ⇒ 仍然取代上一单（plan 093 的原诉求）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ sessionKey: CEO_NEW })],
      },
      { nextDispatchId: 'new-dispatch', originSessionKey: CEO_NEW, taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelled).toEqual([EMP_SESSION_OLD]);
    expect(s.superseded).toEqual(['old-dispatch']);
  });

  test('⭐⭐ 同会话：快照 done + 员工会话仍在跑 ⇒ 仍然取代（plan 147 的判据）', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ sessionKey: CEO_NEW, status: 'done' })],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(1);
    expect(s.cancelled).toEqual([EMP_SESSION_OLD]);
  });

  test('⭐⭐ 纯函数判据（同会话路径）行为不变', () => {
    expect(
      shouldSupersedeDispatch(
        {
          dispatchId: 'd',
          sessionKey: CEO_NEW,
          employeeId: EMP_ID,
          employeeSessionKey: EMP_SESSION_OLD,
          status: 'running',
          taskFingerprint: SAME_TASK,
        },
        EMP_ID,
        CEO_NEW,
        undefined,
        IDENTITY,
      ),
    ).toBe(true);
  });
});

/* ------------------------------------------------------------------ G7 */

describe('plan 155 —— G7：接线守卫（判据不许被「挪掉」）', () => {
  test('⭐⭐⭐ 派工必须把**工作目录**传进取代判据', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toContain('originWorkingRoots(');
    // 两处取代调用点都要传。
    expect(code.match(/originPaths,/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  test('⭐⭐⭐ 取代判据必须在**跨会话**分支里被调用（不能只走同会话）', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-supersede.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toContain('isCrossSessionDuplicate(');
    expect(code).toMatch(/shouldSupersedeDispatch\([^;]*\|\|[\s\S]{0,200}isCrossSessionDuplicate\(/);
  });

  test('⭐⭐ 快照必须带 **cwd**（判据要拿得到「这一单在哪片目录上干活」）', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toMatch(/cwd\?: string;/);
    expect(code).toContain('cwd: opts.request?.cwd');
  });

  test('⭐⭐ 工作目录集合必须同时取 **cwd** 与**绑定应用路径**', () => {
    expect(originWorkingRoots({ cwd: '/a/b', project: { projectPath: '/c/d' } })).toEqual([
      '/a/b',
      '/c/d',
    ]);
    expect(originWorkingRoots(null)).toEqual([]);
    expect(originWorkingRoots({ cwd: '   ' })).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G8 */

describe('plan 155 —— G8：⭐ 防「恒绿」——判据不许退化成「只按员工过滤」', () => {
  test('⭐⭐⭐ ⭐ 防空抽：只给「同员工」时**不得**取代跨会话的单', async () => {
    // ⭐ 这条是本文件**最关键**的一条：它钉住「跨会话 ≠ 无条件取代」。
    // ⚠️ 如果有人把判据退化成 plan 145 之前的「同员工 + running ⇒ 杀」，
    //    这条**必须**转红（否则 2026-11-23 的互杀就会复活）。
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap()],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      // ⚠️ **不传** originPaths ⇒ 判据不可得 ⇒ 宁可并行也不误杀。
      // ⭐ plan 177 —— 指纹**照传**：否则这条会因为「缺任务身份」而**假绿**。
      { originSessionKey: CEO_NEW, taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
    expect(s.superseded).toEqual([]);
  });

  test('⭐⭐⭐ ⭐ 防空抽：候选单**没有 sessionKey**（老数据）⇒ 不当成跨会话重复', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ sessionKey: undefined })],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });

  test('⭐⭐⭐ ⭐ 防空抽：候选单**没有员工会话** ⇒ 无从终止 ⇒ 不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [snap({ employeeSessionKey: undefined })],
        isSessionBusy: (key) => key === EMP_SESSION_OLD,
      },
      { originSessionKey: CEO_NEW, originPaths: [PROJECT], taskFingerprint: SAME_TASK },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G9 */

describe('plan 155 —— G9：⭐ 真机现场回放（两组真实数据）', () => {
  test('⭐⭐⭐ 回放 2026-11-27：用户换会话重问 ⇒ 旧的那一单被停掉', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [
          {
            dispatchId: '8600f6b2-549c-4fb9-be48-e1478878d7fb',
            sessionKey: 'clawdao:ceo:ceo-1795742869000-20',
            employeeId: EMP_ID,
            employeeSessionKey:
              'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:63adffee-24b9-49aa-a0e2-cd52f27ac738',
            status: 'running',
            taskTitle: '用户新原话（两条，都要办）：',
            taskFingerprint: SAME_TASK,
            projectPath: '/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent',
            startedAt: '2026-11-27T02:23:19.616Z',
          },
        ],
        // 旧 CEO 会话已经闲着（用户 10:23:53 换到了 -25 会话）。
        isSessionBusy: (key) =>
          key === 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:63adffee-24b9-49aa-a0e2-cd52f27ac738',
      },
      {
        nextDispatchId: '7ac2c18a',
        originSessionKey: 'clawdao:ceo:ceo-1795746169849-25',
        originPaths: ['/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent'],
        taskFingerprint: SAME_TASK,
      },
    );
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.dispatchId).toBe('8600f6b2-549c-4fb9-be48-e1478878d7fb');
  });

  test('⭐⭐⭐ 回放 2026-11-23（plan 145）：两个会话各干各的 ⇒ 一个都不动', async () => {
    const s = spy();
    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        ...s.deps,
        listActiveDispatches: () => [
          {
            dispatchId: 'b3b1b35e',
            sessionKey: 'clawdao:ceo:ceo-1795428185964-8',
            employeeId: EMP_ID,
            employeeSessionKey: 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:aaaa',
            status: 'running',
            taskTitle: '用户原话：「请扫描项目，添加 ClawDao安装使用MCP服务的说明」',
            taskFingerprint: SAME_TASK,
            projectPath: '/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent',
          },
        ],
        // ⭐ 旧会话**正在跑**（它刚派完这一单）⇒ 并行的另一件活 ⇒ 不碰。
        isSessionBusy: (key) => key === 'clawdao:ceo:ceo-1795428185964-8',
      },
      {
        originSessionKey: 'clawdao:ceo:ceo-1795425882848-4',
        originPaths: ['/Users/devuser/Documents/projects/Agents/clawdao-livewall-agent'],
        taskFingerprint: SAME_TASK,
      },
    );
    expect(stopped).toHaveLength(0);
    expect(s.cancelled).toEqual([]);
  });
});
