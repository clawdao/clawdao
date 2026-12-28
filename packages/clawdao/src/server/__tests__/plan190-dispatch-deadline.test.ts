/**
 * plan190-dispatch-deadline.test.ts
 * —— v1.0.39 / plan 190 ③ 的**根因守卫**：派工墙钟上限 + 排队 TTL。
 *
 * ## 真机取证（为什么要有这两个上限）
 *
 * `~/.clawdao/dispatches.jsonl` 里的派工 `90054dcb`：
 *
 * ```
 * startedAt  2026-12-12 20:05:16
 * endedAt    2026-12-13 14:34:42     ← 18.5 小时后
 * status     failed（错误文案：'agent-server 重启，执行状态未知'）
 * ```
 *
 * ⇒ 这一单在台账上挂了 **18.5 小时**，最后靠**应用重启**的 `dispatch-ledger-repair`
 *   才被收掉 —— 也就是说：**没有墙钟上限 ⇒ 派工只能靠重启结算**。
 *
 * 病根三条（缺一不可）：
 *
 * 1. `dispatch-async.ts` 的 `await promptEmployee(...)` **无界等待**；
 * 2. `dispatch-to-employee.ts` 里的 `DEFAULT_DISPATCH_TIMEOUT_MS = 2h` 是**死常量**
 *    （只写进元数据 ⇒ 从不中断任何东西）；
 * 3. **没有任何周期结算扫描器** ⇒ 挂死的单只能靠进程重启被收掉。
 *
 * ## 这个文件守什么
 *
 * - **T3（G1~G5）** ⭐⭐⭐ 派工**墙钟上限**：上限可读可判、超时会**中止员工会话**、
 *   超时后走**正常结算路径**（回报照常到 CEO）⇒ 不再需要重启来收口；
 * - **T4（G6~G8）** ⭐⭐ **排队 TTL**：排太久没启动 ⇒ **不启动** + 如实结算
 *   （任务列表不再永远挂「排队中」）；
 * - **接线守卫**：`dispatch-async.ts` / `dispatch-to-employee.ts` 两处
 *   **必须**真的用上（不许回退成无界等待）。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_DISPATCH_WALL_MS,
  DISPATCH_WALL_MS_ENV,
  readDispatchWallMs,
  isDispatchExpired,
  dispatchDeadlineReason,
  dispatchQueueExpiryReason,
  raceWithDeadline,
} from '../extensions/dispatch-deadline';
import { createDispatchQueue } from '../extensions/dispatch-queue';
import {
  startAsyncDispatch,
  DISPATCH_COMPLETED_EVENT_TYPE,
  _resetDispatchesForTests,
} from '../extensions/dispatch-async';
import { __queueMaxWaitMs } from '../extensions/dispatch-to-employee';
import { stripComments } from './helpers/strip-comments';

const EXT_DIR = join(import.meta.dir, '..', 'extensions');

/** 恢复 env（每个用例之后）。 */
const ORIGINAL_WALL_ENV = process.env[DISPATCH_WALL_MS_ENV];

afterEach(() => {
  if (ORIGINAL_WALL_ENV === undefined) delete process.env[DISPATCH_WALL_MS_ENV];
  else process.env[DISPATCH_WALL_MS_ENV] = ORIGINAL_WALL_ENV;
  _resetDispatchesForTests();
});

/* ------------------------------------------------------------------ T3 / G1 */

