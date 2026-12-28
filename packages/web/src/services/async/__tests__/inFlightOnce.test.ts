/**
 * services/async/__tests__/inFlightOnce.test.ts — v1.0.36 / plan 139
 *
 * 「在飞只允许一个」原语的**纯单测**（不依赖任何 mock / store / 网络）。
 *
 * ⭐ 为什么要单独测它（而不是在 store 层测）：
 *   在 store 层测「并发派发只跑一遍」，判据得数「会话正文被拉了几遍」⇒
 *   而那个计数点（被测模块里的 `await import(...)`）**拿不到稳定的 mock**
 *   ⇒ 计数只数到一半 ⇒ **量具对真实放大失明**（plan 139 连踩三轮的坑）。
 *   ⇒ 把「拿执行权」抽成纯原语 ⇒ 这里可以**确定性地**测它；
 *   调用点是否正确接线，由 plan 139 的接线守卫（源码级）+ 真机端到端量兜底。
 */
import { describe, expect, test } from 'vitest';
import { createInFlightOnce } from '../inFlightOnce';

describe('inFlightOnce（plan 139）', () => {
  test('T1 ⭐ 第一次拿到执行权，第二次拿不到（并发只跑一个）', () => {
    const gate = createInFlightOnce();
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(false);
    expect(gate.tryAcquire()).toBe(false);
    expect(gate.isHeld()).toBe(true);
  });

  test('T2 ⭐ 释放之后可以再拿（串行刷新不被误伤）', () => {
    const gate = createInFlightOnce();
    expect(gate.tryAcquire()).toBe(true);
    gate.release();
    expect(gate.isHeld()).toBe(false);
    expect(gate.tryAcquire()).toBe(true);
  });

  test('T3 release 幂等（多释放不会把状态弄坏）', () => {
    const gate = createInFlightOnce();
    gate.release();
    gate.release();
    expect(gate.tryAcquire()).toBe(true);
    gate.release();
    gate.release();
    expect(gate.tryAcquire()).toBe(true);
  });

  test('T4 两个闸互相独立（不同调用点各有一份额度）', () => {
    const a = createInFlightOnce();
    const b = createInFlightOnce();
    expect(a.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(true);
  });
});
