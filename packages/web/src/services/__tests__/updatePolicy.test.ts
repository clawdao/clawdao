/**
 * `services/__tests__/updatePolicy.test.ts` —— 控制面策略查询（v1.0.37 / plan 161）。
 *
 * ## 钉的是三件事
 *
 * ① **URL 口径**：产品键 / CID / 当前版本 / 通道 / 平台 / 架构 —— 少一个，
 *    服务端就裁决不了（灰度静默失效：所有人都拿到「不用更新」）。
 * ② **永不抛错**：控制面挂掉是**常态**（离线 / 服务端故障）⇒ 必须返回 `null`
 *    （含义 = 「拿不到策略」⇒ 回落根清单）。
 *    ⭐ 变异：把 catch 去掉 / 改成重抛 ⇒ 本文件必红。
 * ③ **通道来自更新设置**：beta 才带 `channel=beta`；读不到 ⇒ `stable`。
 *
 * @module services/__tests__/updatePolicy
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const accountFetch = vi.fn();
vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
}));

let appVersion: string | null = '1.0.37';
vi.mock('@/services/appVersion', () => ({
  fetchAppVersion: async () => ({
    version: appVersion,
    source: appVersion ? 'native' : null,
    error: appVersion ? null : '读不到',
  }),
}));

let clientId: string | null = '11111111-1111-4111-8111-111111111111';
vi.mock('@/services/clientIdentity', () => ({
  getClientId: async () => clientId,
}));

let channel: 'stable' | 'beta' = 'stable';
vi.mock('@/services/appUpdate', () => ({
  getUpdateSettings: async () => ({
    autoCheck: true,
    autoDownload: false,
    skippedVersion: null,
    channel,
  }),
}));

vi.mock('@/services/tauri', () => ({
  invoke: async (cmd: string) => {
    if (cmd === 'get_system_info') return { os: 'macos', arch: 'aarch64' };
    throw new Error(`unexpected command: ${cmd}`);
  },
}));

import {
  buildResolveUrl,
  normalizePlatformArch,
  parseUpdatePolicy,
  resolveUpdatePolicy,
} from '../updatePolicy';

/** 造一个 200 的响应。 */
const ok = (json: unknown) => ({ ok: true, status: 200, body: JSON.stringify(json), json });

