/**
 * 桌面登录回调 · **失败不拉黑 state**（2026-10-16）。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * `DesktopAuthCallbackHandler.tsx` 原来在任何校验**之前**就把回调 key 记进
 * 跨重启持久化的去重集合并立刻 return：
 *
 *     processed.add(key);            // ← 失败也记
 *     void saveProcessedUrls(processed);
 *     if (!consumeDesktopLoginState(state)) { showToast(…); return; }
 *
 * ⛔ 等价于「**任何一次尝试都会永久拉黑这个 state**」。于是：
 *   1. 用户点「取消」或页面出岔子 → 一次失败的尝试；
 *   2. 刷新网页重试 → 桌面端第一行 `processed.has(key)` 命中 →
 *      **静默 return**：不弹 toast、不调用登录、浏览器那边永远停在
 *      「正在唤起桌面端…」。
 *   用户看到的现象就是「我确认了，客户端就是登不上」，而且**没有任何错误提示**
 *   可以拿来排查 —— 静默丢弃比报错更难查。
 *
 * ── 这组测试守的是什么 ────────────────────────────────────────────────────
 *   ① 失败的尝试**不许**把 state 拉黑（否则重试永远无效）；
 *   ② 真正成功的处理**仍然**要去重（否则 macOS 冷启动重放会二次落盘）。
 *   两条一起守，才能证明修复没有把去重能力顺手删掉。
 *
 * ── 为什么用行为测试而不是静态守卫 ────────────────────────────────────────
 *   同目录的 `authCallbackLogRedaction.test.ts` 用静态守卫，是因为它要守的
 *   是「哪几个字段被交给 logger」——纯文本可判定。这里要守的是**顺序带来的
 *   运行结果**（失败后还能不能重试），文本顺序守卫只能证明代码长什么样，
 *   证明不了它跑起来是这个行为。真跑一遍只需要伪造 Tauri 的 listen，
 *   被测的是本组件真实的 handlePayload 路径。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';

// vi.mock 会被提升到 import 之前，所以共享状态必须用 vi.hoisted 建立。
const h = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  store: new Map<string, unknown>(),
  loginCalls: [] as Array<{ token: string; state: string }>,
  toasts: [] as Array<{ message: string; kind: string }>,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, cb: (event: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => {
      h.listeners.delete(name);
    });
  },
}));

vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: () => Promise.resolve(null),
}));

vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: async (key: string) => h.store.get(key),
    setItem: async (key: string, value: unknown) => {
      h.store.set(key, value);
    },
  },
}));

// ACK 上报是**独立模块**：这里 mock 掉，就能断言「客户端在每条出口都回报了」，
// 而不必真的去请求 ddn-hub。
vi.mock('../../../services/desktopAuthAck', () => ({
  ackDesktopLogin: vi.fn().mockResolvedValue(true),
}));

const loginViaCallbackMock = vi.hoisted(() =>
  vi.fn(async (arg: { token: string; state: string }) => {
    // 记录调用由下面的包装完成（hoisted 里不能引用 h）
    return { displayName: 'e2e-user', authenticated: true, __arg: arg };
  }),
);

vi.mock('../../../services/accountBridge', () => ({
  accountBridgeService: {
    loginViaCallback: async (arg: { token: string; state: string }) => {
      h.loginCalls.push(arg);
      return loginViaCallbackMock(arg);
    },
  },
}));

import DesktopAuthCallbackHandler from '../DesktopAuthCallbackHandler';
import { saveDesktopLoginState } from '../../../services/desktopLoginState';
import { ackDesktopLogin } from '../../../services/desktopAuthAck';

const LOOPBACK_EVENT = 'desktop-auth://callback';

/** 挂载并等到 Tauri listener 真正注册好（组件里是 loadProcessedUrls().finally(...)）。 */
async function mountHandler() {
  render(
    <DesktopAuthCallbackHandler onLoggedIn={() => {}} onCloseLoginModal={() => {}} />,
  );
  await waitFor(() => expect(h.listeners.has(LOOPBACK_EVENT)).toBe(true));
}

/** 模拟 Rust `auth_loopback.rs` 收到 POST 后 emit 的事件。 */
function deliverByLoopback(state: string, token = 'jwt-test-token') {
  const cb = h.listeners.get(LOOPBACK_EVENT);
  if (!cb) throw new Error('loopback listener 还没注册');
  cb({ payload: { state, token } });
}

