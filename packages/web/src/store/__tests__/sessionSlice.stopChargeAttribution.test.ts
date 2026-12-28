/**
 * sessionSlice.stopChargeAttribution.test.ts — plan 065 Δ237 决定 ⑥。
 *
 * ⭐ 本守卫守的是**判据的数据流起点**：用户点「停止」时，
 * `setMessageStopped` 必须把**本次实际使用的 entry id** 落到消息上。
 *
 * 为什么要单独守这一段（而不是只守渲染）：
 *   渲染处（SessionPanel）拿 `msg.stoppedViaEntryId` 与
 *   `OFFICIAL_GATEWAY_ENTRY_ID` 比较。**如果这一步静默丢了**，
 *   渲染处就会读到 `undefined` ⇒ 判为「非官方网关」⇒ **永不显示告知**，
 *   而且**不报任何错**（undefined === 字符串 是合法的 false）。
 *   ⭐ 这就是「静默降级比响亮失败更危险」：守卫若只钉渲染，
 *   数据流断在中间这一格时全部变绿。
 *
 * 三条判据各对应一个最容易写错的版本：
 *   ① 传了 `viaEntryId` ⇒ 落库（正向）
 *   ② 不传 ⇒ 字段为 `undefined`（老消息路径，**不能**沿用上一条的值）
 *   ③ ⭐ 连续两次 setMessageStopped，后者不带 viaEntryId ⇒ 不得保留旧值
 *      （这一格最容易漏：真实路径是先 register 后 stop，而 register 是
 *        幂等覆盖的 ⇒ 存在「上一次任务有值、这一次没值」的组合）
 */
import { describe, it, expect } from 'vitest';
import reducer, { setMessageStopped } from '../sessionSlice';
import type { SessionState } from '../sessionSlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm/officialGateway';

const OWN_KEY_ENTRY_ID = 'deepseek-chat';

/**
 * ⭐ 直接构造初始 state，**不走 createSession / addMessage**：
 * 那样夹具会依赖两个与本守卫无关的 reducer（任一改形状就假红），
 * 而本守卫要守的只有 `setMessageStopped` 一条路径。
 */
function seed(): SessionState {
  const now = new Date().toISOString();
  return {
    sessions: [ {
      id: 'sess-1',
      title: 't',
      agentIds: [],
      messages: [ {
        id: 'msg-1',
        role: 'assistant',
        content: '',
        timestamp: now,
        agentId: null,
        agentName: null,
      } as never ],
      characterId: null,
      avatarType: null,
      avatarModelUrl: null,
      createdAt: now,
      updatedAt: now,
    } ],
    activeSessionId: 'sess-1',
    draftProjectId: null,
    loading: false,
    error: null,
  } as SessionState;
}

describe('sessionSlice — Δ237 停止时的路由归属落库', () => {
  it('① 传了 viaEntryId ⇒ 落到消息上', () => {
    const s = seed();
    const next = reducer(s, setMessageStopped({
      sessionId: 'sess-1',
      messageId: 'msg-1',
      viaEntryId: OFFICIAL_GATEWAY_ENTRY_ID,
    }) as never) as SessionState;

    const msg = next.sessions[0].messages[0];
    expect(msg.stoppedViaEntryId).toBe(OFFICIAL_GATEWAY_ENTRY_ID);
    expect(msg.stoppedAt).toBeTruthy();
  });

  it('② 不传 viaEntryId ⇒ 字段为 undefined（老消息路径）', () => {
    const s = seed();
    const next = reducer(s, setMessageStopped({
      sessionId: 'sess-1',
      messageId: 'msg-1',
    }) as never) as SessionState;

    expect(next.sessions[0].messages[0].stoppedViaEntryId).toBeUndefined();
  });

  it('③ ⭐ 第二次停止**不带** viaEntryId ⇒ 不得沿用上一次的值', () => {
    const s = seed();
    const withVal = reducer(s, setMessageStopped({
      sessionId: 'sess-1',
      messageId: 'msg-1',
      viaEntryId: OFFICIAL_GATEWAY_ENTRY_ID,
    }) as never) as SessionState;
    // ⭐⭐ 这一格必须是「**不传**」而不是「传另一个值」——
    //   传了 `OWN_KEY_ENTRY_ID` 的话，「直接赋值」与「只在有值时赋值」
    //   **两种实现输出完全相同** ⇒ 那条断言是自我安慰，恒绿。
    //   （本轮真的踩过：先写成传 OWN_KEY_ENTRY_ID，变异 M1 施加后 9 条全绿。）
    const cleared = reducer(withVal, setMessageStopped({
      sessionId: 'sess-1',
      messageId: 'msg-1',
    }) as never) as SessionState;

    // 若实现写成「只在有值时赋值」，从官方网关切走的用户会**继续被告知收费**。
    expect(cleared.sessions[0].messages[0].stoppedViaEntryId).toBeUndefined();
  });

  it('④ 传入另一个 entry 时确实覆盖（证明 ③ 不是「永远不写」）', () => {
    const s = seed();
    const next = reducer(s, setMessageStopped({
      sessionId: 'sess-1',
      messageId: 'msg-1',
      viaEntryId: OWN_KEY_ENTRY_ID,
    }) as never) as SessionState;
    // ⭐ 这条与 ③ 成对：③ 断「不传 ⇒ 清空」，本条断「传了 ⇒ 写进去」。
    // 缺了它，一个「永远不写」的退化实现也能让 ③ 变绿。
    expect(next.sessions[0].messages[0].stoppedViaEntryId).toBe(OWN_KEY_ENTRY_ID);
  });
});
