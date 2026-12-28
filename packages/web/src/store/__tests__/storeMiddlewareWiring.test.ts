/**
 * Δ100：**中间件真的接上了吗** —— 把一个「静默失效」变成「测试变红」。
 *
 * `store/index.ts` 的 `resolveMw` 对循环依赖做兜底：某个 middleware 在建 store
 * 那一刻还没解析好时，它会**悄悄替换成一个 no-op**。
 *
 * ⚠️ 那个兜底的真实边界（原注释写错了，已一并更正）：
 *   `middleware` 工厂由 `configureStore` 调用**恰好一次**，所以
 *   「每次 dispatch 重新解析」**并没有实现**。
 *   ⇒ 如果建 store 那一刻真的没解析好，那个中间件就**永久 no-op**：
 *   **任务队列整个不再执行，且零报错、零日志。**
 *
 * 那条被删掉的 `console.log('[store] module evaluating, ... __tqm')`
 * （2026-06-24 引入、`__tqm` 全仓已不存在、每次都打 `undefined`）
 * 大概就是当年为查这件事留下的 —— 它能「看见」，但**只看见 undefined**，
 * 拦不住任何东西。
 *
 * ⇒ 本守卫把「看见 undefined」换成「不让它悄悄发生」：
 * 引入这份文件就会把三个 middleware 都求值一遍，
 * 任何一个不是函数 ⇒ 立刻红。
 *
 * 边界说明（诚实标注）：这是**接线守卫**，不是端到端证明。
 * 它证明「三个中间件在被 import 到时就已是函数」，
 * 证明不了「它们在 store 实例上真的产生了效果」——
 * 后者需要一个会触发 drain 循环的真实任务，代价与风险都大得多。
 */
import { describe, it, expect, vi } from 'vitest';
import { store, resolveMiddleware } from '../index';
import { taskQueueMiddleware } from '../slices/taskQueue.slice';
import { taskHistoryMiddleware } from '../slices/taskHistory.slice';
import teamRuntimeMiddleware from '../middleware/teamRuntime.middleware';

describe('Δ100 store 中间件接线守卫', () => {
  it('三个中间件在模块求值时就都已是函数（否则会被兜底静默 no-op 掉）', () => {
    expect(typeof taskQueueMiddleware).toBe('function');
    expect(typeof teamRuntimeMiddleware).toBe('function');
    expect(typeof taskHistoryMiddleware).toBe('function');
  });

  it('真中间件**原样穿过**兜底，不被替换掉', () => {
    // ⚠️ 这一条才是上一版守卫的**盲区**：它能看出「中间件是不是函数」，
    //   但看不出「兜底有没有把一个**真中间件**悄悄换成 no-op」。
    //   而后者正是 `resolveMw` 唯一会犯的错，所以必须直接钉住它。
    expect(resolveMiddleware(taskQueueMiddleware)).toBe(taskQueueMiddleware);
    expect(resolveMiddleware(teamRuntimeMiddleware)).toBe(teamRuntimeMiddleware);
    expect(resolveMiddleware(taskHistoryMiddleware)).toBe(taskHistoryMiddleware);
  });

  it('兜底分支确实拦得住非函数，但**必须留痕**（Δ101：不能无声无息）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const resolved = resolveMiddleware(undefined, 'taskQueueMiddleware');
      expect(typeof resolved).toBe('function');

      // 告警里必须带**中间件名字** —— 否则看到一条告警也不知道是谁没了
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('taskQueueMiddleware');
      // 文案必须是纯字符串，不能把原始值（可能是对象/凭证）直接塞进日志
      expect(warn.mock.calls[0]?.[0]).toBeTypeOf('string');

      // no-op 也得是个能安全 `next` 的合法中间件
      const seen: any[] = [];
      const fakeStore: any = { getState: () => ({}), dispatch: (a: any) => a };
      resolved(fakeStore)((a: any) => seen.push(a) as any)({ type: 'x' });
      expect(seen).toEqual([{ type: 'x' }]);
    } finally {
      warn.mockRestore();
    }
  });

  it('真中间件走过兜底时**不该有任何噪音**（否则告警会被当常态忽略）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      resolveMiddleware(taskQueueMiddleware, 'taskQueueMiddleware');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('真实 store 建起来了，且带着这些中间件所依赖的 slice', () => {
    // taskQueueMiddleware 读 taskQueue，teamRuntime 读 taskQueue 写 teamRuntime，
    // taskHistory 读 taskQueue 写 taskHistory —— 少任何一个 slice，
    // 中间件就会读到 undefined 然后什么都不做（同样是静默的）。
    const s: any = store.getState();
    expect(s.taskQueue).toBeDefined();
    expect(s.teamRuntime).toBeDefined();
    expect(s.taskHistory).toBeDefined();
  });
});
