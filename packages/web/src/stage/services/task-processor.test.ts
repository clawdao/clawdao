import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — these must be before the imports that use them
// ---------------------------------------------------------------------------

const dispatchMock = vi.hoisted(() => vi.fn());

vi.mock('../../store', () => ({
  store: { dispatch: dispatchMock },
}));

// The task-processor imports processNextTask from the slice, which in turn
// imports agentRuntime and ceoChat. Provide minimal mocks so the module graph
// can load without side effects.
vi.mock('../../services/piRuntimeManager', () => ({
  agentRuntime: { execute: vi.fn() },
}));

vi.mock('../../store/slices/ceoChat.slice', () => ({
  addCeoMessage: vi.fn((content: string) => ({
    type: 'ceoChat/addCeoMessage',
    payload: { id: 'mock', role: 'ceo', content, createdAt: new Date().toISOString() },
  })),
}));

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

/**
 * ⚠️ Δ91：**必须**每个用例都拿一份**全新的模块实例**。
 *
 * 旧的写法是 `afterEach(() => stopTaskProcessor())` 来清状态 ——
 * 但 v1.0.34 之后 `stopTaskProcessor` 已经是一个 **@deprecated 的空壳**
 * （见被测文件里的注释），它什么都不做。
 * 而 `ensureTaskProcessorStarted` 是**只启动、不停止**的单例：
 * 一旦 `processorInterval` 非空，后续调用全部 no-op，**没有任何办法能停掉它**。
 *
 * ⇒ 旧测试的 `vi.getTimerCount()` 断言全部失效，
 *   而且用例之间会互相污染（上一条留下的 interval 一直活着）。
 *   唯一干净的隔离手段是 `vi.resetModules()` + 动态 import。
 */
async function freshProcessor() {
  vi.resetModules();
  return await import('./task-processor');
}

