import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getBehaviorTracker,
  _resetForTest,
  _setBehaviorSenderForTests,
  type AuditPayload,
} from '../behavior';

/**
 * ⭐ v1.0.33（plan 061 W1）起，tracker **有真实出口**了
 * （改造前 `flush()` 是 no-op，事件记完就丢 ⇒ 属 plan 061 §1.5 P-5 的僵尸基建）。
 * ⇒ 这些用例现在要验「**发出去没有**」，而不只是「记进内存没有」。
 */
describe('BehaviorTracker', () => {
  let sent: AuditPayload[] = [];

  beforeEach(() => {
    _resetForTest();
    sent = [];
    // 注入假发送器 ⇒ 不去碰真的 sidecar（也不依赖 Tauri runtime）。
    _setBehaviorSenderForTests(async (payload) => {
      sent.push(payload);
    });
  });

  it('records events when opted in', () => {
    const t = getBehaviorTracker();
    t.setOptIn(true);
    t.track({ type: 'app_open', properties: { version: '1.0.22' } });
    const events = (t as unknown as { getEvents(): unknown[] }).getEvents() as Array<{ type: string }>;
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('app_open');
  });

  it('does not record when opted out', () => {
    const t = getBehaviorTracker();
    t.setOptIn(false);
    t.track({ type: 'app_open', properties: {} });
    const events = (t as unknown as { getEvents(): unknown[] }).getEvents() as unknown[];
    expect(events.length).toBe(0);
  });

  it('isOptIn returns the current state', () => {
    const t = getBehaviorTracker();
    expect(t.isOptIn()).toBe(true);
    t.setOptIn(false);
    expect(t.isOptIn()).toBe(false);
  });

  it('setUserProperty is no-op when opted out', () => {
    const t = getBehaviorTracker();
    t.setOptIn(false);
    t.setUserProperty('foo', 'bar');
    const props = (t as unknown as { getUserProps(): Record<string, string> }).getUserProps();
    expect(props['foo']).toBeUndefined();
  });

  it('setUserProperty stores when opted in', () => {
    const t = getBehaviorTracker();
    t.setUserProperty('foo', 'bar');
    const props = (t as unknown as { getUserProps(): Record<string, string> }).getUserProps();
    expect(props['foo']).toBe('bar');
  });

  it('caps event buffer at maxBuffer', () => {
    const t = getBehaviorTracker();
    const internal = t as unknown as { events: unknown[]; maxBuffer: number };
    for (let i = 0; i < internal.maxBuffer + 100; i++) {
      t.track({ type: 'page_view', properties: { i } });
    }
    expect(internal.events.length).toBeLessThanOrEqual(internal.maxBuffer);
  });

  // ── v1.0.33 新增：真实出口 ────────────────────────────────────────────

  it('⭐ track ⇒ 立刻发出去（写穿，不等 flush）', async () => {
    const t = getBehaviorTracker();
    t.track({ type: 'page_view', properties: { page: 'boss.app' } });
    // 写穿是 fire-and-forget ⇒ 让微任务队列跑一下。
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe('page_view');
    expect(sent[0].target).toBe('boss.app');
    expect(sent[0].status).toBe('ok');
  });

  it('⭐ target 依次取 target / page / app_id', async () => {
    const t = getBehaviorTracker();
    t.track({ type: 'session_start', properties: { target: 'T' } });
    t.track({ type: 'page_view', properties: { page: 'P' } });
    t.track({ type: 'app_switch', properties: { app_id: 'A' } });
    t.track({ type: 'session_end', properties: { other: 1 } });
    await Promise.resolve();
    expect(sent.map((s) => s.target)).toEqual(['T', 'P', 'A', '']);
  });

  it('⭐ 发送失败 ⇒ 进 pending，flush 重试', async () => {
    let fail = true;
    _setBehaviorSenderForTests(async (payload) => {
      if (fail) throw new Error('sidecar down');
      sent.push(payload);
    });
    const t = getBehaviorTracker();
    t.track({ type: 'page_view', properties: { page: 'X' } });
    await Promise.resolve();
    await Promise.resolve();
    expect((t as unknown as { getPending(): unknown[] }).getPending()).toHaveLength(1);

    fail = false;
    await t.flush();
    expect(sent).toHaveLength(1);
    expect((t as unknown as { getPending(): unknown[] }).getPending()).toHaveLength(0);
  });

  it('⭐ 发送失败也**不影响业务**（track 不抛）', async () => {
    _setBehaviorSenderForTests(async () => {
      throw new Error('boom');
    });
    const t = getBehaviorTracker();
    expect(() => t.track({ type: 'app_open', properties: {} })).not.toThrow();
    await Promise.resolve();
  });

  it('⭐ opt-out ⇒ 既不记录也不发送', async () => {
    const t = getBehaviorTracker();
    t.setOptIn(false);
    t.track({ type: 'page_view', properties: { page: 'X' } });
    await Promise.resolve();
    expect(sent).toHaveLength(0);
  });

  it('⭐ flush 在没有待发事件时是空操作（不报错）', async () => {
    const t = getBehaviorTracker();
    await expect(t.flush()).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
  });
});
