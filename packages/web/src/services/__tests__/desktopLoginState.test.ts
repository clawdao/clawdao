import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveDesktopLoginState,
  consumeDesktopLoginState,
  clearDesktopLoginState,
} from '../desktopLoginState';

describe('desktopLoginState', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('returns false when nothing was saved', () => {
    expect(consumeDesktopLoginState('abc')).toBe(false);
  });

  it('returns true for a matching fresh state, and clears it on read', () => {
    saveDesktopLoginState('state-xyz');
    expect(consumeDesktopLoginState('state-xyz')).toBe(true);
    // single-use: second read must return false
    expect(consumeDesktopLoginState('state-xyz')).toBe(false);
  });

  it('keeps the pending state alive when a MISMATCHED callback arrives', () => {
    saveDesktopLoginState('state-xyz');
    expect(consumeDesktopLoginState('state-other')).toBe(false);
    // ⚠️ 这里原来断言「mismatch 也要清掉」，理由写的是 single-use。
    // 那条断言把 bug 固化成了契约：任何一次读取都销毁 pending state。
    //
    // 真实流程里这必然踩：点一次登录开一个回调页标签，点第二次再开一张。
    // 先落地的那张**陈旧**回调会先把本次登录的 state 吃掉并返回 false，
    // 随后真正匹配的那张再读时已经空了 → 又 false → 登录永远不成立，
    // 而且没有任何报错（提示走 app:showToast，而它当时没有监听方）。
    //
    // single-use 语义没有削弱：匹配上的那次仍然 removeItem，pending state
    // 也仍受 5 分钟 TTL 约束。非匹配的那次无权代表用户「放弃本次登录」。
    expect(sessionStorage.getItem('clawdao:desktop-login-state')).not.toBeNull();
    // 真正的回调随后仍然能正常消费它。
    expect(consumeDesktopLoginState('state-xyz')).toBe(true);
  });

  it('survives a stale callback landing before the real one', () => {
    saveDesktopLoginState('fresh');
    // 陈旧回调（上一轮点登录留下的标签页 / macOS Launch Services 重放）
    expect(consumeDesktopLoginState('stale-1')).toBe(false);
    expect(consumeDesktopLoginState('stale-2')).toBe(false);
    // 本次真正的回调不受影响。
    expect(consumeDesktopLoginState('fresh')).toBe(true);
  });

  it('a second attempt overwrites the pending state', () => {
    saveDesktopLoginState('first');
    saveDesktopLoginState('second');
    expect(consumeDesktopLoginState('first')).toBe(false);
    expect(consumeDesktopLoginState('second')).toBe(true);
  });

  it('rejects expired state (>5 min)', () => {
    const fiveMinOneMsAgo = Date.now() - (5 * 60 * 1000 + 1);
    sessionStorage.setItem(
      'clawdao:desktop-login-state',
      JSON.stringify({ state: 'state-xyz', savedAt: fiveMinOneMsAgo }),
    );
    expect(consumeDesktopLoginState('state-xyz')).toBe(false);
  });

  it('clearDesktopLoginState removes the entry', () => {
    saveDesktopLoginState('state-xyz');
    clearDesktopLoginState();
    expect(sessionStorage.getItem('clawdao:desktop-login-state')).toBeNull();
  });

  it('tolerates malformed JSON', () => {
    sessionStorage.setItem('clawdao:desktop-login-state', 'not-json');
    expect(consumeDesktopLoginState('anything')).toBe(false);
  });
});
