/**
 * store/settingsPersistence.ts 的单测（v1.0.37 / plan 150）。
 *
 * 守的是「系统设置**统一落盘**」这条机制本身：
 *   ① 脏检查：设置对象没变 ⇒ 一次序列化都不做；
 *   ② 防抖：连改 N 次 ⇒ **只落盘 1 次**（不能每敲一键就重写整个 store.bin）；
 *   ③ 落的是**合并后的整体**（不是 action payload）⇒ 两个字段的改动要同时在；
 *   ④ flush：不等防抖窗口，立刻落盘（改完马上关窗也不丢）；
 *   ⑤ 多窗口守卫：浮窗（`/overlay`）不落盘（它是独立 store 的旧快照）。
 *
 * ⚠️ **量具纪律**（AGENTS.md）：防抖判据**不许**依赖「两次调用恰好跨过毫秒边界」。
 *   ⇒ 这里**注入假的定时器**（自己造时间差），不靠真实时钟。
 */
import { describe, expect, it, vi } from 'vitest';

import {
  SETTINGS_PERSIST_DEBOUNCE_MS,
  createSettingsPersistScheduler,
  isSettingsWriterWindow,
} from '../settingsPersistence';

/** 可控的假定时器：只有显式 `tick()` 才推进时间。 */
function createFakeTimers() {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeoutFn: (fn: () => void, _ms: number) => {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    clearTimeoutFn: (handle: unknown) => {
      pending.delete(handle as number);
    },
    /** 推进时间：把当前挂着的定时器全部跑掉。 */
    tick: () => {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, fn] of entries) fn();
    },
    pendingCount: () => pending.size,
  };
}

interface FakeSettings {
  voice?: { sttProvider?: string };
  permissions?: { allowPlugins?: string };
  theme?: string;
}

describe('settingsPersistence —— 统一落盘调度器', () => {
  it('① 脏检查：设置对象引用未变 ⇒ 不重复排期（只写一次）', () => {
    const timers = createFakeTimers();
    const persist = vi.fn();
    const state: FakeSettings = { theme: 'dark' };
    const scheduler = createSettingsPersistScheduler<FakeSettings>({
      getState: () => state,
      persist,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });

    // 第一次：建立基线（还没有可比的对象 ⇒ 必然排期）。
    scheduler.notify();
    // 之后两次：引用未变 ⇒ 跳过。
    scheduler.notify();
    scheduler.notify();
    expect(scheduler.stats().skipped).toBe(2);
    expect(timers.pendingCount()).toBe(1);

    timers.tick();
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('② ⭐ 连改 N 次 ⇒ 只落盘 1 次（防抖）', () => {
    const timers = createFakeTimers();
    const persist = vi.fn();
    let state: FakeSettings = { theme: 'dark' };
    const scheduler = createSettingsPersistScheduler<FakeSettings>({
      getState: () => state,
      persist,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });

    // 模拟「逐字输入」：每次改都换一个对象引用。
    for (const t of ['d', 'da', 'dar', 'dark']) {
      state = { ...state, theme: t };
      scheduler.notify();
    }
    // ⭐ 防抖窗口内还没写 ⇒ 0 次。
    expect(persist).not.toHaveBeenCalled();
    expect(timers.pendingCount()).toBe(1); // 反复排期但只有 1 个定时器

    timers.tick();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(scheduler.stats().writes).toBe(1);
  });

  it('③ ⭐⭐ 落的是**合并后的整体**：两个字段的改动要同时在', () => {
    const timers = createFakeTimers();
    const persisted: FakeSettings[] = [];
    let state: FakeSettings = {};
    const scheduler = createSettingsPersistScheduler<FakeSettings>({
      getState: () => state,
      persist: (s) => persisted.push(s),
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });

    state = { ...state, voice: { sttProvider: 'funasr-local' } };
    scheduler.notify();
    state = { ...state, permissions: { allowPlugins: 'x' } };
    scheduler.notify();
    timers.tick();

    expect(persisted).toHaveLength(1);
    // ⇒ 证明落的是 getState() 的合并态，**不是**某一次 action 的 payload。
    expect(persisted[0].voice?.sttProvider).toBe('funasr-local');
    expect(persisted[0].permissions?.allowPlugins).toBe('x');
  });

  it('④ ⭐ flush：不等防抖窗口，立刻落盘（改完马上关窗也不丢）', () => {
    const timers = createFakeTimers();
    const persist = vi.fn();
    const state: FakeSettings = { theme: 'dark' };
    const scheduler = createSettingsPersistScheduler<FakeSettings>({
      getState: () => state,
      persist,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });

    scheduler.notify();
    expect(persist).not.toHaveBeenCalled();
    scheduler.flush();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(state);
    // flush 后不该再留一个定时器（否则会重复写）。
    expect(timers.pendingCount()).toBe(0);
  });

  it('⑤ 设置还没加载完（state 为 undefined）⇒ 不落盘', () => {
    const timers = createFakeTimers();
    const persist = vi.fn();
    const scheduler = createSettingsPersistScheduler<FakeSettings | undefined>({
      getState: () => undefined,
      persist,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });
    scheduler.notify();
    timers.tick();
    expect(persist).not.toHaveBeenCalled();
  });

  it('⑥ onSaved 回调在落盘后被调用（「已保存」提示用）', () => {
    const timers = createFakeTimers();
    const onSaved = vi.fn();
    const state: FakeSettings = { theme: 'dark' };
    const scheduler = createSettingsPersistScheduler<FakeSettings>({
      getState: () => state,
      persist: () => {},
      onSaved,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    });
    scheduler.notify();
    timers.tick();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(state);
  });

  it('⑦ 默认防抖窗口与聊天会话落盘一致', () => {
    expect(SETTINGS_PERSIST_DEBOUNCE_MS).toBe(300);
  });
});

describe('多窗口守卫', () => {
  it('⑧ ⭐ 浮窗（/overlay）不落盘 —— 它是独立 webview ⇒ 独立 store 的旧快照', () => {
    expect(isSettingsWriterWindow('/overlay')).toBe(false);
  });

  it('⑨ 主窗口落盘', () => {
    expect(isSettingsWriterWindow('/')).toBe(true);
    expect(isSettingsWriterWindow('/stage')).toBe(true);
  });
});
