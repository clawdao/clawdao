/**
 * selectOrgBridge.close.test.ts — 2026-12-09 真机事故回归守卫
 *
 * 事故现场：用户点「使用此组织」后，sidecar 侧 select_tenant **成功返回**
 * `ok:true` + daoId（transcript durationMs≈32s/65s），但弹窗**永远不关**，
 * 取消 / 使用 / 右上角 × / Esc / 点空白全部无反应，只能 ⌘Q 重启应用。
 *
 * 根因：`submitSelectOrgAnswer()` 里 `popSelectOrg({ callId })` 只**构造**了
 * action，从没 `store.dispatch(...)` ⇒ `selectOrg.current` 永不清空。
 *
 * 钉住两条不能退化的行为：
 *  Z1 回传成功（或失败）后 `selectOrg.current` 必须被清空 ⇒ 弹窗才会关；
 *  Z2 已有弹窗时来的第二个 select_tenant 必须**立刻 fail-closed**，
 *     不能静默丢弃（旧行为：bridge 返回 true 但既无弹窗也无回传 ⇒ 工具干等 timeoutMs）。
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
type S = { selectOrg: { current: { callId: string } | null; handledCallIds: string[] } };

describe('selectOrgBridge 弹窗收尸（2026-12-09 事故回归）', () => {
  let bridge: typeof import('../selectOrgBridge');
  let store: typeof import('../../../store').store;

  beforeEach(async () => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ authToken: 'lims_fake', baseUrl: 'https://limschain.com' });
    requestDdnHub.mockResolvedValue({ items: [dao('d1', '甲公司'), dao('d2', '乙公司')], total: 2 });
    bridge = await import('../selectOrgBridge');
    store = (await import('../../../store')).store;
    store.dispatch({ type: 'selectOrg/clearSelectOrg' });
  });

  it('Z1: 回传成功后必须清空 current（否则弹窗永久驻留）', async () => {
    await bridge.handleSelectOrgEvent({ callId: 'close-A', sessionKey: 's' });
    expect((store.getState() as S).selectOrg.current?.callId).toBe('close-A');

    await bridge.submitSelectOrgAnswer('close-A', {
      kind: 'selected',
      daoId: 'd1',
      daoName: '甲',
    });

    expect((store.getState() as S).selectOrg.current).toBeNull();
    expect((store.getState() as S).selectOrg.handledCallIds).toContain('close-A');
  });

  it('Z1b: 回传失败（poster 抛错）也必须清空 current', async () => {
    await bridge.handleSelectOrgEvent({ callId: 'close-B', sessionKey: 's' });
    expect((store.getState() as S).selectOrg.current?.callId).toBe('close-B');

    postSidecarJson.mockImplementationOnce(async () => {
      throw new Error('gateway_post down');
    });
    await bridge.submitSelectOrgAnswer('close-B', { kind: 'cancelled' });

    expect((store.getState() as S).selectOrg.current).toBeNull();
  });

  it('Z2: 已有弹窗时，第二个 select_tenant 立刻 fail-closed，不再静默丢弃', async () => {
    await bridge.handleSelectOrgEvent({ callId: 'busy-A', sessionKey: 's' });
    expect((store.getState() as S).selectOrg.current?.callId).toBe('busy-A');

    const claimed = await bridge.handleSelectOrgEvent({ callId: 'busy-B', sessionKey: 's2' });

    expect(claimed).toBe(true);
    expect(postSidecarJson).toHaveBeenCalledTimes(1);
    const body = postSidecarJson.mock.calls[0][1] as {
      callId: string;
      answer: { kind: string };
    };
    expect(body.callId).toBe('busy-B');
    expect(body.answer.kind).toBe('cancelled');
    // 旧弹窗不受影响，仍然可操作
    expect((store.getState() as S).selectOrg.current?.callId).toBe('busy-A');
  });
});
