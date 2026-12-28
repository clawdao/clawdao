/**
 * `services/__tests__/clientLink.test.ts` —— 登录后关联 CID ↔ 账号（plan 161 §7.7）。
 *
 * ## 钉的是三件事
 *
 * ① **契约**：`POST {账号服务}/api/v1/client/link`，body `{ clientId }`，
 *    带账号令牌（沿用账号会话里已有的那一张，不另造鉴权）。
 * ② **失败绝不影响登录**：任何失败都只是 `false` ⇒ **不抛**。
 *    ⭐ 变异：把 catch 去掉 ⇒ 本文件必红。
 * ③ **CID 取自唯一出口**（`services/clientIdentity`）⇒ 不自己造身份。
 *
 * @module services/__tests__/clientLink
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const requestDdnHub = vi.fn();
vi.mock('@/services/http/ddnHubApi', () => ({
  requestDdnHub: (...args: unknown[]) => requestDdnHub(...args),
}));

let clientId: string | null = '11111111-1111-4111-8111-111111111111';
vi.mock('@/services/clientIdentity', () => ({
  getClientId: async () => clientId,
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
}));

import { linkClientIdToAccount } from '../clientLink';

const session = { baseUrl: 'https://ddn.test', authToken: 'lims_token' };

describe('clientLink —— 登录后关联本机 CID', () => {
  beforeEach(() => {
    requestDdnHub.mockReset();
    clientId = '11111111-1111-4111-8111-111111111111';
  });

  it('⭐ 打 POST /api/v1/client/link，body 是 { clientId }，带账号令牌', async () => {
    requestDdnHub.mockResolvedValue({ linked: true });

    const ok = await linkClientIdToAccount(session);
    expect(ok).toBe(true);
    expect(requestDdnHub).toHaveBeenCalledTimes(1);
    const options = requestDdnHub.mock.calls[0][0];
    expect(options.path).toBe('/api/v1/client/link');
    expect(options.method).toBe('POST');
    expect(options.token).toBe('lims_token');
    expect(options.body).toEqual({ clientId: '11111111-1111-4111-8111-111111111111' });
  });

  it('⭐ 服务端失败 ⇒ 返回 false（**不抛**）⇒ 登录流程不受影响', async () => {
    requestDdnHub.mockRejectedValue(new Error('HTTP 500'));
    await expect(linkClientIdToAccount(session)).resolves.toBe(false);
  });

  it('⭐ 没有令牌 / 没有 CID ⇒ 不发请求，直接 false', async () => {
    await expect(linkClientIdToAccount({ authToken: '' })).resolves.toBe(false);
    clientId = null;
    await expect(linkClientIdToAccount(session)).resolves.toBe(false);
    expect(requestDdnHub).not.toHaveBeenCalled();
  });
});
