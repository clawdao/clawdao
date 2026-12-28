/**
 * keepAwakeSync 测试（v1.0.39 / plan 189）——「任务运行时防止系统休眠」同步通道。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readKeepAwakeSetting, startKeepAwakeSync, syncKeepAwakeToSidecar } from '../keepAwakeSync';
import * as sidecarPost from '../sidecarPost';

const postSpy = vi.spyOn(sidecarPost, 'postSidecarJson');

function fakeStore(settings: unknown) {
  const state = { settings: { settings } };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    setState: (next: unknown) => {
      state.settings.settings = next;
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

beforeEach(() => {
  postSpy.mockReset();
  postSpy.mockResolvedValue({ ok: true, status: 200 });
});

describe('readKeepAwakeSetting', () => {
  it('旧数据没有该字段 ⇒ 关闭', () => {
    expect(readKeepAwakeSetting(undefined)).toBe(false);
    expect(readKeepAwakeSetting({ taskExecution: { maxParallel: 3, timeoutSecs: 600 } })).toBe(false);
  });
  it('显式打开 ⇒ 打开', () => {
    expect(readKeepAwakeSetting({ taskExecution: { preventSleep: true } })).toBe(true);
  });
});

describe('syncKeepAwakeToSidecar', () => {
  it('把开关值 POST 给 sidecar 的固定端点', async () => {
    expect(await syncKeepAwakeToSidecar(true)).toBe(true);
    expect(postSpy).toHaveBeenCalledWith('/api/runtime/keep-awake', { enabled: true });
  });
  it('sidecar 返回失败 / 抛错 ⇒ 返回 false，不向外抛', async () => {
    postSpy.mockResolvedValue({ ok: false, status: 500 });
    expect(await syncKeepAwakeToSidecar(false)).toBe(false);
    postSpy.mockRejectedValue(new Error('ipc down'));
    expect(await syncKeepAwakeToSidecar(false)).toBe(false);
  });
});

describe('startKeepAwakeSync', () => {
  it('启动时同步一次；之后只在开关变化时同步', async () => {
    const store = fakeStore({ taskExecution: { preventSleep: false } });
    startKeepAwakeSync(store as never);
    await Promise.resolve();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenLastCalledWith('/api/runtime/keep-awake', { enabled: false });

    // 其它设置变化（开关没变）⇒ 不同步。
    store.setState({ taskExecution: { preventSleep: false, maxParallel: 6 } });
    expect(postSpy).toHaveBeenCalledTimes(1);

    store.setState({ taskExecution: { preventSleep: true, maxParallel: 6 } });
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(postSpy).toHaveBeenLastCalledWith('/api/runtime/keep-awake', { enabled: true });
  });
});
