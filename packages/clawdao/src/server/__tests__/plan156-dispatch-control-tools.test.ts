/**
 * plan156-dispatch-control-tools.test.ts —— v1.0.37 / plan 156 的**根因守卫**。
 *
 * ## 用户诉求（2026-11-27 原话）
 *
 * > 「有没有可能，CEO 判断是否重复，毕竟刚提交了一次，这次有提交了大部分相同的内容，
 * > 它应该根据记忆做出判断，然后**先去查找之前的派工**，或者**弹窗提醒用户**，
 * > 是否要继续发送，还是要**终止前面的会话**等，这总可以做到吧？」
 *
 * ## 这个文件守什么
 *
 * - **G1** `list_running_tasks` 必须能列出**还在跑**的派工（含**任务正文片段** ——
 *   首行判不出「是不是同一件活」）；
 * - **G2** `cancel_running_task` 必须**停掉**那一单，并**如实标记**「已被 CEO 取消」；
 * - **G3** ⭐⭐⭐ 取消的回报必须带 `superseded` ⇒ **不唤醒 CEO**
 *   （否则 CEO 被自己的取消叫醒 ⇒ 又重派 ⇒ 自激循环，真机 2026-11-23 连派三次）；
 * - **G4** 取消**找不到**那一单时 ⇒ **如实报错**并列出还在跑的（不许假装成功）；
 * - **G5** 接线守卫：两个工具**必须**注册；派工快照**必须**带 `taskPreview`；
 * - **G6** ⭐ 提示词纪律**两侧不许漂移**（sidecar 权威 + FE 镜像）；
 * - **G7** ⭐ **防空抽**：只有「同员工」这一条**不得**触发取消
 *   （取消是**显式动作**，不许被任何自动规则带出来）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createDispatchControlExtension,
  listInflightDispatches,
  LIST_RUNNING_TASKS_TOOL_NAME,
  CANCEL_RUNNING_TASK_TOOL_NAME,
  type DispatchControlDeps,
  type DispatchControlEntry,
} from '../extensions/dispatch-control';
import {
  CANCELLED_BY_CEO_ERROR,
  CANCELLED_BY_CEO_REASON,
  SUPERSEDED_DISPATCH_REASON,
  _resetDispatchesForTests,
} from '../extensions/dispatch-async';

const EXT_DIR = join(import.meta.dir, '..', 'extensions');
const PROMPT_DIR = join(import.meta.dir, '..', 'prompt');

// ⭐⭐⭐ **用仓里共享的剥注释 helper**（`__tests__/helpers/strip-comments`）——
//   本仓纪律：静态扫描前必须先剥注释，且**不许每个守卫文件各抄一份**。
//
// ⚠️⚠️ 实测坑（2026-11-27）：正则版 `stripComments` 在 `pi-runtime.ts`（287 KB）上
//   **吃掉 55% 的内容**（239 KB → 108 KB）⇒ `createDispatchControlExtension(` 那行
//   被当成「注释」删掉 ⇒ 守卫**假红**。共享 helper 是状态机版，保留字符串字面量。
import { stripComments } from './helpers/strip-comments';
// ⭐ web 侧用 web 包自己的 helper（同名不同实现 ⇒ 不许混用）。
import { stripSourceComments } from '../../../../web/src/test-utils/stripSourceComments';

const EMP_ID = '6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30';
const EMP_SESSION = 'clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:63adffee';

/** 真机现场（2026-11-27）：重复的那一单。 */
const REAL_DISPATCH = {
  dispatchId: '8600f6b2-549c-4fb9-be48-e1478878d7fb',
  sessionKey: 'clawdao:ceo:ceo-1795742869000-20',
  employeeId: EMP_ID,
  employeeName: 'Zuckerberg',
  employeeSessionKey: EMP_SESSION,
  status: 'running',
  taskTitle: '用户新原话（两条，都要办）：',
  taskPreview: '用户新原话（两条，都要办）：1. 请直接修改 clawcode 代码，把本应用作为ClawDao官方默认连接器处理…',
  projectPath: '/Users/devuser/Documents/projects/Agents/clawdao-limschain-agent',
  startedAt: '2026-11-27T02:23:19.616Z',
} satisfies DispatchControlEntry;

/** 装一个假的 Pi，只登记工具（抓 execute 用）。 */
function mount(deps: DispatchControlDeps) {
  const registered: Array<{ name: string; execute: Function; description: string }> = [];
  const pi = {
    registerTool: (t: { name: string; execute: Function; description: string }) => {
      registered.push(t as never);
    },
  };
  createDispatchControlExtension(deps)(pi as never);
  return registered;
}