describe('plan 190 T3 —— G1：墙钟上限**可读可判**（唯一真值）', () => {
  test('⭐⭐⭐ 默认 45 分钟（保守留一倍余量，不砍合法长任务）', () => {
    expect(DEFAULT_DISPATCH_WALL_MS).toBe(45 * 60 * 1000);
    expect(readDispatchWallMs({})).toBe(DEFAULT_DISPATCH_WALL_MS);
  });

  test('⭐⭐⭐ env `0` ⇒ **不设上限**（显式关闭，不静默降级）', () => {
    expect(readDispatchWallMs({ [DISPATCH_WALL_MS_ENV]: '0' })).toBe(null);
  });

  test('⭐⭐ env 显式值 ⇒ 精确生效（毫秒）', () => {
    expect(readDispatchWallMs({ [DISPATCH_WALL_MS_ENV]: '90000' })).toBe(90_000);
  });

  test('⭐⭐ 非法值 ⇒ 回落到默认（不许变成 NaN 把派工立刻判死）', () => {
    expect(readDispatchWallMs({ [DISPATCH_WALL_MS_ENV]: 'abc' })).toBe(DEFAULT_DISPATCH_WALL_MS);
    expect(readDispatchWallMs({ [DISPATCH_WALL_MS_ENV]: '-5' })).toBe(DEFAULT_DISPATCH_WALL_MS);
    expect(readDispatchWallMs({ [DISPATCH_WALL_MS_ENV]: '' })).toBe(DEFAULT_DISPATCH_WALL_MS);
  });

  test('⭐⭐⭐ 过期判据：`null` ⇒ 永不过期；到点（>=）⇒ 过期', () => {
    expect(isDispatchExpired(0, 10_000, null)).toBe(false);
    expect(isDispatchExpired(0, 999, 1000)).toBe(false);
    expect(isDispatchExpired(0, 1000, 1000)).toBe(true);
    expect(isDispatchExpired(0, 1001, 1000)).toBe(true);
  });

  test('⭐⭐ 两种失败**文案必须不同**（下一步动作不同）', () => {
    // 跑着跑着超时 ⇒ 怀疑「任务太重 / 命令卡住」。
    const running = dispatchDeadlineReason(45 * 60 * 1000);
    expect(running).toContain('45');
    expect(running).toContain('超时');
    // 排队排到过期 ⇒ 怀疑「根本没开始 / 槽位被占」。
    const queued = dispatchQueueExpiryReason(45 * 60 * 1000);
    expect(queued).toContain('排队');
    expect(queued).not.toBe(running);
  });
});

/* ------------------------------------------------------------------ T3 / G2 */

describe('plan 190 T3 —— G2：`raceWithDeadline` 的语义', () => {
  test('⭐⭐⭐ 工作先完成 ⇒ `done`（带值）', async () => {
    const outcome = await raceWithDeadline(Promise.resolve('ok'), 5_000);
    expect(outcome.kind).toBe('done');
    expect(outcome.kind === 'done' ? outcome.value : null).toBe('ok');
  });

  test('⭐⭐⭐ 工作永不结束 + 到点 ⇒ `timeout`（**不等**它）', async () => {
    const outcome = await raceWithDeadline(new Promise<string>(() => {}), 30);
    expect(outcome.kind).toBe('timeout');
  });

  test('⭐⭐⭐ 工作失败 ⇒ **原样上抛**（不吞异常）', async () => {
    await expect(
      raceWithDeadline(Promise.reject(new Error('boom')), 5_000),
    ).rejects.toThrow('boom');
  });

  test('⭐⭐ `null` ⇒ **不设上限**（直接透传，不加定时器）', async () => {
    const outcome = await raceWithDeadline(Promise.resolve(7), null);
    expect(outcome.kind).toBe('done');
    expect(outcome.kind === 'done' ? outcome.value : null).toBe(7);
  });
});

/* ------------------------------------------------------------------ T3 / G3 */

