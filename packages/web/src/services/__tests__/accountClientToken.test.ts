/**
 * accountClientToken —— 桌面端**客户端专用凭证**协议层（plan 141 · T5）。
 *
 * 钉的是 plan 141 的核心不变量：浏览器那张用户会话 JWT **永不进入桌面端**。
 * 新链路上，桌面端只把一个一次性的 `device_code` 交给网页端，
 * 网页端授权后服务端签发 `lims_` 专用凭证，桌面端用它换回来。
 *
 * 本文件 mock 掉网络层（`requestDdnHub`），只测协议语义：
 * · device_code 是 32 字节随机串（不可猜、每次不同）；
 * · 换凭证走**公开端点**（不带 Authorization），且只认非空 token；
 * · 自助轮换带当前凭证、uuid 回退等边界。
 *
 * @module services/__tests__/accountClientToken
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const requestDdnHubMock = vi.fn();
vi.mock('../http/ddnHubApi', () => ({
  requestDdnHub: (...args: unknown[]) => requestDdnHubMock(...args),
}));
vi.mock('../ddnHubConfig', () => ({ getAccountBaseUrl: () => 'https://ddn.test' }));

import {
  API_TOKEN_PREFIX,
  createDeviceCode,
  exchangeDeviceCodeForToken,
  rotateClientToken,
} from '../accountClientToken';

describe('createDeviceCode', () => {
  it('32 字节随机串 → 43 位 base64url（无 + / =）', () => {
    const code = createDeviceCode();
    expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(code.length).toBe(43);
  });

  it('每次都不同（不可预测的一次性授权凭据）', () => {
    expect(createDeviceCode()).not.toBe(createDeviceCode());
  });
});

describe('exchangeDeviceCodeForToken', () => {
  beforeEach(() => {
    requestDdnHubMock.mockReset();
  });

  it('⭐ 用 device_code 打公开端点 /api/v1/desktop-auth/token，**不带 Authorization**', async () => {
    requestDdnHubMock.mockResolvedValue({
      token: 'lims_AbCd1234',
      daoId: 'dao-1',
      tokenUuid: 'uuid-1',
      expiresAt: '2026-12-22T00:00:00.000Z',
    });

    const credential = await exchangeDeviceCodeForToken('dc-xyz');

    expect(credential).toEqual({
      token: 'lims_AbCd1234',
      daoId: 'dao-1',
      tokenUuid: 'uuid-1',
      expiresAt: '2026-12-22T00:00:00.000Z',
    });
    const opts = requestDdnHubMock.mock.calls[0][0];
    expect(opts.path).toBe('/api/v1/desktop-auth/token');
    expect(opts.method).toBe('POST');
    expect(opts.body).toEqual({ deviceCode: 'dc-xyz' });
    // 公开端点绝不能带 token —— 带了会让服务端混淆「授权者」与「凭证持有人」。
    expect(opts.token).toBeUndefined();
  });

  it('device_code 空白 ⇒ 直接抛错，不发请求', async () => {
    await expect(exchangeDeviceCodeForToken('   ')).rejects.toThrow(/device_code/);
    expect(requestDdnHubMock).not.toHaveBeenCalled();
  });

  it('服务端返回的 token 为空 ⇒ 抛错（不落一个空凭证）', async () => {
    requestDdnHubMock.mockResolvedValue({ token: '   ' });
    await expect(exchangeDeviceCodeForToken('dc-xyz')).rejects.toThrow(/凭证为空/);
  });

  it('返回字段缺省时 ⟶ 可选字段为 undefined，不臆造', async () => {
    requestDdnHubMock.mockResolvedValue({ token: 'lims_only-token' });
    expect(await exchangeDeviceCodeForToken('dc-xyz')).toEqual({
      token: 'lims_only-token',
      daoId: undefined,
      tokenUuid: undefined,
      expiresAt: undefined,
    });
  });
});

describe('rotateClientToken', () => {
  beforeEach(() => {
    requestDdnHubMock.mockReset();
  });

  it('⭐ 带当前凭证打自助轮换端点（服务端认 lims_ ⇒ 客户端换自己的凭证）', async () => {
    requestDdnHubMock.mockResolvedValue({
      token: 'lims_new-token',
      daoId: 'dao-1',
      tokenUuid: 'uuid-2',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });

    const credential = await rotateClientToken('uuid-1', 'lims_old-token');

    expect(credential.token).toBe('lims_new-token');
    expect(credential.tokenUuid).toBe('uuid-2');
    const opts = requestDdnHubMock.mock.calls[0][0];
    expect(opts.path).toBe('/api/v1/user/api-tokens/uuid-1/refresh');
    expect(opts.method).toBe('POST');
    expect(opts.token).toBe('lims_old-token');
  });

  it('uuid 经 URL 编码（防止特殊字符注入路径）', async () => {
    requestDdnHubMock.mockResolvedValue({ token: 'lims_new' });
    await rotateClientToken('uuid/a b', 'lims_old');
    expect(requestDdnHubMock.mock.calls[0][0].path).toBe(
      '/api/v1/user/api-tokens/uuid%2Fa%20b/refresh',
    );
  });

  it('uuid 空白 ⇒ 抛错，不发请求', async () => {
    await expect(rotateClientToken('  ', 'lims_old')).rejects.toThrow(/uuid/);
    expect(requestDdnHubMock).not.toHaveBeenCalled();
  });

  it('轮换结果 tokenUuid 缺省 ⇒ 回退用原 uuid（仍能继续轮换）', async () => {
    requestDdnHubMock.mockResolvedValue({ token: 'lims_new' });
    const credential = await rotateClientToken('uuid-1', 'lims_old');
    expect(credential.tokenUuid).toBe('uuid-1');
  });

  it('API_TOKEN_PREFIX 是 lims_（与服务端 appAuth 的约定一致）', () => {
    expect(API_TOKEN_PREFIX).toBe('lims_');
  });
});