/* ------------------------------------------------------------------ G1 */

describe('plan 156 —— G1：CEO 能查到「还在跑的派工」', () => {
  test('⭐⭐⭐ 行为级：list_running_tasks 返回在途派工（含任务正文片段）', async () => {
    const registered = mount({ listActiveDispatches: () => [REAL_DISPATCH] });
    const tool = registered.find((t) => t.name === LIST_RUNNING_TASKS_TOOL_NAME);
    expect(tool).toBeDefined();

    const res = await tool!.execute('call-1', {});
    const payload = JSON.parse(String(res.content[0]!.text));
    expect(payload.ok).toBe(true);
    expect(payload.count).toBe(1);
    expect(payload.dispatches[0].dispatchId).toBe('8600f6b2-549c-4fb9-be48-e1478878d7fb');
    // ⭐ 必须带**任务正文片段** —— 首行判不出「是不是同一件活」。
    expect(payload.dispatches[0].taskPreview).toContain('官方默认连接器');
    expect(payload.dispatches[0].projectPath).toContain('clawdao-limschain-agent');
    expect(payload.dispatches[0].originSessionKey).toBe('clawdao:ceo:ceo-1795742869000-20');
  });

  test('⭐⭐ 已经做完 / 失败的派工**不在**列表里（别拿历史噪音干扰 CEO）', () => {
    const filtered = listInflightDispatches([
      { ...REAL_DISPATCH, status: 'running' },
      { ...REAL_DISPATCH, dispatchId: 'done-1', status: 'done' },
      { ...REAL_DISPATCH, dispatchId: 'failed-1', status: 'failed' },
      { ...REAL_DISPATCH, dispatchId: 'queued-1', status: 'queued' },
    ]);
    expect(filtered.map((d) => d.dispatchId)).toEqual(['8600f6b2-549c-4fb9-be48-e1478878d7fb', 'queued-1']);
  });

  test('⭐⭐ 可以按员工过滤', () => {
    const filtered = listInflightDispatches(
      [
        { ...REAL_DISPATCH },
        { ...REAL_DISPATCH, dispatchId: 'other', employeeId: 'someone-else' },
      ],
      { employeeId: EMP_ID },
    );
    expect(filtered).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ G2 */

describe('plan 156 —— G2：CEO 能终止一单', () => {
  test('⭐⭐⭐ 行为级：cancel_running_task 停掉那一单，并如实标记「已被 CEO 取消」', async () => {
    const cancelled: Array<{ key: string; reason?: string }> = [];
    const superseded: Array<{ id: string; by: string; opts?: { error?: string; reason?: string } }> = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async (key, reason) => {
        cancelled.push({ key, reason });
        return true;
      },
      supersedeDispatch: (id, by, opts) => {
        superseded.push({ id, by, opts });
      },
    });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    expect(tool).toBeDefined();

    const res = await tool!.execute('call-2', { dispatchId: REAL_DISPATCH.dispatchId });
    const payload = JSON.parse(String(res.content[0]!.text));
    expect(payload.ok).toBe(true);
    expect(payload.cancelled).toBe(true);
    // ⭐ 员工会话被停了。
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.key).toBe(EMP_SESSION);
    // ⭐ 归因必须**如实**（不是「用户点了停止」）。
    expect(cancelled[0]!.reason).toBe(CANCELLED_BY_CEO_REASON);
    expect(cancelled[0]!.reason).not.toContain('用户点了停止');
    // ⭐ 快照被标记为「已被 CEO 取消」（短文案）。
    expect(superseded[0]!.opts?.error).toBe(CANCELLED_BY_CEO_ERROR);
  });

  test('⭐⭐ 「登记取代」必须**先于**「终止」（回报是异步生成的 ⇒ 顺序承重）', async () => {
    const order: string[] = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async () => {
        order.push('cancel');
        return true;
      },
      supersedeDispatch: () => {
        order.push('mark-superseded');
      },
    });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    await tool!.execute('call-3', { dispatchId: REAL_DISPATCH.dispatchId });
    expect(order).toEqual(['mark-superseded', 'cancel']);
  });

  test('⭐⭐ CEO 可以自己写原因（如实说明为什么停）', async () => {
    const cancelled: Array<string | undefined> = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async (_key, reason) => {
        cancelled.push(reason);
        return true;
      },
      supersedeDispatch: () => {},
    });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    await tool!.execute('call-4', {
      dispatchId: REAL_DISPATCH.dispatchId,
      reason: '与本次是同一件事，旧的作废',
    });
    expect(cancelled[0]).toBe('与本次是同一件事，旧的作废');
  });
});

