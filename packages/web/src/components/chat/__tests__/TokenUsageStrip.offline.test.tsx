/**
 * TokenUsageStrip —— plan 065 **G-9「断网演练」**。
 *
 * ── 为什么这个文件之前是 0 覆盖 ──────────────────────────────────────────
 * G-9 原文点名了它：「网关被限流 / 打爆时，客户端降级**不崩、不卡 UI**
 * （沿用 `TokenUsageStrip` 轮询式容错）」。而该组件此前**一条测试都没有** ——
 * 也就是说验收里点名的那个容错面，从未被验证过。
 *
 * ── 这里钉的四件事 ───────────────────────────────────────────────────────
 * 1. **轮询不抛**：`tick()` 既不 `await` 也不 `catch`。所以
 *    `fetchTokenUsage` **必须自己吞掉**网络异常，否则每 5 秒一个
 *    unhandled rejection —— 那不是「不崩」，那是把界面拖进不可预测状态。
 * 2. **断网不许清零**：这是本轮最容易做反的一处。`404`（会话文件没了）
 *    应当清零；**断网**（读不到）必须**保留**上次已知的数字。
 *    搞反的代价：用户在地铁里看着消耗一路归零，且**重新联网也不会长回来**
 *    （只有下一次成功轮询才写回）。
 * 3. **不卡 UI**：断网期间组件照常渲染、可点开压缩弹窗（不是白屏/冻结）。
 * 4. **网络恢复后自愈**：下一次成功轮询必须把数字写回来 —— 界面不能卡在断网态。
 *
 * 与 `tokenUsageBridge.test.ts` 的分工：那边测**桥接函数的契约**，
 * 这边测**组件在真实轮询下的表现**（含定时器推进与 unhandled rejection）。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const KEY = 'clawdao:ceo:offline-drill';

// ⭐ 桥接模块整个 mock 掉：本文件要控制的是**组件**在轮询失败时的表现，
//   桥接函数自己的契约由 tokenUsageBridge.test.ts 负责。
const mockFetchTokenUsage = vi.fn();
const mockManualCompactNow = vi.fn();
vi.mock('../../../services/bus/tokenUsageBridge', () => ({
  fetchTokenUsage: (...a: unknown[]) => mockFetchTokenUsage(...a),
  manualCompactNow: (...a: unknown[]) => mockManualCompactNow(...a),
}));

// useSessionContextWindow 会去打 sidecar，这里不关心
vi.mock('../../../hooks/useSessionContextWindow', () => ({
  useSessionContextWindow: () => undefined,
}));

import { TokenUsageStrip } from '../TokenUsageStrip';
import tokenUsageReducer, { setUsage } from '../../../store/slices/tokenUsage.slice';

const POLL_MS = 5000;

function makeStore(known?: number) {
  const store = configureStore({ reducer: { tokenUsage: tokenUsageReducer } });
  if (known != null) {
    store.dispatch(setUsage({ sessionKey: KEY, tokens: known, chars: known * 4, updatedAt: 'now' }));
  }
  return store;
}

const renderStrip = (store = makeStore()) =>
  render(
    <Provider store={store}>
      <TokenUsageStrip sessionKey={KEY} contextWindow={100000} pollMs={POLL_MS} />
    </Provider>,
  );

/** 推进 n 个轮询周期，让 setInterval 真正跑起来。 */
async function advanceTicks(n: number) {
  for (let i = 0; i < n; i += 1) {
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mockManualCompactNow.mockResolvedValue({ success: true, sessionKey: KEY, tokensBefore: 1, tokensAfter: 1 });
});

afterEach(() => { vi.useRealTimers(); });

describe('TokenUsageStrip —— 断网演练（G-9）', () => {
  it('ⓘ 挂载时会立刻轮询一次，不是等 5 秒才第一次', async () => {
    renderStrip();
    expect(mockFetchTokenUsage).toHaveBeenCalledWith(KEY);
  });

  it('断网：轮询连续失败也不崩、不卡，界面照常可用', async () => {
    // 模拟真实断网：桥接函数**返回 null**（它自己吞掉了异常）
    mockFetchTokenUsage.mockResolvedValue(null);
    const store = makeStore(4321);
    renderStrip(store);

    await advanceTicks(5); // 连续 5 次失败

    // ⭐ 不崩：组件还在
    expect(screen.getByText(/消耗/)).toBeInTheDocument();
    // ⭐ 不卡 UI：可点开（点得动 = 没有被冻结/白屏）。
    // ⚠️ 用 `确认压缩` 这个**无歧义**的串，不要用 /压缩/ —— pill 上本来就有
    //   「点击压缩」，用宽匹配会一次命中多个元素（第一版就这么栽了）。
    fireEvent.click(screen.getByText(/消耗/));
    expect(screen.getByText('确认压缩')).toBeInTheDocument();
    // 每次失败都不会把已知的消耗清零
    expect(store.getState().tokenUsage.bySession[KEY]?.tokens).toBe(4321);
  });

  it('断网：**下一次成功轮询必须自愈**（界面不能卡在断网态）', async () => {
    mockFetchTokenUsage.mockResolvedValue(null);
    const store = makeStore(100);
    renderStrip(store);

    await advanceTicks(3);
    expect(store.getState().tokenUsage.bySession[KEY]?.tokens).toBe(100);

    // 网络恢复
    mockFetchTokenUsage.mockImplementation(() => {
      store.dispatch(setUsage({ sessionKey: KEY, tokens: 8888, chars: 8888 * 4, updatedAt: 'now' }));
      return Promise.resolve(null);
    });
    await advanceTicks(1);

    expect(store.getState().tokenUsage.bySession[KEY]?.tokens).toBe(8888);
    expect(screen.getByText(/8\.9k|8888/)).toBeInTheDocument();
  });

  it('卸载后不再轮询，且**不留下任何定时器**', async () => {
    mockFetchTokenUsage.mockResolvedValue(null);
    const view = renderStrip();
    await advanceTicks(2);
    const callsBefore = mockFetchTokenUsage.mock.calls.length;

    view.unmount();
    await act(async () => { vi.advanceTimersByTime(POLL_MS * 5); });

    // ⚠️ 卸载后定时器必须被清掉：否则反复切换会话会越堆越多，
    //   在真实场景里就是「越用越卡」（AGENTS.md 运行稳定性硬约束）。
    expect(mockFetchTokenUsage.mock.calls.length).toBe(callsBefore);

    // ⭐ 上一条**单独**不够：组件里还有 `cancelled` 标志兜着，
    //   所以即使 `clearInterval` 被删掉，「不再发请求」照样成立 ——
    //   也就是说那条断言**看不见**挂着的定时器（实测：删掉 clearInterval
    //   后本文件 4 条全绿）。只有直接数定时器才看得见。
    //   挂着的 interval 每次触发都空转，长期会随会话切换线性堆积。
    expect(vi.getTimerCount()).toBe(0);
  });
});
