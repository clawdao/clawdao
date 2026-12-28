/**
 * services/chat/__tests__/chatTaskRegistry.concurrent-turns.test.ts
 * — v1.0.34 / plan 105 G2
 *
 * 守卫的命题：**同一会话可以并发多轮，且新的一轮不许杀掉旧的一轮**。
 *
 * 真机 2026-11-10 10:22：用户连发 3 条 ⇒
 * ① 旧 `register()` 的语义是「**覆盖**」⇒ 第 2 条把第 1 条**中途杀掉**；
 * ② 角色路径的 moduleKey **每轮相同** ⇒ 第 2 轮把第 1 轮的占位**顶掉**
 *    ⇒ 第 1 轮的气泡**永远停在「正在思考」**（用户截图里那三个卡住的气泡）。
 */

import { describe, it, expect, vi } from 'vitest';
import { ChatTaskRegistry } from '../chatTaskRegistry';

function fresh(): ChatTaskRegistry {
  return new ChatTaskRegistry();
}

describe('plan 105 G2 —— 注册表支持同会话并发多轮', () => {
  it('⭐⭐⭐ beginTurn **不杀**已经在跑的那一轮', () => {
    const reg = fresh();
    const abort1 = vi.fn();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1', aborter: abort1 });
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t2', msgId: 'm2', aborter: vi.fn() });
    // ⭐ 上一轮**没被**杀掉
    expect(abort1).not.toHaveBeenCalled();
    expect(reg.hasLivePlaceholder('s1', 'char#t1')).toBe(true);
    expect(reg.hasLivePlaceholder('s1', 'char#t2')).toBe(true);
    expect(reg.isProcessing('s1')).toBe(true);
  });

  it('⭐⭐⭐ 两轮的占位**互不顶掉**（每轮一个 moduleKey）', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1' });
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t2', msgId: 'm2' });
    expect(reg.getPlaceholder('s1', 'char#t1')?.msgId).toBe('m1');
    expect(reg.getPlaceholder('s1', 'char#t2')?.msgId).toBe('m2');
  });

  it('⭐⭐⭐ endTurn 按 msgId 精确清 ⇒ 不误伤别的轮', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1' });
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t2', msgId: 'm2' });
    // 第 1 轮收尾（msgId 对得上）
    reg.endTurn('s1', 'char#t1', 'm1');
    expect(reg.hasLivePlaceholder('s1', 'char#t1')).toBe(false);
    // ⭐ 第 2 轮**不受影响**
    expect(reg.hasLivePlaceholder('s1', 'char#t2')).toBe(true);
    expect(reg.isProcessing('s1')).toBe(true);
  });

  it('⭐⭐ endTurn 的 msgId 不匹配 ⇒ **不动**那一轮', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1' });
    reg.endTurn('s1', 'char#t1', 'somebody-elses-id');
    expect(reg.hasLivePlaceholder('s1', 'char#t1')).toBe(true);
  });

  it('⭐⭐ 最后一轮结束 ⇒ 条目结束（isProcessing 归 false）', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1' });
    reg.endTurn('s1', 'char#t1', 'm1');
    expect(reg.isProcessing('s1')).toBe(false);
    expect(reg.getEntry('s1')).toBeUndefined();
  });

  it('⭐⭐⭐ abort 停掉**所有**在跑的轮次', async () => {
    const reg = fresh();
    const abort1 = vi.fn(() => ({ cancelled: true }));
    const abort2 = vi.fn(() => ({ cancelled: true }));
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1', aborter: abort1 });
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t2', msgId: 'm2', aborter: abort2 });
    await reg.abort('s1');
    expect(abort1).toHaveBeenCalledTimes(1);
    expect(abort2).toHaveBeenCalledTimes(1);
    expect(reg.hasLivePlaceholder('s1', 'char#t1')).toBe(false);
    expect(reg.hasLivePlaceholder('s1', 'char#t2')).toBe(false);
  });

  it('⭐⭐⭐ 同内容重发判据：同会话有同指纹的活轮 ⇒ 命中', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1', fingerprint: 'fp-A' });
    expect(reg.hasLiveTurnWithFingerprint('s1', 'fp-A')).toBe(true);
    expect(reg.hasLiveTurnWithFingerprint('s1', 'fp-B')).toBe(false);
    // 别的会话不受影响
    expect(reg.hasLiveTurnWithFingerprint('s2', 'fp-A')).toBe(false);
  });

  it('⭐⭐ 轮次结束后 ⇒ 同指纹不再命中（用户可以再发同样的内容）', () => {
    const reg = fresh();
    reg.beginTurn({ sessionId: 's1', moduleKey: 'char#t1', msgId: 'm1', fingerprint: 'fp-A' });
    reg.endTurn('s1', 'char#t1', 'm1');
    expect(reg.hasLiveTurnWithFingerprint('s1', 'fp-A')).toBe(false);
  });

  it('⭐⭐ 回归：`register()` 的「覆盖」语义**不变**（CEO 路径靠它）', () => {
    const reg = fresh();
    const abort1 = vi.fn();
    reg.register({ sessionId: 's1', aborter: abort1, placeholder: { moduleKey: 'ceo', msgId: 'm1' } });
    reg.register({ sessionId: 's1', aborter: vi.fn(), placeholder: { moduleKey: 'ceo', msgId: 'm2' } });
    // ⭐ 旧轮被杀掉（CEO 路径的既有行为）
    expect(abort1).toHaveBeenCalledTimes(1);
    expect(reg.getPlaceholder('s1', 'ceo')?.msgId).toBe('m2');
  });
});
