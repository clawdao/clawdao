/**
 * `manageClient` —— **托管请求被服务端 409 拒绝 ⇒ 清晰提示，不静默失败**（与被测文件同目录）。
 *
 * 场景：行渲染时还是「可托管」，点下去那一刻服务端已经判定这条被别的客户端执行完成
 *   ⇒ 返回 **409**。这时候必须：
 *   1. 判得出来是 409（`isHostConflictError` —— **只看状态码**，客户端不猜原因）；
 *   2. 给用户一句人话（`hostConflictMessage`），服务端给了 `msg` 就原样带上；
 *   3. 服务端**没给** `msg` 时也不能退化成 `HTTP 409（POST /api/v1/…）`（那是把端点甩给用户看）。
 *
 * @module features/feedback/manageClient.canHost.test
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));

const accountFetch = vi.fn();
vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  accountBridgeService: { handleAuthFailure: () => {} },
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://limschain.com',
}));

vi.mock('@/services/clientIdentity', () => ({
  getClientId: () => Promise.resolve('cid-1'),
}));

import { IssueRequestError, setManaged } from '@/services/issues/issueClient';
import { hostConflictMessage, isHostConflictError } from './manageClient';

beforeEach(() => {
  invoke.mockReset();
  accountFetch.mockReset();
});

describe('⭐ isHostConflictError —— 只认 409，不认别的', () => {
  it('409 ⇒ true', () => {
    expect(isHostConflictError(new IssueRequestError('被别的客户端完成了', 409, '/p'))).toBe(true);
  });

  it('403 / 401 / 500 ⇒ false（各走各的提示，不许被 409 分支吞掉）', () => {
    expect(isHostConflictError(new IssueRequestError('没权限', 403, '/p'))).toBe(false);
    expect(isHostConflictError(new IssueRequestError('请先登录', 401, '/p'))).toBe(false);
    expect(isHostConflictError(new IssueRequestError('服务端炸了', 500, '/p'))).toBe(false);
  });

  it('普通 Error / 非错误值 ⇒ false（不抛、不猜）', () => {
    expect(isHostConflictError(new Error('network down'))).toBe(false);
    expect(isHostConflictError('409')).toBe(false);
    expect(isHostConflictError(null)).toBe(false);
    expect(isHostConflictError(undefined)).toBe(false);
  });
});

describe('⭐⭐ hostConflictMessage —— 一句人话，不静默', () => {
  it('点名是哪一条 + 原样带上服务端人话', () => {
    const message = hostConflictMessage('CL-1', new IssueRequestError('这条已被其他客户端完成', 409, '/p'));

    expect(message).toContain('CL-1');
    expect(message).toContain('这条已被其他客户端完成');
    expect(message).toContain('不能再托管');
  });

  it('⭐ 不把端点 / 状态码甩给用户看', () => {
    const message = hostConflictMessage('CL-1', new IssueRequestError('这条已被其他客户端完成', 409, '/api/v1/issues/CL-1/managed'));

    expect(message).not.toContain('/api/v1');
    expect(message).not.toContain('HTTP');
    expect(message).not.toContain('409');
  });
});

describe('⭐⭐ setManaged —— 服务端 409 ⇒ 可识别的 IssueRequestError(409)', () => {
  it('服务端给了 msg ⇒ 原样保留 + status=409', async () => {
    accountFetch.mockResolvedValue({
      status: 409,
      ok: false,
      json: { status: 1, msg: '这条已被其他客户端执行完成，不能再托管' },
    });

    const error = await setManaged('CL-1', { mgEnabled: true, mgMode: 'normal' }).catch(e => e);

    expect(error).toBeInstanceOf(IssueRequestError);
    expect(error.status).toBe(409);
    expect(error.message).toBe('这条已被其他客户端执行完成，不能再托管');
    expect(isHostConflictError(error)).toBe(true);
    expect(hostConflictMessage('CL-1', error)).toContain('这条已被其他客户端执行完成');
  });

  it('⭐ 服务端**没给** msg ⇒ 也给一句人话（不退化成 `HTTP 409（POST /api/v1/…）`）', async () => {
    accountFetch.mockResolvedValue({ status: 409, ok: false, json: null });

    const error = await setManaged('CL-1', { mgEnabled: true }).catch(e => e);

    expect(error).toBeInstanceOf(IssueRequestError);
    expect(error.status).toBe(409);
    expect(error.message).toContain('不能再托管');
    expect(error.message).not.toContain('/api/v1');
    expect(error.message).not.toContain('HTTP');
  });

  it('非 409（403）⇒ 不被误判成托管冲突', async () => {
    accountFetch.mockResolvedValue({
      status: 403,
      ok: false,
      json: { status: 1, msg: '只有作者或已认领这条 issue 的人可以托管' },
    });

    const error = await setManaged('CL-1', { mgEnabled: true }).catch(e => e);

    expect(error.status).toBe(403);
    expect(isHostConflictError(error)).toBe(false);
  });
});