/* ------------------------------------------------------------------ G3 */

describe('plan 156 —— G3：⭐⭐⭐ 取消**不唤醒** CEO（防自激重派）', () => {
  test('⭐⭐⭐ 行为级：取消后的回报带 superseded ⇒ 前端不唤醒 CEO', async () => {
    _resetDispatchesForTests();
    const { startAsyncDispatch, supersedeDispatchSnapshot } = await import(
      '../extensions/dispatch-async'
    );
    const events: Array<Record<string, unknown>> = [];
    let release: (v: { success: boolean; reply: string; error?: string }) => void = () => {};
    const turn = new Promise<{ success: boolean; reply: string; error?: string }>((r) => {
      release = r;
    });
    const handle = startAsyncDispatch({
      sessionKey: 'clawdao:ceo:ceo-1795742869000-20',
      employeeId: EMP_ID,
      employeeName: 'Zuckerberg',
      employeeSessionKey: EMP_SESSION,
      request: { prompt: '干活' } as never,
      deps: {
        promptEmployee: async () => turn,
        publish: (_t, e) => {
          events.push(e);
        },
      },
    });

    // ⭐ 取消 = 「登记被取代（带取消文案）」⇒ 回报据此判定为 superseded。
    supersedeDispatchSnapshot(handle.dispatchId, 'cancelled-by-ceo', {
      error: CANCELLED_BY_CEO_ERROR,
      reason: CANCELLED_BY_CEO_REASON,
    });
    release({ success: false, reply: '', error: CANCELLED_BY_CEO_REASON });
    await handle.done;

    const completed = events.find((e) => e.type === 'dispatch.completed');
    expect(completed).toBeDefined();
    // ⭐⭐⭐ 前端 dispatchWake.slice 只看这个标记 ⇒ 不登记成「待唤醒」。
    expect(completed!.superseded).toBe(true);
    expect(completed!.error).toBe(CANCELLED_BY_CEO_REASON);
  });

  test('⭐⭐ 取消的文案与「被新派工取代」**不同**（两者对用户的含义不同）', () => {
    expect(CANCELLED_BY_CEO_ERROR).toContain('取消');
    expect(CANCELLED_BY_CEO_ERROR).not.toBe(SUPERSEDED_DISPATCH_REASON);
    // ⭐ 短文案（任务列表）比长文案（回报）短。
    expect(CANCELLED_BY_CEO_ERROR.length).toBeLessThan(CANCELLED_BY_CEO_REASON.length);
  });
});

/* ------------------------------------------------------------------ G4 */

describe('plan 156 —— G4：找不到那一单 ⇒ 如实报错', () => {
  test('⭐⭐⭐ 行为级：不许假装成功；并把还在跑的列出来帮 CEO 纠正', async () => {
    const cancelled: string[] = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async (key) => {
        cancelled.push(key);
        return true;
      },
      supersedeDispatch: () => {},
    });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    const res = await tool!.execute('call-5', { dispatchId: 'not-a-real-id' });
    const payload = JSON.parse(String(res.content[0]!.text));
    expect(payload.ok).toBe(false);
    expect(payload.code).toBe('DISPATCH_NOT_INFLIGHT');
    // ⭐ 什么都没停。
    expect(cancelled).toEqual([]);
    // ⭐ 把还在跑的列出来 ⇒ CEO 能自己纠正（而不是反复瞎试）。
    expect(payload.inflight[0].dispatchId).toBe(REAL_DISPATCH.dispatchId);
  });

  test('⭐⭐ 空的 dispatchId ⇒ 明确报错', async () => {
    const registered = mount({ listActiveDispatches: () => [] });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    const res = await tool!.execute('call-6', { dispatchId: '   ' });
    const payload = JSON.parse(String(res.content[0]!.text));
    expect(payload.ok).toBe(false);
    expect(payload.code).toBe('INVALID_DISPATCH_ID');
  });

  test('⭐⭐ 那一单没有员工会话 ⇒ 无从终止 ⇒ 如实报错', async () => {
    const registered = mount({
      listActiveDispatches: () => [{ ...REAL_DISPATCH, employeeSessionKey: undefined }],
    });
    const tool = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME);
    const res = await tool!.execute('call-7', { dispatchId: REAL_DISPATCH.dispatchId });
    const payload = JSON.parse(String(res.content[0]!.text));
    expect(payload.ok).toBe(false);
    expect(payload.code).toBe('DISPATCH_HAS_NO_SESSION');
  });
});

