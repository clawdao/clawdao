import { describe, it, expect, vi } from 'vitest';
import { configureStore as realConfigureStore } from '@reduxjs/toolkit';

/**
 * plan 065 Δ266 —— 真实 store **真的跑着** `teamRuntimeMiddleware`。
 * =============================================================================
 * ⭐ 起因：`storeMiddlewareWiring.test.ts`（Δ100/Δ101）自己写明了它的边界 ——
 *   「这是**接线守卫**，不是端到端证明。它证明『三个中间件在被 import 到时就已是函数』，
 *   **证明不了『它们在 store 实例上真的产生了效果』**。」
 *
 * ⚠️ 而这条兜底一旦真的发生，后果是**静默的功能消失**：
 *   `resolveMiddleware` 把没解析好的中间件换成 no-op，注释原话
 *   「若它本该生效，对应功能会**静默失效**（典型症状：任务不再执行、无任何报错）」。
 *   ⭐ 而 `teamRuntimeMiddleware` 负责把任务状态镜像到 `teamRuntime`
 *   （员工节点的工作/空闲状态、活动流）—— 少了它，**老板页会一直显示「没人干活」**，
 *   而任务其实在跑。
 *
 * ── 为什么拆成「接线」与「效果」两条，而不是一条端到端 ──────────────────
 *   在**真实 store** 上跑端到端是**不安全**的：实测（Δ266 读源码），
 *   `taskQueueMiddleware` 对 `addTaskItem` **和** `addTaskItems`
 *   **以及** `startTask/completeTask/failTask` **都**会 `dispatch(processNextTask())`
 *   ⇒ 任何播种或触发都会唤醒 drain 循环、可能真的起任务。
 *   这正是原守卫注释里「代价与风险都大得多」的意思。
 *   ⇒ 改成两个**各自安全、且合起来覆盖同一命题**的判据：
 *     ① 接线：真实 store 交给 `configureStore` 的那三个中间件**就是**真函数
 *        （不是 no-op）—— 覆盖「从 import 值到 store」这一跳，
 *        而原守卫只到 import 值为止；
 *     ② 效果：装上就更新、不装就不动 —— 证明「更新」确实来自这个中间件。
 */

/** 捕获 store/index.ts 传给 `configureStore` 的**原始** options。 */
const captured: any[] = [];
vi.mock('@reduxjs/toolkit', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    configureStore: (opts: any) => {
      captured.push(opts);
      return actual.configureStore(opts);
    },
  };
});

const { store, resolveMiddleware } = await import('../index');
const { default: teamRuntimeMiddleware } = await import('../middleware/teamRuntime.middleware');
// ⚠️ 前两个是**命名导出**（`export const xxxMiddleware`），只有 teamRuntime 是 default。
//   第一版用 `default:` 取它们 ⇒ 拿到 undefined ⇒ `toContain(undefined)` 必红。
const { taskQueueMiddleware } = await import('../slices/taskQueue.slice');
const { taskHistoryMiddleware } = await import('../slices/taskHistory.slice');
const { default: teamRuntimeReducer } = await import('../slices/teamRuntime.slice');
const teamRuntimeSlice = (await import('../slices/teamRuntime.slice')).default;
const taskQueueSlice = await import('../slices/taskQueue.slice');
const { addTaskItems, startTask } = taskQueueSlice;
const taskQueueReducer = (taskQueueSlice as any).default;

/** 从 `middleware` 回调里把三个中间件取出来（它是 `(getDefault) => concat(...)`）。 */
function wiredMiddlewares(): any[] {
  const opts = captured[0];
  expect(opts, 'store/index.ts 没有调用 configureStore —— mock 失效').toBeTruthy();
  expect(typeof opts.middleware, 'middleware 必须是回调形式').toBe('function');
  return opts.middleware(() => [] as any);
}

