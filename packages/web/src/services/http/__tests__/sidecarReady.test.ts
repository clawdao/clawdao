/**
 * `sidecarReady` —— **sidecar 就绪闸门**的行为守卫（v1.0.34 / plan 119）。
 *
 * ## 为什么要有这条
 *
 * 闸门是「启动竞态」的**唯一**防线（用户实测 2026-11-13：冷启动时一串
 * `/api/tauri/*` 全部 `ERR_CONNECTION_REFUSED`）。
 * ⇒ 闸门本身的判据必须**被量**：它「什么时候等」「什么时候立刻失败」
 * 「什么时候放行」这三条**语义**都要钉住。
 *
 * ⭐ 三条语义（与用户可见的行为一一对应）：
 *
 * | 探针结果 | 闸门行为 | 用户看到 |
 * |---|---|---|
 * | `running` | 立刻放行 | 正常 |
 * | `starting` | **等**（到窗口上限） | 「正在启动…」而不是一堆红字 |
 * | `error` | **立刻失败** + Rust 写的真因 | 「本地服务起不来：端口被占」 |
 * | 问不到（浏览器 / 老桌面端 / 测试） | **放行** | 由请求自己报错，不拦人 |
 *
 * @module services/http/__tests__/sidecarReady
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  ensureSidecarReady,
  getLocalServiceStatus,
  invalidateSidecarReady,
} from '../sidecarReady';

/** 装一个假的原生出口（`window.__TAURI_INTERNALS__.invoke`）。 */
function installNative(statuses: Array<Record<string, unknown>>): { calls: number } {
  const state = { calls: 0 };
  const invoke = vi.fn(async () => {
    const next = statuses[Math.min(state.calls, statuses.length - 1)];
    state.calls += 1;
    return next;
  });
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke,
  };
  return state;
}

function removeNative(): void {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

beforeEach(() => {
  invalidateSidecarReady();
});

afterEach(() => {
  removeNative();
  vi.useRealTimers();
});

describe('sidecarReady —— 就绪闸门', () => {
  it('① ⭐ 探到 running ⇒ 立刻放行', async () => {
    installNative([{ status: 'running', port: 5291 }]);
    const res = await ensureSidecarReady();
    expect(res).toEqual({ ready: true });
  });

  it('② ⭐ 探到 error ⇒ **立刻**失败，并带上 Rust 写的真因', async () => {
    installNative([
      { status: 'error', error: 'port 18791 held by foreign process; refusing to adopt' },
    ]);
    const res = await ensureSidecarReady();
    expect(res.ready).toBe(false);
    expect(res.reason).toContain('held by foreign process');
  });

  it('③ ⭐ starting ⇒ **等**到 running 再放行（这正是启动竞态的窗口）', async () => {
    installNative([
      { status: 'starting' },
      { status: 'starting' },
      { status: 'running' },
    ]);
    const res = await ensureSidecarReady();
    expect(res).toEqual({ ready: true });
  });

  it('④ ⭐ 问不到状态（浏览器形态 / 老桌面端）⇒ **放行**，不拦请求', async () => {
    removeNative();
    const res = await ensureSidecarReady();
    expect(res).toEqual({ ready: true });
  });

  it('⑤ ⭐ 闸门是**共享**的 ⇒ 并发的多个调用只探一次', async () => {
    const native = installNative([{ status: 'running' }]);
    await Promise.all([ensureSidecarReady(), ensureSidecarReady(), ensureSidecarReady()]);
    expect(native.calls).toBe(1);
  });

  it('⑥ ⭐ 作废后要**重新探**（sidecar 掉了不能拿着一份过期的「就绪」）', async () => {
    const native = installNative([{ status: 'running' }]);
    await ensureSidecarReady();
    expect(native.calls).toBe(1);

    invalidateSidecarReady();
    await ensureSidecarReady();
    expect(native.calls).toBe(2);
  });

  it('⑦ ⭐ 原生探针答不出形状时返回 null（而不是半个对象）', async () => {
    installNative([{ notAStatus: true }]);
    expect(await getLocalServiceStatus()).toBeNull();
  });
});
