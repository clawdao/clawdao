/**
 * selectOrgBridge.test.ts — plan 159 五分支守卫
 *  0 组织 / 1 组织 / hint 唯一匹配 / 同名歧义 / 多组织弹窗
 * 外加：选项只来自服务端（防 AI 编造）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const postSidecarJson = vi.fn(async () => ({ ok: true, status: 200 }));
vi.mock('../../../services/http/sidecarPost', () => ({
  postSidecarJson: (...args: unknown[]) => postSidecarJson(...args),
  SIDECAR_POST_TIMEOUT_MS: 20_000,
}));

const getSession = vi.fn();
vi.mock('../../../services/accountBridge', () => ({
  accountBridgeService: { getSession: (...args: unknown[]) => getSession(...args) },
}));

const requestDdnHub = vi.fn();
vi.mock('../../../services/http/ddnHubApi', () => ({
  requestDdnHub: (...args: unknown[]) => requestDdnHub(...args),
}));

const dao = (id: string, name: string) => ({ daoId: id, name });

describe('selectOrgBridge (plan 159)', () => {
  let bridge: typeof import('../selectOrgBridge');
  let store: typeof import('../../../store').store;

  beforeEach(async () => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ authToken: 'lims_fake', baseUrl: 'https://limschain.com' });
    bridge = await import('../selectOrgBridge');
    store = (await import('../../../store')).store;
    store.dispatch({ type: 'selectOrg/clearSelectOrg' });
  });

  const setDaos = (items: unknown[]) => {
    requestDdnHub.mockResolvedValue({ items, total: items.length });
  };

  it('0 个组织 ⇒ fail-closed（cancelled，不带 daoId）', async () => {
    setDaos([]);
    await bridge.handleSelectOrgEvent({ callId: 'c0', sessionKey: 's', hint: '' });
    const body = postSidecarJson.mock.calls[0][1] as { answer: { kind: string } };
    expect(body.answer.kind).toBe('cancelled');
    expect('daoId' in body.answer).toBe(false);
  });

  it('1 个组织 ⇒ 直接回传 daoId，不弹窗', async () => {
    setDaos([dao('d1', '甲公司')]);
    await bridge.handleSelectOrgEvent({ callId: 'c1', sessionKey: 's' });
    const body = postSidecarJson.mock.calls[0][1] as { answer: { kind: string; daoId?: string } };
    expect(body.answer).toMatchObject({ kind: 'selected', daoId: 'd1' });
    expect((store.getState() as { selectOrg: { current: unknown } }).selectOrg.current).toBeNull();
  });

  it('hint 唯一匹配 ⇒ 直接回传，不弹窗', async () => {
    setDaos([dao('d1', '甲公司'), dao('d2', '乙公司')]);
    await bridge.handleSelectOrgEvent({ callId: 'c2', sessionKey: 's', hint: '乙公司' });
    const body = postSidecarJson.mock.calls[0][1] as { answer: { kind: string; daoId?: string } };
    expect(body.answer).toMatchObject({ kind: 'selected', daoId: 'd2' });
  });

  it('⭐ 同名组织 ⇒ 歧义必须弹窗，不擅自选一个', async () => {
    setDaos([dao('d1', '同名'), dao('d2', '同名')]);
    await bridge.handleSelectOrgEvent({ callId: 'c3', sessionKey: 's', hint: '同名' });
    expect(postSidecarJson).not.toHaveBeenCalled();
    const current = (store.getState() as { selectOrg: { current: { options: unknown[] } | null } }).selectOrg.current;
    expect(current?.options).toHaveLength(2);
  });

  it('多组织无 hint ⇒ 弹窗，选项来自服务端', async () => {
    setDaos([dao('d1', 'A'), dao('d2', 'B'), dao('d3', 'C')]);
    await bridge.handleSelectOrgEvent({ callId: 'c4', sessionKey: 's' });
    const current = (store.getState() as { selectOrg: { current: { options: Array<{ daoId: string }> } | null } }).selectOrg.current;
    expect(current?.options.map(o => o.daoId)).toEqual(['d1', 'd2', 'd3']);
    expect(requestDdnHub).toHaveBeenCalledTimes(1);
  });
});