/* ------------------------------------------------------------------ G5 */

describe('plan 156 —— G5：接线守卫', () => {
  test('⭐⭐⭐ 两个工具**必须**注册进 Pi 扩展', () => {
    const registered = mount({ listActiveDispatches: () => [] });
    const names = registered.map((t) => t.name);
    expect(names).toContain(LIST_RUNNING_TASKS_TOOL_NAME);
    expect(names).toContain(CANCEL_RUNNING_TASK_TOOL_NAME);
  });

  test('⭐⭐⭐ sidecar 必须真的把它挂进 extensionFactories', () => {
    const src = readFileSync(join(EXT_DIR, '..', 'pi-runtime.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toContain('createDispatchControlExtension(');
  });

  test('⭐⭐⭐ 派工快照**必须**带 taskPreview（CEO 判重要有正文片段）', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toMatch(/taskPreview\?: string;/);
    expect(code).toContain('taskPreview,');
  });

  test('⭐⭐ 工具说明必须写清「什么时候用」与「不许干什么」（CEO 靠它决策）', () => {
    const registered = mount({ listActiveDispatches: () => [] });
    const list = registered.find((t) => t.name === LIST_RUNNING_TASKS_TOOL_NAME)!;
    const cancel = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME)!;
    expect(list.description).toContain('还在跑');
    // ⭐ 必须告诉 CEO「重复时才用」与「拿不准就问用户」。
    expect(cancel.description).toContain('重复');
    expect(cancel.description).toContain('ask_user_question');
    expect(cancel.description).toContain('list_running_tasks');
  });
});

/* ------------------------------------------------------------------ G6 */

describe('plan 156 —— G6：⭐ 提示词纪律**两侧不许漂移**', () => {
  test('⭐⭐⭐ sidecar（权威侧）必须有「派工前先查在途派工」这条纪律', () => {
    const src = readFileSync(join(PROMPT_DIR, 'system-prompt.ts'), 'utf-8');
    const code = stripComments(src);
    expect(code).toContain('0-c.');
    expect(code).toContain('list_running_tasks');
    expect(code).toContain('cancel_running_task');
    expect(code).toContain('ask_user_question');
  });

  test('⭐⭐⭐ FE 镜像必须同步（两侧不许漂移）', () => {
    const src = readFileSync(
      join(import.meta.dir, '..', '..', '..', '..', 'web', 'src', 'services', 'pi', 'ceoSystemPrompt.ts'),
      'utf-8',
    );
    const code = stripSourceComments(src);
    expect(code).toContain('list_running_tasks');
    expect(code).toContain('cancel_running_task');
    expect(code).toContain('ask_user_question');
  });
});

/* ------------------------------------------------------------------ G7 */

describe('plan 156 —— G7：⭐ 防空抽 —— 取消**只能**是显式动作', () => {
  test('⭐⭐⭐ ⭐ 不许有「自动取消」的路径：查工具本身**绝不动**任何派工', async () => {
    const cancelled: string[] = [];
    const superseded: string[] = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async (key) => {
        cancelled.push(key);
        return true;
      },
      supersedeDispatch: (id) => {
        superseded.push(id);
      },
    });
    // ⭐ 只调「查」这一个工具 ⇒ 必须一个都没动。
    const list = registered.find((t) => t.name === LIST_RUNNING_TASKS_TOOL_NAME)!;
    await list.execute('call-8', {});
    expect(cancelled).toEqual([]);
    expect(superseded).toEqual([]);
  });

  test('⭐⭐⭐ ⭐ 取消**必须**指名道姓（不给 dispatchId ⇒ 不许取消任何单）', async () => {
    const cancelled: string[] = [];
    const registered = mount({
      listActiveDispatches: () => [REAL_DISPATCH],
      cancelActivePrompt: async (key) => {
        cancelled.push(key);
        return true;
      },
      supersedeDispatch: () => {},
    });
    const cancel = registered.find((t) => t.name === CANCEL_RUNNING_TASK_TOOL_NAME)!;
    const res = await cancel.execute('call-9', {});
    expect(JSON.parse(String(res.content[0]!.text)).ok).toBe(false);
    expect(cancelled).toEqual([]);
  });
});
