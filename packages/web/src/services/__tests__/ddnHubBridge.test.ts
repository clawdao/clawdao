import { describe, it, expect } from 'vitest';
import { createDdnHubBridge, DEFAULT_PRIVACY } from '../ddnHubBridge';

describe('createDdnHubBridge', () => {
  it('returns null account when not signed in', async () => {
    const bridge = createDdnHubBridge();
    const acc = await bridge.account.getCurrent();
    expect(acc).toBeNull();
  });

  it('signs in and caches account', async () => {
    const bridge = createDdnHubBridge();
    const acc = await bridge.account.signIn('alice@example.com', 'pw');
    expect(acc.email).toBe('alice@example.com');
    const current = await bridge.account.getCurrent();
    expect(current?.email).toBe('alice@example.com');
  });

  it('signs out and clears cache', async () => {
    const bridge = createDdnHubBridge();
    await bridge.account.signIn('alice@example.com', 'pw');
    await bridge.account.signOut();
    expect(await bridge.account.getCurrent()).toBeNull();
  });

  it('lists products with optional filter', async () => {
    const bridge = createDdnHubBridge();
    const all = await bridge.products.list();
    expect(all.length).toBeGreaterThan(0);
    const agents = await bridge.products.list({ category: 'agent' });
    expect(agents.every((p) => p.category === 'agent')).toBe(true);
  });

  it('submits feedback', async () => {
    const bridge = createDdnHubBridge();
    const fb = await bridge.feedback.submit({ type: 'bug', title: 'X', body: 'broken' });
    expect(fb.id).toBeDefined();
    expect(fb.status).toBe('open');
    const all = await bridge.feedback.list();
    expect(all.length).toBe(1);
  });

  it('gets latest update info', async () => {
    const bridge = createDdnHubBridge();
    const u = await bridge.updates.getLatest();
    expect(u?.version).toBeDefined();
  });

  it('manages privacy config', async () => {
    const bridge = createDdnHubBridge();
    const initial = await bridge.privacy.get();
    expect(initial).toEqual(DEFAULT_PRIVACY);
    const updated = await bridge.privacy.set({ shareUsage: true });
    expect(updated.shareUsage).toBe(true);
    const all = await bridge.privacy.get();
    expect(all.shareUsage).toBe(true);
  });

  it('handles push subscription', async () => {
    const bridge = createDdnHubBridge();
    expect(await bridge.push.isSubscribed()).toBe(true);
    await bridge.push.unsubscribe();
    await bridge.push.subscribe();
    expect(await bridge.push.isSubscribed()).toBe(true);
  });

  it('handles sync operations', async () => {
    const bridge = createDdnHubBridge();
    await bridge.sync.push();
    await bridge.sync.pull();
    await bridge.sync.resolve();
  });

  it('handles recommendations fetch', async () => {
    const bridge = createDdnHubBridge();
    const recs = await bridge.recommendations.fetch();
    expect(Array.isArray(recs)).toBe(true);
  });
});
