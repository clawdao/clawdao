/**
 * 「本地 STT 端点」解析的单测 —— v1.0.34。
 *
 * ⭐ 守的是**两份规则的唯一性**背后的行为：
 *   ① **写规则** `sttLocalUrlForEntry` —— 选模型时写什么；
 *   ② **读规则** `resolveSttLocalUrl` —— 运行时用哪个 URL。
 *
 * 背景（2026-11-06 用户实测）：这两件事修复前各有**多份**实现
 * （读 3 份 / 写 2 份），规则还不一致 ⇒ CEO 的语音指向一个**没人监听的端口**。
 *
 * ⭐⭐ 最关键的一条是「**桥接**」：
 *   模型条目 id（`local-stt-funasr模型-<时间戳>`）与 aigc 实例 id
 *   （**模型包目录名**）**不是同一套 id** ⇒ 只按 engineId 找实例**永远找不到**
 *   ⇒ 必须借 `localPath` 桥到模型包，再找到实例。
 */
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOCAL_STT_URL,
  isLauncherModel,
  resolveSttLocalUrl,
  sttLocalUrlForEntry,
} from '../stt-endpoint';

const launcherEntry = {
  id: 'local-stt-funasr模型-1782387947601',
  localPath: '/Users/devuser/Documents/projects/models/ddn-hub-funasr-osx-arm64-v1.1.0',
  configJson: { easyServer: { entry: 'launcher' } },
};

const httpEntry = {
  id: 'entry-http-1',
  localPath: '/models/some-http-model',
  configJson: null,
};

describe('isLauncherModel', () => {
  it('G1 launcher 型与持久 HTTP 型能分开', () => {
    expect(isLauncherModel(launcherEntry)).toBe(true);
    expect(isLauncherModel(httpEntry)).toBe(false);
    expect(isLauncherModel(null)).toBe(false);
  });
});

describe('sttLocalUrlForEntry —— 写规则', () => {
  it('G2 ⭐⭐ launcher 型 ⇒ **不再写死端口**（v1.0.37 / plan 150）', () => {
    // 修复前：写死 `http://127.0.0.1:10095` ⇒ 那个端口**没人监听**
    //（服务跑在 sidecar 现分配的端口上）⇒ 每次开麦都报「本地语音识别服务未启动」。
    // 现在：一律不写 ⇒ 运行时从活着的实例解析真端口。
    expect(sttLocalUrlForEntry(launcherEntry)).toBeUndefined();
  });

  it('G2b ⭐ 历史常量仍在（老设置里可能还有 10095），但不再作为写规则的产物', () => {
    expect(DEFAULT_LOCAL_STT_URL).toBe('http://127.0.0.1:10095');
  });

  it('G3 ⭐ launcher 型 ⇒ 条目自带 localUrl 时以它为准（用户显式配的才写）', () => {
    expect(sttLocalUrlForEntry({ ...launcherEntry, localUrl: 'http://127.0.0.1:12345' }))
      .toBe('http://127.0.0.1:12345');
  });

  it('G4 ⭐ 持久 HTTP 型 ⇒ **不写死**（运行时从实例解析端口）', () => {
    expect(sttLocalUrlForEntry(httpEntry)).toBeUndefined();
  });
});

describe('resolveSttLocalUrl —— 读规则', () => {
  it('G5 ⭐ 实例 id 直接命中 engineId ⇒ 用它的端口', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'pkg-1',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'running', port: 51234 }],
    });
    expect(url).toBe('http://127.0.0.1:51234');
  });

  it('G6 ⭐⭐ 桥接：条目 id 与实例 id 不是同一套 ⇒ 靠 localPath → 包 → 实例', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: launcherEntry.id,
      entries: [launcherEntry],
      packages: [
        { id: 'ddn-hub-funasr-osx-arm64-v1.1.0', path: launcherEntry.localPath },
      ],
      instances: [
        { id: 'ddn-hub-funasr-osx-arm64-v1.1.0', status: 'running', port: 40999 },
      ],
    });
    expect(url).toBe('http://127.0.0.1:40999');
  });

  it('G7 ⭐ 没有可用实例 ⇒ 回落到显式设置（写进去的那份）', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: launcherEntry.id,
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [launcherEntry],
      instances: [],
    });
    expect(url).toBe('http://127.0.0.1:10095');
  });

  it('G8 ⭐ 实例没端口（launcher 型：端口由 launcher 自己定）⇒ 不假装有端口', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: launcherEntry.id,
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [launcherEntry],
      packages: [{ id: 'pkg-x', path: launcherEntry.localPath }],
      instances: [{ id: 'pkg-x', status: 'running', port: null }],
    });
    expect(url).toBe('http://127.0.0.1:10095');
  });

  it('G9 ⭐ 停掉的实例不算数（端口留着也不该用）', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'pkg-1',
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'stopped', port: 51234 }],
    });
    expect(url).toBe('http://127.0.0.1:10095');
  });

  it('G9b ⭐⭐ 刚启动的实例（starting）⇒ **要**能解析出端口（v1.0.37 / plan 150）', () => {
    // 回归判据：旧判据只认 {running, ready, running-task}
    // ⇒ 刚启动（状态 starting）的实例被判成「不可用」
    // ⇒ 前端退回去连写死的 10095 ⇒ 用户「启动了本地 FunASR 也切不过去」。
    // 「端口上有没有服务」是**运行时**问题，交给探活，不该由静态状态挡路。
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'pkg-1',
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'starting', port: 53387 }],
    });
    expect(url).toBe('http://127.0.0.1:53387');
  });

  it('G9c ⭐⭐ activating 的实例（端口刚被发现）⇒ 同样能用', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'pkg-1',
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'activating', port: 53387 }],
    });
    expect(url).toBe('http://127.0.0.1:53387');
  });

  it('G9d ⭐ 出错的实例不算数', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'pkg-1',
      explicitUrl: 'http://127.0.0.1:10095',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'error', port: 51234 }],
    });
    expect(url).toBe('http://127.0.0.1:10095');
  });

  it('G10 ⭐ 都不是 ⇒ 条目自带的 localUrl 兜底', () => {
    const url = resolveSttLocalUrl({
      provider: 'funasr-local',
      engineId: 'entry-http-1',
      entries: [{ id: 'entry-http-1', localUrl: 'http://127.0.0.1:7777' }],
      instances: [],
    });
    expect(url).toBe('http://127.0.0.1:7777');
  });

  it('G11 非本地 provider ⇒ 不做本地解析', () => {
    const url = resolveSttLocalUrl({
      provider: 'openai-compatible',
      engineId: 'pkg-1',
      entries: [{ id: 'pkg-1' }],
      instances: [{ id: 'pkg-1', status: 'running', port: 51234 }],
    });
    expect(url).toBeUndefined();
  });
});
