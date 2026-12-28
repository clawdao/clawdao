/**
 * services/chat/__tests__/send-guard.test.ts — v1.0.34 / plan 105 G1
 *
 * 守卫的命题：**一次用户意图 ⇒ 一次派发**。
 *
 * 真机 2026-11-10 10:22（`~/.clawdao/logs/agent-server.log`）：
 * 用户点了一次发送 ⇒ **9ms 内 7 次 payload 逐字相同**的
 * `POST /api/employee/<id>/prompt` ⇒ sidecar 与客户端一起卡死。
 *
 * ⇒ 这道守卫量的不是「用户有没有手抖」，而是「**闸门本身**能不能挡住重入」。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SendGuard, fingerprintOf } from '../send-guard';

describe('plan 105 G1 —— 发送幂等闸门', () => {
  let guard: SendGuard;

  beforeEach(() => {
    guard = new SendGuard();
  });

  it('⭐⭐⭐ 同会话 + 同内容在飞 ⇒ 判重（**不许**发第二条）', () => {
    const fp = fingerprintOf('继续瘦身：169 张未被引用的图片');
    expect(guard.begin('s1', fp).proceed).toBe(true);
    // ⭐ 这就是真机那 7 次里的第 2~7 次
    for (let i = 0; i < 6; i++) {
      const d = guard.begin('s1', fp);
      expect(d.proceed).toBe(false);
      expect(d.reason).toBe('duplicate');
    }
    expect(guard.inflightCount('s1')).toBe(1);
  });

  it('⭐⭐ 同会话 + **不同**内容 ⇒ 放行（用户 legitimately 追加问题）', () => {
    expect(guard.begin('s1', fingerprintOf('第一条')).proceed).toBe(true);
    expect(guard.begin('s1', fingerprintOf('第二条')).proceed).toBe(true);
    expect(guard.inflightCount('s1')).toBe(2);
  });

  it('⭐⭐ 不同会话 + 同内容 ⇒ 互不影响', () => {
    const fp = fingerprintOf('同一条');
    expect(guard.begin('s1', fp).proceed).toBe(true);
    expect(guard.begin('s2', fp).proceed).toBe(true);
  });

  it('⭐⭐ 轮次结束（end）⇒ 同样的内容**可以**再发', () => {
    const fp = fingerprintOf('可以重发');
    expect(guard.begin('s1', fp).proceed).toBe(true);
    expect(guard.begin('s1', fp).proceed).toBe(false);
    guard.end('s1', fp);
    expect(guard.begin('s1', fp).proceed).toBe(true);
    expect(guard.inflightCount('s1')).toBe(1);
  });

  it('⭐⭐ endSession 清掉该会话全部占用', () => {
    guard.begin('s1', fingerprintOf('a'));
    guard.begin('s1', fingerprintOf('b'));
    expect(guard.inflightCount('s1')).toBe(2);
    guard.endSession('s1');
    expect(guard.inflightCount('s1')).toBe(0);
    expect(guard.begin('s1', fingerprintOf('a')).proceed).toBe(true);
  });

  it('⭐⭐ 指纹：空白归一化 ⇒ 同一句话算同一条', () => {
    expect(fingerprintOf('  你好  世界 ')).toBe(fingerprintOf('你好 世界'));
  });

  it('⭐⭐ 指纹：附件不同 ⇒ 不同内容（不该被判重）', () => {
    const withImg = fingerprintOf('看图', ['att-1']);
    const withOtherImg = fingerprintOf('看图', ['att-2']);
    const noImg = fingerprintOf('看图', []);
    expect(withImg).not.toBe(withOtherImg);
    expect(withImg).not.toBe(noImg);
  });

  it('⭐⭐ 指纹：内容不同 ⇒ 不同指纹', () => {
    expect(fingerprintOf('a')).not.toBe(fingerprintOf('b'));
  });
});