describe('桌面登录回调 · 失败不拉黑 state', () => {
  beforeEach(() => {
    h.listeners.clear();
    h.store.clear();
    h.loginCalls.length = 0;
    h.toasts.length = 0;
    window.sessionStorage.clear();
    window.addEventListener('app:showToast', (e) => {
      h.toasts.push((e as CustomEvent).detail);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('① state 校验失败后，同一个 state 再次投递**仍然能登录**（修好的核心）', async () => {
    await mountHandler();

    // 第一次：桌面端没有 pending state（用户早先已经消费过 / 过期）。
    // 修复前，这里失败也会把 key 写进持久化集合。
    deliverByLoopback('state-abc');
    await waitFor(() => expect(h.toasts.length).toBeGreaterThan(0));
    expect(h.loginCalls).toHaveLength(0);
    expect(h.toasts[0].message).toMatch(/过期|不匹配/);

    // 第二次：用户重新发起登录，同一个 state 现在有了 pending state。
    // ⭐ 修复前会被 `processed.has(key)` 静默吞掉，永远登不上。
    saveDesktopLoginState('state-abc');
    deliverByLoopback('state-abc');

    await waitFor(() => expect(h.loginCalls).toHaveLength(1));
    expect(h.loginCalls[0]).toMatchObject({ token: 'jwt-test-token', state: 'state-abc' });
  });

  it('② 真正成功处理过的仍然去重（重放不再二次落盘）', async () => {
    await mountHandler();

    saveDesktopLoginState('state-xyz');
    deliverByLoopback('state-xyz');
    await waitFor(() => expect(h.loginCalls).toHaveLength(1));

    // macOS 冷启动会把上次的 URL 重新塞回来（getCurrent），这里直接模拟
    // 「同样的回调再来一次，且 pending state 又出现了」这种最坏情况：
    // 没有去重集合的话就会登录两次。
    saveDesktopLoginState('state-xyz');
    deliverByLoopback('state-xyz');

    await new Promise((r) => setTimeout(r, 50));
    expect(h.loginCalls).toHaveLength(1);
  });

  // ── 闭环的客户端这一半：结果必须回报给网页 ────────────────────────────────
  //   网页只知道自己把 token 投出去了；「成没成」只有本进程知道。不回报，
  //   网页就只能靠超时猜，用户看到的仍然是「点了确认，什么都没发生」。
  it('④ 登录成功 → 回报 ok', async () => {
    await mountHandler();
    saveDesktopLoginState('state-ack-ok');
    deliverByLoopback('state-ack-ok');

    await waitFor(() => expect(h.loginCalls).toHaveLength(1));
    expect(ackDesktopLogin).toHaveBeenCalledWith({ state: 'state-ack-ok', ok: true });
  });

  it('⑤ state 校验失败 / 登录抛错 → 回报 failed 并带上原因', async () => {
    await mountHandler();

    // (a) state 校验失败
    deliverByLoopback('state-ack-bad');
    await waitFor(() => expect(h.toasts.length).toBeGreaterThan(0));
    expect(ackDesktopLogin).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'state-ack-bad', ok: false }),
    );

    // (b) state 过了但 loginViaCallback 抛错 —— 原因要能原样显示给网页
    h.loginCalls.length = 0;
    vi.mocked(ackDesktopLogin).mockClear();
    vi.mocked(loginViaCallbackMock).mockRejectedValueOnce(new Error('令牌已被吊销'));
    saveDesktopLoginState('state-ack-throw');
    deliverByLoopback('state-ack-throw');

    await waitFor(() =>
      expect(ackDesktopLogin).toHaveBeenCalledWith(
        expect.objectContaining({
          state: 'state-ack-throw',
          ok: false,
          message: expect.stringContaining('令牌已被吊销'),
        }),
      ),
    );
  });

  it('③ 失败的尝试不应该被写进持久化去重集合', async () => {
    await mountHandler();

    deliverByLoopback('state-fail');
    await waitFor(() => expect(h.toasts.length).toBeGreaterThan(0));

    const stored = h.store.get('clawdao:desktop-auth-processed-urls');
    expect(stored ?? []).not.toContain('loopback:state-fail');
  });
});