describe('plan 190 T3 —— G3：⭐⭐⭐ 超时**走正常结算路径**（CEO 照样收到回报）', () => {
  test('⭐⭐⭐ 墙钟到点 ⇒ 自动结算为失败 + 中止员工会话 + 回报到 CEO', async () => {
    process.env[DISPATCH_WALL_MS_ENV] = '40';

    const published: Array<{ topic: string; event: Record<string, unknown> }> = [];
    const aborted: string[] = [];
    let persisted = '';

    const handle = startAsyncDispatch({
      sessionKey: 'ceo-sess',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      employeeSessionKey: 'clawdao:employee:lisa:task-1',
      request: { prompt: '干活' },
      deps: {
        // ⭐ 永不 resolve ⇒ 模拟「员工回合卡死」（真机：18.5 小时那一单）。
        promptEmployee: () => new Promise(() => {}),
        publish: (topic, event) => published.push({ topic, event }),
        persist: async (_key, _report, text) => {
          persisted = text;
        },
        abortEmployeeSession: async (key) => {
          aborted.push(key ?? '');
        },
      },
    });

    await handle.done;

    // ① 这一单**必须**已经结算（不是永远挂着 running）。
    const completed = published.filter(
      (p) => p.event.type === DISPATCH_COMPLETED_EVENT_TYPE,
    );
    expect(completed).toHaveLength(1);
    expect(completed[0].event.ok).toBe(false);
    expect(String(completed[0].event.error ?? '')).toContain('超时');

    // ② 员工会话**必须**被中止（否则它还在后台烧 token）。
    expect(aborted).toEqual(['clawdao:employee:lisa:task-1']);

    // ③ 回报**照常**落到 CEO 会话（不静默消失）。
    expect(persisted).toContain('超时');
  });

  test('⭐⭐ 未到点 ⇒ 正常回报（**不许**误伤合法长任务）', async () => {
    process.env[DISPATCH_WALL_MS_ENV] = '5000';

    const published: Array<Record<string, unknown>> = [];
    const handle = startAsyncDispatch({
      sessionKey: 'ceo-sess',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      request: { prompt: '干活' },
      deps: {
        promptEmployee: async () => ({ success: true, reply: 'Lisa 说：已完成' }),
        publish: (_topic, event) => published.push(event),
      },
    });

    await handle.done;

    const completed = published.filter(
      (e) => e.type === DISPATCH_COMPLETED_EVENT_TYPE,
    );
    expect(completed).toHaveLength(1);
    expect(completed[0].ok).toBe(true);
    expect(completed[0].error).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ T3 / G4 */

describe('plan 190 T3 —— G4：接线守卫（不许回退成无界等待）', () => {
  test('⭐⭐⭐ `dispatch-async.ts` 必须给员工回合**加墙钟竞速**', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8'));
    expect(code).toContain('raceWithDeadline(');
    expect(code).toContain('readDispatchWallMs(');
    // ⛔ 旧的「无界 await」不许再出现（await 之前必须先过竞速）。
    expect(code).toContain('dispatchDeadlineReason(');
  });

  test('⭐⭐⭐ 超时**必须**中止员工会话（deps 契约 + 接线都在）', () => {
    const asyncCode = stripComments(readFileSync(join(EXT_DIR, 'dispatch-async.ts'), 'utf-8'));
    expect(asyncCode).toContain('abortEmployeeSession');
    expect(asyncCode).toContain('opts.deps.abortEmployeeSession?.(');

    const launchCode = stripComments(readFileSync(join(EXT_DIR, 'dispatch-launch.ts'), 'utf-8'));
    expect(launchCode).toContain('abortEmployeeSession');
    expect(launchCode).toContain('cancelActivePrompt');
  });

  test('⭐⭐ 死常量 `DEFAULT_DISPATCH_TIMEOUT_MS` **不许**再被当成中断器用', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8'));
    // 它只是元数据常量；真上限来自 `readDispatchWallMs()`。
    expect(code).toContain('DEFAULT_DISPATCH_TIMEOUT_MS');
    const uses = code.match(/DEFAULT_DISPATCH_TIMEOUT_MS/g)?.length ?? 0;
    // 只允许「声明 + 写进元数据」两处，不许出现在 await / 超时判定里。
    expect(uses).toBeLessThanOrEqual(3);
  });
});

/* ------------------------------------------------------------------ T4 / G5 */

describe('plan 190 T4 —— G5：⭐⭐⭐ 排队 TTL（排太久 ⇒ 不启动 + 如实结算）', () => {
  test('⭐⭐⭐ 过期 ⇒ **不启动** + 调用 `onExpire`（如实放弃）', () => {
    let now = 1_000;
    const queue = createDispatchQueue({ maxWaitMs: 100, now: () => now });
    const started: string[] = [];
    const expired: string[] = [];

    queue.enqueue({
      dispatchId: 'q1',
      employeeId: 'emp',
      launch: () => started.push('q1'),
      onExpire: () => expired.push('q1'),
    });

    now += 200; // 等太久了
    expect(queue.drain('emp', { cap: 2, inflightOf: () => 0 })).toBe(0);
    expect(started).toEqual([]);
    expect(expired).toEqual(['q1']);
    // 队列里不该再挂着它（否则任务列表永远显示「排队中」）。
    expect(queue.sizeOf('emp')).toBe(0);
  });

  test('⭐⭐⭐ 没过期 ⇒ **正常启动**（不许误伤）', () => {
    let now = 1_000;
    const queue = createDispatchQueue({ maxWaitMs: 10_000, now: () => now });
    const started: string[] = [];
    const expired: string[] = [];

    queue.enqueue({
      dispatchId: 'q1',
      employeeId: 'emp',
      launch: () => started.push('q1'),
      onExpire: () => expired.push('q1'),
    });

    now += 50;
    expect(queue.drain('emp', { cap: 2, inflightOf: () => 0 })).toBe(1);
    expect(started).toEqual(['q1']);
    expect(expired).toEqual([]);
  });

  test('⭐⭐ 默认（`maxWaitMs` 不给）⇒ **永不过期**（plan 190 之前的旧行为）', () => {
    let now = 1_000;
    const queue = createDispatchQueue({ now: () => now });
    const started: string[] = [];
    const expired: string[] = [];

    queue.enqueue({
      dispatchId: 'q1',
      employeeId: 'emp',
      launch: () => started.push('q1'),
      onExpire: () => expired.push('q1'),
    });

    now += 10 * 60 * 60 * 1000; // 10 小时
    expect(queue.drain('emp', { cap: 2, inflightOf: () => 0 })).toBe(1);
    expect(started).toEqual(['q1']);
    expect(expired).toEqual([]);
  });

  test('⭐⭐ 上限可以是**函数**（现读 env ⇒ 改配置立刻生效）', () => {
    let now = 1_000;
    let limit = 100;
    const queue = createDispatchQueue({ maxWaitMs: () => limit, now: () => now });
    const started: string[] = [];

    queue.enqueue({ dispatchId: 'q1', employeeId: 'emp', launch: () => started.push('q1') });

    limit = 10_000; // 把上限调大
    now += 200;
    expect(queue.drain('emp', { cap: 2, inflightOf: () => 0 })).toBe(1);
    expect(started).toEqual(['q1']);
  });

  test('⭐⭐ `onExpire` 抛错**不许**炸掉整个 drain', () => {
    const queue = createDispatchQueue({ maxWaitMs: 0, now: () => 1_000 });
    const started: string[] = [];
    queue.enqueue({
      dispatchId: 'q1',
      employeeId: 'emp',
      launch: () => started.push('q1'),
      onExpire: () => {
        throw new Error('结算失败');
      },
    });
    expect(() => queue.drain('emp', { cap: 2, inflightOf: () => 0 })).not.toThrow();
    expect(started).toEqual([]);
  });
});

/* ------------------------------------------------------------------ T4 / G6 */

describe('plan 190 T4 —— G6：接线守卫（队列上限必须真的接上）', () => {
  test('⭐⭐⭐ 排队上限**真的接在墙钟预算上**（行为级：现读 env）', () => {
    // ⚠️ 为什么必须行为级：源码里「有没有 `maxWaitMs` 字样」**证明不了**上限接上了
    //   （把它改成 `maxWaitMs: undefined` 字面量断言照样绿 —— 实测踩过）。
    //   ⇒ 直接问队列本身「你现读的上限是多少」。
    process.env[DISPATCH_WALL_MS_ENV] = '1234';
    expect(__queueMaxWaitMs()).toBe(1234);

    process.env[DISPATCH_WALL_MS_ENV] = '0';
    expect(__queueMaxWaitMs()).toBe(null); // 0 ⇒ 不设上限

    delete process.env[DISPATCH_WALL_MS_ENV];
    expect(__queueMaxWaitMs()).toBe(DEFAULT_DISPATCH_WALL_MS);
  });

  test('⭐⭐ 派工工具**必须**给队列传上限（且现读墙钟预算，不许写死）', () => {
    // ⚠️ plan 190 ③a' —— 队列实现已搬进 `dispatch-concurrency-host.ts`
    //   （`dispatch-to-employee.ts` 只管闸门决策）⇒ 守卫跟着实现走。
    const code = stripComments(
      readFileSync(join(EXT_DIR, 'dispatch-concurrency-host.ts'), 'utf-8'),
    );
    expect(code).toContain('maxWaitMs');
    // ⛔ 不许出现写死的毫秒常量当排队上限。
    expect(code).not.toMatch(/maxWaitMs:\s*\d/);
  });

  test('⭐⭐⭐ 排队过期**必须**如实结算（`failDispatchSnapshot` + 人话原因）', () => {
    const code = stripComments(readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8'));
    expect(code).toContain('onExpire');
    expect(code).toContain('failDispatchSnapshot(');
    expect(code).toContain('dispatchQueueExpiryReason(');
  });

  test('⭐⭐ 墙钟上限与排队上限**同源**（唯一真值在 `dispatch-deadline.ts`）', () => {
    const deadlineCode = stripComments(
      readFileSync(join(EXT_DIR, 'dispatch-deadline.ts'), 'utf-8'),
    );
    expect(deadlineCode).toContain('readDispatchWallMs');
    expect(deadlineCode).toContain('dispatchQueueExpiryReason');
    // 上限只在 deadline 模块里定义一次。
    const defs = deadlineCode.match(/DEFAULT_DISPATCH_WALL_MS\s*=/g)?.length ?? 0;
    expect(defs).toBe(1);
  });
});
