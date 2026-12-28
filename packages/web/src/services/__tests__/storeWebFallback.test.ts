/**
 * services/store.ts —— **web 形态（isTauri=false）落盘**回归守卫。
 *
 * 现场（线上崩溃信号 E3 / fingerprint `E3-b91q52`，2026-12-17）：
 *   浏览器形态（`isTauri:false`，`localhost:5291`）里 `localStore.setItem()`
 *   → `Store.load('store.bin')` → `@tauri-apps/api/core` 的 `invoke()`
 *   → `window.__TAURI_INTERNALS__.invoke`（浏览器里没有这个对象）
 *   ⇒ `TypeError: Cannot read properties of undefined (reading 'invoke')`
 *   ⇒ 老代码 catch 后又 `throw` ⇒ 无人接 ⇒ `unhandledrejection`。
 *
 * 这里守住的不变式：
 *   ① **环境保真**：本测试环境里真 `plugin-store` 的 `Store.load` 确实会抛那条 TypeError
 *      （否则下面的用例证明不了什么）。
 *   ② ⭐ isTauri=false 时 `localStore` 回落 localStorage（**不碰 plugin-store**）：
 *      setItem 不 reject、能读回、能删。
 *   ③ ⭐ 落盘链路（`saveSettings` → `localStore.setItem`）在 web 形态下不抛。
 *   ④ 桌面形态（Tauri）仍然走 plugin-store（后端切换不许把桌面写盘弄丢）。
 *   ⑤ ⭐ 写盘失败**只降级**（console.error），**不外抛** —— 调用方多是
 *      fire-and-forget（`store/index.ts` 的设置调度器 `void saveSettings(state)`），
 *      抛出去就是一条 unhandledrejection（E3 崩溃信号）。
 *
 * ⚠️ 判据不靠「跑一遍看有没有报错」：unhandledrejection 在 vitest 里会直接判失败，
 *   所以「setItem resolve」+「console.error 被调用」就是它不再外抛的证据。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const FORCE_WEB = '__CLAWDAO_FORCE_WEB_MODE__';

function setForceWeb(on: boolean): void {
  const g = window as unknown as Record<string, unknown>;
  if (on) g[FORCE_WEB] = '1';
  else delete g[FORCE_WEB];
}

describe('web 形态（isTauri=false）：localStore 回落 localStorage，绝不抛', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    // 浏览器形态里没有它（Tauri webview 才会注入）。
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    setForceWeb(true);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    setForceWeb(false);
    errorSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('① 环境保真：真 plugin-store 的 Store.load 在这里确实抛 TypeError（就是 E3 那条）', async () => {
    const { Store } = await import('@tauri-apps/plugin-store');
    await expect(Store.load('store.bin')).rejects.toThrow(/invoke/);
  });

  it('② ⭐ 回归：setItem 不 reject，值落进 localStorage（带 store 命名空间前缀）', async () => {
    const { localStore, WEB_STORE_PREFIX } = await import('../store');

    await expect(localStore.setItem('app_settings', { theme: 'dark' })).resolves.toBeUndefined();

    const raw = window.localStorage.getItem(WEB_STORE_PREFIX + 'app_settings');
    expect(JSON.parse(raw as string)).toEqual({ theme: 'dark' });
    // 没走 plugin-store ⇒ 一条错误日志都不该有。
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('③ getItem 读回同一份数据；removeItem 删掉它', async () => {
    const { localStore, WEB_STORE_PREFIX } = await import('../store');

    await localStore.setItem('k', { n: 1 });
    await expect(localStore.getItem<{ n: number }>('k')).resolves.toEqual({ n: 1 });

    await expect(localStore.removeItem('k')).resolves.toBeUndefined();
    await expect(localStore.getItem('k')).resolves.toBeNull();
    expect(window.localStorage.getItem(WEB_STORE_PREFIX + 'k')).toBeNull();
  });

  it('④ ⭐ 整条落盘链路（saveSettings → localStore.setItem）在 web 形态下不抛', async () => {
    const { loadSettings, saveSettings } = await import('../settings');
    const { WEB_STORE_PREFIX } = await import('../store');

    const settings = await loadSettings(); // web 形态：盘上没数据 ⇒ 回默认值
    await expect(saveSettings(settings)).resolves.toBeUndefined();

    // 落盘后再看：真的写进了 localStorage（schemaVersion 是 saveSettings 补的）。
    const raw = window.localStorage.getItem(WEB_STORE_PREFIX + 'app_settings');
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw as string)).toHaveProperty('schemaVersion');
  });

  it('⑤ ⭐ web 形态压根不碰 plugin-store（后端切换按形态走）', async () => {
    const load = vi.fn(async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'invoke')");
    });
    vi.doMock('@tauri-apps/plugin-store', () => ({ Store: { load } }));

    const { localStore } = await import('../store');
    await expect(localStore.setItem('k', { a: 1 })).resolves.toBeUndefined();

    expect(load).not.toHaveBeenCalled();
    vi.doUnmock('@tauri-apps/plugin-store');
  });
});

describe('桌面形态（Tauri）：plugin-store 仍是唯一落盘通道，失败只降级', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-store');
    vi.restoreAllMocks();
  });

  it('⑥ 桌面形态仍然走 plugin-store，且写盘失败只 console.error（不 reject）', async () => {
    vi.resetModules();
    setForceWeb(false);

    const set = vi.fn(async () => {
      throw new Error('disk full');
    });
    const save = vi.fn(async () => {});
    const load = vi.fn(async () => ({
      get: vi.fn(async () => null),
      set,
      save,
      delete: vi.fn(async () => {}),
    }));
    vi.doMock('@tauri-apps/plugin-store', () => ({ Store: { load } }));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { localStore } = await import('../store');

    // ⭐ resolve（不是 reject）—— 否则 fire-and-forget 调用方会产出 unhandledrejection。
    await expect(localStore.setItem('k', { a: 1 })).resolves.toBeUndefined();

    expect(load).toHaveBeenCalledWith('store.bin'); // 桌面形态仍然走 plugin-store
    expect(set).toHaveBeenCalledWith('k', { a: 1 });
    expect(errorSpy).toHaveBeenCalledWith('Failed to set item in store:', expect.any(Error));
  });
});