describe('updatePolicy —— 控制面策略查询', () => {
  beforeEach(() => {
    accountFetch.mockReset();
    appVersion = '1.0.37';
    clientId = '11111111-1111-4111-8111-111111111111';
    channel = 'stable';
  });

  it('⭐ 成功时返回策略（裸对象形状）', async () => {
    accountFetch.mockResolvedValue(
      ok({
        action: 'update',
        reason: 'canary_hit',
        targetVersion: '1.0.38',
        manifestUrl: 'https://s3.limschain.com/clawdao/1.0.38/latest-darwin-aarch64.json',
        notes: ['修了些东西'],
        pubDate: '2026-11-29T02:00:00.000Z',
        channel: 'stable',
        rollout: { percent: 5, state: 'staged' },
      }),
    );

    const policy = await resolveUpdatePolicy();
    expect(policy).not.toBeNull();
    expect(policy!.action).toBe('update');
    expect(policy!.reason).toBe('canary_hit');
    expect(policy!.targetVersion).toBe('1.0.38');
    expect(policy!.manifestUrl).toContain('1.0.38/latest-darwin-aarch64.json');
    expect(policy!.rollout).toEqual({ percent: 5, state: 'staged' });
  });

  it('⭐ 信封形状（ddn-hub 惯例 `{status:0,data}`）也能解析', async () => {
    accountFetch.mockResolvedValue(
      ok({ status: 0, msg: 'ok', data: { action: 'none', reason: 'not_in_canary', channel: 'stable' } }),
    );
    const policy = await resolveUpdatePolicy();
    expect(policy?.action).toBe('none');
    expect(policy?.reason).toBe('not_in_canary');
  });

  it('⭐ URL 带齐产品键 / CID / 版本 / 通道 / 平台 / 架构', async () => {
    accountFetch.mockResolvedValue(ok({ action: 'none', reason: 'no_published_version' }));
    await resolveUpdatePolicy();

    expect(accountFetch).toHaveBeenCalledTimes(1);
    const url = String(accountFetch.mock.calls[0][0].url);
    expect(url).toContain('https://ddn.test/api/v1/product/updates/resolve?');
    expect(url).toContain('productKey=clawdao');
    expect(url).toContain('clientId=11111111-1111-4111-8111-111111111111');
    expect(url).toContain('currentVersion=1.0.37');
    expect(url).toContain('channel=stable');
    expect(url).toContain('platform=darwin');
    expect(url).toContain('arch=aarch64');
  });

  it('⭐ beta 通道才带 channel=beta（默认是 stable）', async () => {
    accountFetch.mockResolvedValue(ok({ action: 'none', reason: 'no_published_version' }));

    channel = 'beta';
    await resolveUpdatePolicy();
    expect(String(accountFetch.mock.calls[0][0].url)).toContain('channel=beta');

    accountFetch.mockClear();
    channel = 'stable';
    await resolveUpdatePolicy();
    expect(String(accountFetch.mock.calls[0][0].url)).toContain('channel=stable');
  });

  it('⭐ 控制面 500 ⇒ 返回 null（**不抛**）⇒ 客户端回落根清单', async () => {
    accountFetch.mockResolvedValue({ ok: false, status: 500, body: 'boom', json: null });
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
  });

  it('⭐ 控制面连不上（传输失败）⇒ 返回 null（**不抛**）', async () => {
    accountFetch.mockResolvedValue({
      ok: false,
      status: 0,
      body: '',
      json: null,
      error: '无法连接到账号服务',
    });
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
  });

  it('⭐ accountFetch 抛错 ⇒ 返回 null（**不抛**）', async () => {
    accountFetch.mockRejectedValue(new Error('boom'));
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
  });

  it('⭐ body 解析不出来 / 没有 action ⇒ 返回 null', async () => {
    accountFetch.mockResolvedValue(ok({ hello: 'world' }));
    await expect(resolveUpdatePolicy()).resolves.toBeNull();

    accountFetch.mockResolvedValue({ ok: true, status: 200, body: 'not json', json: null });
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
  });

  it('⭐ 拿不到 CID ⇒ **不发请求**（控制面也裁决不了）⇒ null', async () => {
    clientId = null;
    accountFetch.mockResolvedValue(ok({ action: 'none' }));
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
    expect(accountFetch).not.toHaveBeenCalled();
  });

  it('⭐ 读不到版本号 ⇒ 不发请求 ⇒ null', async () => {
    appVersion = null;
    accountFetch.mockResolvedValue(ok({ action: 'none' }));
    await expect(resolveUpdatePolicy()).resolves.toBeNull();
    expect(accountFetch).not.toHaveBeenCalled();
  });
});

describe('updatePolicy —— 纯函数', () => {
  it('平台 / 架构归一（sidecar 的 macos ⇒ darwin）', () => {
    expect(normalizePlatformArch({ os: 'macos', arch: 'aarch64' })).toEqual({
      platform: 'darwin',
      arch: 'aarch64',
    });
    expect(normalizePlatformArch({ os: 'windows', arch: 'x64' })).toEqual({
      platform: 'windows',
      arch: 'x86_64',
    });
    expect(normalizePlatformArch(null)).toEqual({ platform: '', arch: '' });
  });

  it('URL 拼装去掉了 base 末尾的斜杠', () => {
    const url = buildResolveUrl({
      baseUrl: 'https://ddn.test/',
      clientId: 'cid',
      currentVersion: '1.0.37',
      channel: 'stable',
      platform: 'darwin',
      arch: 'aarch64',
    });
    expect(url.startsWith('https://ddn.test/api/v1/product/updates/resolve?')).toBe(true);
  });

  it('解析：action 缺失 ⇒ null；notes 只留非空字符串', () => {
    expect(parseUpdatePolicy({ reason: 'x' })).toBeNull();
    expect(parseUpdatePolicy(null)).toBeNull();
    const policy = parseUpdatePolicy({ action: 'none', reason: 'x', notes: ['a', '', 'b'] });
    expect(policy?.notes).toEqual(['a', 'b']);
  });
});