describe('Δ266 真实 store 真的跑着 teamRuntimeMiddleware', () => {
  describe('① 接线：从 import 值到 store 那一跳', () => {
    it('真实 store 拿到的是**真函数**，不是兜底 no-op', () => {
      const mws = wiredMiddlewares();
      expect(mws).toContain(teamRuntimeMiddleware);
      expect(mws).toContain(taskQueueMiddleware);
      expect(mws).toContain(taskHistoryMiddleware);
    });

    it('⭐ 反向对照：兜底造出来的 no-op 与真函数**长得不一样**（否则上一条恒真）', () => {
      const mws = wiredMiddlewares();
      const noop = resolveMiddleware(undefined, 'teamRuntimeMiddleware');
      // 三者都被兜底过：必须是真函数、且**不等于** no-op
      expect(mws).not.toContain(noop);
      // 而兜底自己确实产出了一个函数 —— 否则「不等于」是因为 no-op 是 undefined
      expect(typeof noop).toBe('function');
      // ⭐ 且真中间件与 no-op 行为不同（用 ② 的隔离 store 证明，这里只钉身份不同）
      expect(mws.filter(m => typeof m === 'function').length).toBe(mws.length);
    });

    it('三个中间件都在（少一个就是「某功能静默消失」）', () => {
      expect(wiredMiddlewares()).toHaveLength(3);
    });
  });

  describe('② 效果：这个中间件确实会改 teamRuntime（隔离 store，不唤醒 drain）', () => {
    const EMP = 'emp-d266';
    const TASK = { id: 't-d266', content: '测试任务', assigneeId: EMP, status: 'pending' } as any;

    const buildStore = (withMiddleware: boolean) =>
      realConfigureStore({
        reducer: {
          teamRuntime: teamRuntimeReducer,
          // ⚠️ 必须用**真实** reducer：中间件是 `items.find(...)`，
          //   而一个只 `return state` 的桩 reducer 根本不会写入 items
          //   ⇒ 第一版就是这么写的，正样本红得莫名其妙（它红得对）。
          //   reducer 本身是纯函数，危险的只有 middleware，而本隔离 store 没装它。
          taskQueue: taskQueueReducer,
        },
        middleware: (getDefault: any) =>
          withMiddleware ? getDefault().concat(teamRuntimeMiddleware) : getDefault(),
      });

    it('装上它 ⇒ dispatch startTask 后 teamRuntime 的节点状态变 working', () => {
      const s = buildStore(true);
      s.dispatch(addTaskItems([TASK]) as any);
      expect(s.getState().teamRuntime.nodeStatuses[EMP]).toBeUndefined();

      s.dispatch(startTask(TASK.id) as any);

      const node = s.getState().teamRuntime.nodeStatuses[EMP];
      expect(node?.status, '中间件必须把任务开始镜像成节点 working').toBe('working');
      expect(node?.currentTaskId).toBe(TASK.id);
      const activities = s.getState().teamRuntime.activities || [];
      expect(activities.some((a: any) => String(a.id).startsWith('task-start-'))).toBe(true);
    });

    it('⭐ 反向对照：**不装**它 ⇒ 同样的 dispatch 什么都不会发生（证明上面的变化确实来自它）', () => {
      const s = buildStore(false);
      s.dispatch(addTaskItems([TASK]) as any);
      s.dispatch(startTask(TASK.id) as any);

      expect(s.getState().teamRuntime.nodeStatuses[EMP]).toBeUndefined();
      expect((s.getState().teamRuntime.activities || [])).toHaveLength(0);
    });

    it('⭐⭐ 再退一步：装上**兜底 no-op**（模拟「降级真的发生了」）⇒ 同样什么都不会发生', () => {
      // 这条把「兜底一旦发生 = 功能静默消失」从注释变成了**可执行的事实**。
      const noop = resolveMiddleware(undefined, 'teamRuntimeMiddleware');
      const s = realConfigureStore({
        reducer: {
          teamRuntime: teamRuntimeReducer,
          // ⚠️ 必须用**真实** reducer：中间件是 `items.find(...)`，
          //   而一个只 `return state` 的桩 reducer 根本不会写入 items
          //   ⇒ 第一版就是这么写的，正样本红得莫名其妙（它红得对）。
          //   reducer 本身是纯函数，危险的只有 middleware，而本隔离 store 没装它。
          taskQueue: taskQueueReducer,
        },
        middleware: (getDefault: any) => getDefault().concat(noop),
      });
      s.dispatch(addTaskItems([TASK]) as any);
      s.dispatch(startTask(TASK.id) as any);

      expect(s.getState().teamRuntime.nodeStatuses[EMP]).toBeUndefined();
    });
  });
});
