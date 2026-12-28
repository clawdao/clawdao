/**
 * chatSessionPersistence.test.ts — v1.0.33 / fix-35 守卫
 *
 * 这条测试钉的是**卡死的根因**，不是某个 UI 细节：
 *
 * 现场（2026-10-27 安装版）：localStorage 里 `clawdao.chatSession.sessions.v1`
 * 有 3,599,202 字节，而老代码「只要任一会话有 execSteps ⇒ 每次 dispatch 立即
 * 同步写整包」⇒ 一个 CEO 回合的几十上百个 action 把主线程占满
 * ⇒ 「发消息就卡死、点按钮长时间无响应」。
 *
 * 三条契约：
 *   G1 切片引用未变 ⇒ **零写盘**（CEO 回合只动 ceoChat，不动 chatSession）；
 *   G2 真有变化 ⇒ 300 ms 窗口内**合并成一次**写；
 *   G3 flush（pagehide / beforeunload / 页面隐藏）⇒ 立即写，不丢 execSteps。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { createChatSessionPersistScheduler } from '../chatSessionPersistence';

interface FakeSlice {
  sessions: Record<string, { meta: { execSteps: unknown[] } }>;
}

function makeScheduler() {
  let state: FakeSlice = { sessions: {} };
  const persist = vi.fn((s: FakeSlice) => void s);
  const scheduler = createChatSessionPersistScheduler<FakeSlice>({
    getState: () => state,
    persist,
    debounceMs: 300,
  });
  return {
    scheduler,
    persist,
    /** 模拟一次「真的改了 chatSession」的 dispatch（Immer 会换对象引用）。 */
    mutate(patch: Partial<FakeSlice> = {}) {
      state = { ...state, ...patch };
    },
    /** 模拟一次「没动 chatSession」的 dispatch（切片引用不变）。 */
    untouched() {
      /* no-op: state stays the same reference */
    },
  };
}

describe('chatSession 持久化调度器（fix-35）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('G1 切片引用未变 ⇒ 50 次 dispatch 零写盘（CEO 回合的形态）', () => {
    const h = makeScheduler();
    // 第一次 notify 会排一次（首帧没有基线），先让它落盘。
    h.scheduler.notify();
    vi.advanceTimersByTime(300);
    expect(h.persist).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 50; i++) h.scheduler.notify();
    vi.advanceTimersByTime(5_000);

    expect(h.persist).toHaveBeenCalledTimes(1);
    expect(h.scheduler.stats().skipped).toBe(50);
  });

  it('G2 有变化时 300ms 尾部防抖 —— 20 次变更只写一次，且写的是最后状态', () => {
    const h = makeScheduler();
    for (let i = 0; i < 20; i++) {
      h.mutate({ sessions: { [`s${i}`]: { meta: { execSteps: [i] } } } });
      h.scheduler.notify();
      vi.advanceTimersByTime(50); // 间隔 < 300ms ⇒ 每次都在重置窗口
    }
    expect(h.persist).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(h.persist).toHaveBeenCalledTimes(1);
    const written = h.persist.mock.calls[0][0];
    expect(Object.keys(written.sessions)).toEqual(['s19']);
  });

  it('G3 flush 立即写掉挂起的变更（pagehide / beforeunload 路径）', () => {
    const h = makeScheduler();
    h.scheduler.notify();
    vi.advanceTimersByTime(300);
    h.persist.mockClear();

    h.mutate({ sessions: { s1: { meta: { execSteps: [1] } } } });
    h.scheduler.notify();
    // 窗口还没到就 flush —— 模拟用户按 Cmd+R。
    h.scheduler.flush();

    expect(h.persist).toHaveBeenCalledTimes(1);
    // flush 过之后定时器不能再补写一次（否则就是双写）。
    vi.advanceTimersByTime(1_000);
    expect(h.persist).toHaveBeenCalledTimes(1);
  });

  it('没有挂起变更时 flush 是 no-op（避免每次切后台都白写一次）', () => {
    const h = makeScheduler();
    h.scheduler.flush();
    expect(h.persist).not.toHaveBeenCalled();
  });

  it('dispose 之后不再排期，也不会写盘', () => {
    const h = makeScheduler();
    h.scheduler.dispose();
    h.mutate({ sessions: { s1: { meta: { execSteps: [1] } } } });
    h.scheduler.notify();
    vi.advanceTimersByTime(5_000);
    expect(h.persist).not.toHaveBeenCalled();
  });
});
