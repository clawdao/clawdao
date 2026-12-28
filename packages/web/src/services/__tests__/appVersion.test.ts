/**
 * ⭐⭐⭐ **版本号读法 + 更新检查闸门**（v1.0.33 fix-28）。
 *
 * ## 用户实测的现象（2026-10-24）
 *
 * 点「关于」⇒ 弹窗里「当前版本」永远是 **0.0.0**、「最新版本」永远停在
 * 「获取中…」，而**检测更新从来没跑过**。
 *
 * ## 根因（三节，缺一不可）
 *
 * ① **版本号读的是 gateway，不是当前二进制**
 *    `get_app_version` 在 sidecar 里有实现 ⇒ 被登记进 `GATEWAY_HOSTED_COMMANDS`
 *    ⇒ 桌面端的 `invoke('get_app_version')` 走 **HTTP → gateway**。
 *    ⇒ 桌面端 mount 时 sidecar 往往**还没起来**（Rust 在 `setup()` 里 spawn）
 *    ⇒ fetch 连不上 ⇒ 抛错 ⇒ 旧代码 catch 之后**不重试、也不回退原生 IPC**。
 *
 * ② **哨兵值 `'0.0.0'` 被当成「真实版本号」**
 *    sidecar 的 `getAppVersion()` 读不到包根 `package.json` 时**返回 `'0.0.0'`**
 *    ⇒ 那是**失败**，不是版本 ⇒ 弹窗里显示「0.0.0」＝ 用户看到「没有版本信息」。
 *
 * ③ ⭐ **更新检查被那个哨兵值挡住了**
 *    `if (appVersion === '0.0.0') return;` ⇒ 版本号读不到 ⇒ **更新检查永远不触发**
 *    ⇒ 「最新版本」那一行永远停在「获取中…」。
 *
 * ## 本文件守住的三件事
 *
 * - `isUsableVersion()`：`'0.0.0'` / 非字符串 / 哨兵对象 **一律不算版本号**；
 * - `fetchAppVersion()`：桌面端**原生 IPC 优先**，失败才退回 gateway，两条都挂 ⇒
 *   返回 `null`（**不返回 `'0.0.0'`**）；
 * - App.tsx **不许**再用哨兵值当更新检查的闸门。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../tauri', () => ({
  invoke: vi.fn(),
  invokeNative: vi.fn(),
  isTauriMode: vi.fn(),
}));

import { invoke, invokeNative, isTauriMode } from '../tauri';
import {
  fetchAppVersion,
  getAppVersionOnce,
  isUsableVersion,
  resetAppVersionCache,
} from '../appVersion';

const mockInvoke = vi.mocked(invoke);
const mockInvokeNative = vi.mocked(invokeNative);
const mockIsTauriMode = vi.mocked(isTauriMode);

describe('⭐ isUsableVersion() —— 哨兵值一律不算版本号', () => {
  it('⭐⭐⭐ 拒绝 sidecar 的「读不到」兜底值 0.0.0', () => {
    // 根因 ②：sidecar 读不到包根 package.json 时返回 '0.0.0'（那是失败，不是版本）。
    expect(isUsableVersion('0.0.0')).toBe(false);
    expect(isUsableVersion(' 0.0.0 ')).toBe(false);
  });

  it('⭐⭐ 拒绝非字符串（哨兵对象 / undefined / 数字）', () => {
    expect(isUsableVersion({ webMode: true, available: false })).toBe(false);
    expect(isUsableVersion(undefined)).toBe(false);
    expect(isUsableVersion(null)).toBe(false);
    expect(isUsableVersion(123)).toBe(false);
  });

  it('⭐ 拒绝空串与不以数字开头的文本', () => {
    expect(isUsableVersion('')).toBe(false);
    expect(isUsableVersion('   ')).toBe(false);
    expect(isUsableVersion('unknown')).toBe(false);
    expect(isUsableVersion('Invalid token')).toBe(false);
  });

  it('✅ 接受真实版本号（含 rc 后缀）', () => {
    expect(isUsableVersion('1.0.33')).toBe(true);
    expect(isUsableVersion(' 1.0.33 ')).toBe(true);
    expect(isUsableVersion('1.0.33-rc1')).toBe(true);
    expect(isUsableVersion('1.0')).toBe(true);
  });
});

describe('⭐ fetchAppVersion() —— 原生 IPC 优先', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvokeNative.mockReset();
    mockIsTauriMode.mockReset();
  });

  it('⭐⭐⭐ 桌面端：原生 IPC（当前二进制的版本）**优先**，不碰 gateway', async () => {
    mockIsTauriMode.mockReturnValue(true);
    mockInvokeNative.mockResolvedValue('1.0.33');

    const result = await fetchAppVersion();

    expect(result.version).toBe('1.0.33');
    expect(result.source).toBe('native');
    expect(result.error).toBeNull();
    // ⭐ 关键：原生成功 ⇒ **一次 HTTP 都不该发**
    //   （HTTP 那条路会碰上「sidecar 还没起来」和「令牌不匹配」两个坑）
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('⭐⭐ 原生 IPC 失败 ⇒ 退回 gateway 那条路', async () => {
    mockIsTauriMode.mockReturnValue(true);
    mockInvokeNative.mockRejectedValue(new Error('IPC 不可用'));
    mockInvoke.mockResolvedValue('1.0.30');

    const result = await fetchAppVersion();

    expect(result.version).toBe('1.0.30');
    expect(result.source).toBe('gateway');
    expect(result.error).toBeNull();
  });

  it('⭐⭐ 原生返回 0.0.0 ⇒ 当失败 ⇒ 继续往下兜底', async () => {
    mockIsTauriMode.mockReturnValue(true);
    mockInvokeNative.mockResolvedValue('0.0.0');
    mockInvoke.mockResolvedValue('1.0.33');

    const result = await fetchAppVersion();

    expect(result.version).toBe('1.0.33');
    expect(result.source).toBe('gateway');
  });

  it('⭐⭐ 浏览器形态：只有 gateway 一条路（没有原生 IPC）', async () => {
    mockIsTauriMode.mockReturnValue(false);
    mockInvoke.mockResolvedValue('1.0.33');

    const result = await fetchAppVersion();

    expect(result.version).toBe('1.0.33');
    expect(result.source).toBe('gateway');
    expect(mockInvokeNative).not.toHaveBeenCalled();
  });

  it('⭐⭐⭐ 两条路都挂 ⇒ 返回 null（**绝不返回 0.0.0**）', async () => {
    mockIsTauriMode.mockReturnValue(true);
    mockInvokeNative.mockRejectedValue(new Error('IPC 不可用'));
    mockInvoke.mockRejectedValue(new Error('连不上 Agent 服务'));

    const result = await fetchAppVersion();

    expect(result.version).toBeNull();
    expect(result.source).toBeNull();
    expect(result.error).toBeTruthy();
  });
});

describe('⭐ getAppVersionOnce() —— 进程级缓存（v1.0.37）', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvokeNative.mockReset();
    mockIsTauriMode.mockReset();
    resetAppVersionCache();
  });

  it('⭐⭐⭐ 读到版本 ⇒ 缓存住 ⇒ 后续调用**不再发** IPC/HTTP', async () => {
    mockIsTauriMode.mockReturnValue(true);
    mockInvokeNative.mockResolvedValue('1.0.37');

    expect(await getAppVersionOnce()).toBe('1.0.37');
    expect(await getAppVersionOnce()).toBe('1.0.37');
    expect(await getAppVersionOnce()).toBe('1.0.37');

    // ⭐ 关键：N 张卡片只该打一次原生 IPC
    expect(mockInvokeNative).toHaveBeenCalledTimes(1);
  });

  it('⭐⭐ 读不到 ⇒ 返回 null，且**不缓存**（下次调用会重试）', async () => {
    mockIsTauriMode.mockReturnValue(false);
    mockInvoke.mockRejectedValue(new Error('连不上 Agent 服务'));

    expect(await getAppVersionOnce()).toBeNull();
    // ⭐ 失败不缓存 ⇒ 第二次会真的再试一次（别把一次偶发失败缓存成永久 null）
    expect(await getAppVersionOnce()).toBeNull();
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it('⭐⭐ 失败后成功 ⇒ 后续用缓存值', async () => {
    mockIsTauriMode.mockReturnValue(false);
    mockInvoke.mockRejectedValueOnce(new Error('连不上 Agent 服务'));

    expect(await getAppVersionOnce()).toBeNull();

    mockInvoke.mockResolvedValue('1.0.37');
    expect(await getAppVersionOnce()).toBe('1.0.37');
    // 成功后才缓存 ⇒ 第三次不再发请求
    expect(await getAppVersionOnce()).toBe('1.0.37');
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });
});