describe('taskProcessor（v1.0.34 之后的 App 级轮询契约）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // ⚠️ 必须清掉**上一个用例残留的 interval**：模块没有 stop 能力，
    //   而 `vi.useFakeTimers()` 不会替我们丢弃上一轮排好的回调。
    //   不清的话 `dispatchMock` 会收到**别的用例的 tick**（实测：期望 1 次、实到 4 次）。
    vi.clearAllTimers();
    dispatchMock.mockReset();
  });

  it('默认间隔 5000ms：每 tick 派发一次 thunk，且 5000ms 之前不动', async () => {
    const { ensureTaskProcessorStarted } = await freshProcessor();

    ensureTaskProcessorStarted();

    vi.advanceTimersByTime(4999);
    expect(dispatchMock, '还没到 5s 就不该有 tick').toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(1);
    expect(dispatchMock, '到 5s 该有一次 tick').toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5000);
    expect(dispatchMock, '到 10s 该有第二次 tick').toHaveBeenCalledTimes(2);
  });

  it('接受自定义间隔（App.tsx 实际传的是 3000）', async () => {
    const { ensureTaskProcessorStarted } = await freshProcessor();

    // ⚠️ 这个 3000 就是 App.tsx 里 `ensureTaskProcessorStarted(3000)` 那个值。
    //   旧测试的名字写着「5000ms（**not 3000**）」—— 那是**函数默认值**，
    //   而唯一的生产调用点早就改成 3000 了。
    //   两条不同的东西各验各的：这里验「传什么就用什么」。
    ensureTaskProcessorStarted(3000);

    vi.advanceTimersByTime(2999);
    expect(dispatchMock).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(dispatchMock).toHaveBeenCalledTimes(1);
  });

  it('派发的是 thunk（函数），不是普通 action', async () => {
    const { ensureTaskProcessorStarted } = await freshProcessor();

    ensureTaskProcessorStarted(1000);
    vi.advanceTimersByTime(1000);

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const callArg = dispatchMock.mock.calls[0][0];
    // createAsyncThunk 产出的是「返回 promise 的 thunk」⇒ 运行时是个函数
    expect(typeof callArg).toBe('function');
  });

  it('幂等：已经在跑时再调一次**不会**新建 interval', async () => {
    const { ensureTaskProcessorStarted } = await freshProcessor();

    ensureTaskProcessorStarted(1000);
    ensureTaskProcessorStarted(1000);
    ensureTaskProcessorStarted(5000);

    // ⚠️ 这里**故意不去数计时器**（Δ91 实测踩过两次）：
    //   `vi.getTimerCount()` 在本环境里不稳定 —— 起点就是 5（测试环境自带的），
    //   而 `advanceTimersByTime` 还会让无关的**一次性**计时器消失，计数会自己往下掉。
    //   所以断言一律用**可观测行为**：一个 tick 只该派发一次。
    //   叠加了 interval 的症状恰好就是「一个 tick 派发两次」→ 任务跑重。
    vi.advanceTimersByTime(1000);
    expect(dispatchMock, '1000ms 只该有一次 tick —— 叠加 interval 会变成 2 次')
      .toHaveBeenCalledTimes(1);
  });

  it('isTaskProcessorRunning 反映真实状态', async () => {
    const { ensureTaskProcessorStarted, isTaskProcessorRunning } = await freshProcessor();

    expect(isTaskProcessorRunning(), '还没启动时必须是 false').toBe(false);
    ensureTaskProcessorStarted();
    expect(isTaskProcessorRunning()).toBe(true);
  });

  it('⚠️ 破坏点：派发抛错**不得**把 interval 弄死（否则一次抖动就永久停摆）', async () => {
    const { ensureTaskProcessorStarted } = await freshProcessor();
    dispatchMock.mockRejectedValueOnce(new Error('Thunk error'));

    ensureTaskProcessorStarted(1000);
    vi.advanceTimersByTime(1000);

    // 第一个 tick 抛了。下面这条才是「循环还活着」的判据 ——
    // **不看计时器计数**（环境里计数不稳定，见上面注释），看**下一个 tick 有没有来**。
    vi.advanceTimersByTime(1000);
    expect(dispatchMock, '抛过一次之后轮询必须继续').toHaveBeenCalledTimes(2);
  });

  it('⚠️ 破坏点：弃用壳 `startTaskProcessor` 必须是 **no-op**', async () => {
    const { startTaskProcessor, isTaskProcessorRunning } = await freshProcessor();

    // v1.0.34 把轮询从「视图级」搬到「App 级」。旧壳若还启动循环，
    // 那些还没迁走的调用点就会把**视图级**循环复活 —— 而那正是这次重构要消除的 bug
    // （注释里写明：任务在非 stage 视图触发时永远停在 pending）。
    startTaskProcessor(1000);
    vi.advanceTimersByTime(5000);

    expect(isTaskProcessorRunning(), '弃用壳不得启动循环').toBe(false);
    expect(dispatchMock, '弃用壳不得派发').toHaveBeenCalledTimes(0);
  });

  it('弃用壳 `stopTaskProcessor` 是 no-op，且不会误杀正在跑的循环', async () => {
    const { ensureTaskProcessorStarted, stopTaskProcessor, isTaskProcessorRunning } =
      await freshProcessor();

    // ⚠️ 这条同时钉住一个**设计事实**：模块**没有**停止循环的能力。
    //   旧测试靠 `afterEach(stopTaskProcessor)` 清状态，所以它一直「看起来有」；
    //   实际上它早就什么都不做了 —— 这就是旧测试用例间互相污染的根源。
    ensureTaskProcessorStarted(1000);
    expect(isTaskProcessorRunning()).toBe(true);

    stopTaskProcessor();
    stopTaskProcessor();

    expect(isTaskProcessorRunning(), 'stop 是 no-op，循环该继续跑').toBe(true);
    vi.advanceTimersByTime(1000);
    expect(dispatchMock, '循环必须还在派发').toHaveBeenCalledTimes(1);
  });
});
