/**
 * v1.0.29 — IMGatewayCore integration tests.
 *
 * Uses Node 22's built-in `node:test` + `node:assert` (zero
 * dependency on vitest — the workspace's vite version conflicts
 * with vitest 5 and we don't need vitest's mock or watch for
 * this suite). Run with:
 *
 *   yarn test
 *
 * which invokes `node --import tsx --test src/core/__tests__/*.test.ts`.
 *
 * Each test exercises one path through the runtime:
 *   - inbound message dispatch (adapter → hooks)
 *   - 1-shot send: success / retry / dedup / failure
 *   - stream send: start / update / finish / cancel
 *   - lifecycle: start / stop / restart
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { IMGatewayCore } from '../runtime.js';
import { OutboundDedup } from '../dedup.js';
import { MemoryStatusSink } from '../status.js';
import { MockAdapter } from './mockAdapter.js';
import type { NormalizedMessage, RuntimeHooks } from '../runtime.js';
import type { OutboundMessageEvent, OutboundStreamEvent } from '../types.js';

// ── Helpers ──────────────────────────────────────────────

function makeInbound(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    senderId: 'user-1',
    content: 'hello',
    chatType: 'direct',
    timestamp: Date.now(),
    platform: 'mock',
    ...overrides,
  };
}

interface CoreHandles {
  core: IMGatewayCore;
  adapter: MockAdapter;
  hooks: RuntimeHooks;
  status: MemoryStatusSink;
  dedup: OutboundDedup;
  inbound: NormalizedMessage[];
}

function makeCore(opts: {
  adapter?: MockAdapter;
  dedupWindow?: number;
  retryDelays?: number[];
} = {}): CoreHandles {
  const adapter = opts.adapter ?? new MockAdapter();
  const inbound: NormalizedMessage[] = [];
  const hooks: RuntimeHooks = {
    publishInbound: (m) => inbound.push(m),
    log: () => undefined,
  };
  const status = new MemoryStatusSink();
  const dedup = new OutboundDedup(opts.dedupWindow ?? 30_000);
  const retry = opts.retryDelays
    ? { maxAttempts: opts.retryDelays.length, delays: opts.retryDelays }
    : undefined;
  const core = new IMGatewayCore(adapter, {}, hooks, status, dedup, retry);
  return { core, adapter, hooks, status, dedup, inbound };
}

// ── Lifecycle ────────────────────────────────────────────

describe('IMGatewayCore — lifecycle', () => {
  it('start() runs validate → init → adapter.start', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    assert.equal(adapter.isStarted(), true);
    assert.deepEqual(adapter.lifecycle, ['init', 'start']);
    assert.equal(core.isRunning(), true);
  });

  it('start() throws if validate() returns false', async () => {
    const { core, adapter } = makeCore();
    adapter.validate = () => false;
    await assert.rejects(core.start(), /validate\(\) returned false/);
    assert.equal(core.isRunning(), false);
  });

  it('start() throws if init() reports failure', async () => {
    const { core, adapter } = makeCore();
    adapter.init = async () => ({ success: false, error: 'bad creds' });
    await assert.rejects(core.start(), /bad creds/);
    assert.equal(core.isRunning(), false);
  });

  it('adapter.start() throw must not permanently gate inbound (reconnect case)', async () => {
    const { core, adapter, inbound } = makeCore();
    const originalStart = adapter.start.bind(adapter);
    adapter.start = async (options) => {
      await originalStart(options);
      throw new Error('onReady timeout');
    };

    await assert.rejects(core.start(), /onReady timeout/);
    // 错误照常抛给上层，但已绑定的 hook 仍然接得住后续重连消息。
    assert.equal(core.isRunning(), true);
    adapter.pushInbound(makeInbound({ id: 'after-reconnect' }));
    assert.equal(inbound.length, 1);
    assert.equal(inbound[0].id, 'after-reconnect');
  });

  it('start() twice is idempotent (second call is a no-op)', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    await core.start();
    assert.equal(adapter.lifecycle.filter((s) => s === 'init').length, 1);
  });

  it('stop() calls adapter.stop() and clears running flag', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    await core.stop();
    assert.equal(adapter.isStopped(), true);
    assert.equal(core.isRunning(), false);
  });

  it('stop() is a no-op if not started', async () => {
    const { core, adapter } = makeCore();
    await core.stop();
    assert.deepEqual(adapter.lifecycle, []);
  });
});

// ── Inbound ──────────────────────────────────────────────

describe('IMGatewayCore — inbound dispatch', () => {
  it('forwards adapter.onMessage to hooks.publishInbound', async () => {
    const { core, adapter, inbound } = makeCore();
    await core.start();
    const msg = makeInbound({ id: 'incoming-1', content: 'hi' });
    adapter.pushInbound(msg);
    assert.equal(inbound.length, 1);
    assert.equal(inbound[0], msg);
  });

  it('drops inbound when core is not running (post-stop)', async () => {
    const { core, adapter, inbound } = makeCore();
    await core.start();
    await core.stop();
    // After stop, adapter has cleared its startOpts — pushInbound
    // would throw, which is the protection. The runtime's
    // contract: post-stop inbound is dropped.
    assert.throws(() => adapter.pushInbound(makeInbound()), /start\(\) not called/);
    assert.equal(inbound.length, 0);
  });
});

// ── Outbound 1-shot ──────────────────────────────────────

describe('IMGatewayCore — sendOneShot', () => {
  it('emits sending → sent on success', async () => {
    const { core, adapter, status } = makeCore();
    await core.start();
    const event: OutboundMessageEvent = {
      platform: 'mock',
      conversationId: 'conv-1',
      content: 'hello',
    };
    const result = await core.sendOneShot(event);
    assert.equal(result.ok, true);
    assert.equal(adapter.oneShotCalls.length, 1);
    assert.deepEqual(adapter.oneShotCalls[0], {
      conversationId: 'conv-1',
      content: 'hello',
      format: 'markdown',
      accountId: undefined,
    });
    assert.deepEqual(status.events.map((e) => e.status), ['sending', 'sent']);
    assert.equal(status.events[0].attempt, 1);
  });

  it('retries on failure (2 fails then success)', async () => {
    let n = 0;
    const adapter = new MockAdapter({
      oneShot: () => {
        n++;
        if (n < 3) return { ok: false, accepted: false, reason: `transient ${n}` };
        return { ok: true, accepted: true };
      },
    });
    const { core, status } = makeCore({ adapter, retryDelays: [0, 0, 0] });
    await core.start();
    const result = await core.sendOneShot({
      platform: 'mock',
      conversationId: 'conv-1',
      content: 'hello',
    });
    assert.equal(result.ok, true);
    assert.equal(adapter.oneShotCalls.length, 3);
    // The runtime reports a 'failed' status for every failed
    // attempt (not just the final one) so the IM settings panel
    // shows the operator each retry's outcome. The final 'sent'
    // event overrides the visual after the last attempt.
    assert.equal(status.events.filter((e) => e.status === 'sending').length, 3);
    assert.equal(status.events.filter((e) => e.status === 'failed').length, 2);
    assert.equal(status.events.filter((e) => e.status === 'sent').length, 1);
  });

  it('emits failed after all retries exhausted', async () => {
    const adapter = new MockAdapter({
      oneShot: () => ({ ok: false, accepted: false, reason: 'permanent' }),
    });
    const { core, status } = makeCore({ adapter, retryDelays: [0, 0, 0] });
    await core.start();
    const result = await core.sendOneShot({
      platform: 'mock',
      conversationId: 'conv-1',
      content: 'hello',
    });
    assert.equal(result.ok, false);
    assert.equal(adapter.oneShotCalls.length, 3);
    const failed = status.events.find((e) => e.status === 'failed');
    assert.ok(failed);
    assert.match(failed!.reason ?? '', /permanent/);
  });

  it('skips if dedup window hit (same conv + content within window)', async () => {
    const { core, adapter, status } = makeCore({ dedupWindow: 60_000 });
    await core.start();
    const event: OutboundMessageEvent = {
      platform: 'mock',
      conversationId: 'conv-1',
      content: 'same message',
    };
    const r1 = await core.sendOneShot(event);
    assert.equal(r1.ok, true);
    assert.equal(adapter.oneShotCalls.length, 1);
    const r2 = await core.sendOneShot(event);
    assert.equal(r2.ok, false);
    assert.match(r2.reason ?? '', /duplicate/);
    assert.equal(adapter.oneShotCalls.length, 1);
    const skipped = status.events.find((e) => e.status === 'skipped');
    assert.ok(skipped);
    assert.match(skipped!.reason ?? '', /duplicate/);
  });

  it('does NOT dedup different content (same conv)', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    await core.sendOneShot({ platform: 'mock', conversationId: 'c', content: 'a' });
    await core.sendOneShot({ platform: 'mock', conversationId: 'c', content: 'b' });
    assert.equal(adapter.oneShotCalls.length, 2);
  });

  it('does NOT dedup different conversations (same content)', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    await core.sendOneShot({ platform: 'mock', conversationId: 'c1', content: 'a' });
    await core.sendOneShot({ platform: 'mock', conversationId: 'c2', content: 'a' });
    assert.equal(adapter.oneShotCalls.length, 2);
  });

  it('skips and emits skipped if conversationId missing', async () => {
    const { core, adapter, status } = makeCore();
    await core.start();
    const result = await core.sendOneShot({
      platform: 'mock',
      conversationId: '',
      content: 'hi',
    });
    assert.equal(result.ok, false);
    assert.match(result.reason ?? '', /missing/);
    assert.equal(adapter.oneShotCalls.length, 0);
    const skipped = status.events.find((e) => e.status === 'skipped');
    assert.ok(skipped);
  });
});

// ── Outbound stream ─────────────────────────────────────

describe('IMGatewayCore — sendStreamFrame', () => {
  it('emits sending → sent for a finish frame', async () => {
    const { core, adapter, status } = makeCore();
    await core.start();
    const event: OutboundStreamEvent = {
      platform: 'mock',
      conversationId: 'c',
      streamId: 's-1',
      op: 'finish',
      content: 'final',
    };
    const result = await core.sendStreamFrame(event);
    assert.equal(result.ok, true);
    assert.equal(adapter.streamCalls.length, 1);
    assert.deepEqual(adapter.streamCalls[0], {
      conversationId: 'c',
      streamId: 's-1',
      content: 'final',
      finish: true,
    });
    const last = status.events[status.events.length - 1];
    assert.equal(last.status, 'sent');
  });

  it('emits sending for a non-finish frame (intermediate update)', async () => {
    const { core, status } = makeCore();
    await core.start();
    await core.sendStreamFrame({
      platform: 'mock',
      conversationId: 'c',
      streamId: 's-1',
      op: 'update',
      content: 'partial',
    });
    const last = status.events[status.events.length - 1];
    assert.equal(last.status, 'sending');
  });

  it('cancel op converts to finish=true at the adapter level', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    await core.sendStreamFrame({
      platform: 'mock',
      conversationId: 'c',
      streamId: 's-1',
      op: 'cancel',
      content: '',
    });
    assert.equal(adapter.streamCalls.length, 1);
    assert.equal(adapter.streamCalls[0].finish, true);
  });

  it('bypasses dedup (stream frames fire in rapid succession)', async () => {
    const { core, adapter } = makeCore();
    await core.start();
    const base = { platform: 'mock', conversationId: 'c', streamId: 's' };
    await core.sendStreamFrame({ ...base, op: 'start', content: 'a' });
    await core.sendStreamFrame({ ...base, op: 'update', content: 'a' });
    await core.sendStreamFrame({ ...base, op: 'finish', content: 'a' });
    assert.equal(adapter.streamCalls.length, 3);
  });

  it('emits failed when adapter returns ok=false', async () => {
    const adapter = new MockAdapter({
      stream: () => ({ ok: false, accepted: false, reason: 'server rejected' }),
    });
    const { core, status } = makeCore({ adapter });
    await core.start();
    const result = await core.sendStreamFrame({
      platform: 'mock',
      conversationId: 'c',
      streamId: 's',
      op: 'finish',
      content: 'final',
    });
    assert.equal(result.ok, false);
    const failed = status.events.find((e) => e.status === 'failed');
    assert.ok(failed);
    assert.match(failed!.reason ?? '', /server rejected/);
  });

  it('emits failed when adapter throws', async () => {
    const adapter = new MockAdapter({
      stream: () => {
        throw new Error('connection reset');
      },
    });
    const { core, status } = makeCore({ adapter });
    await core.start();
    const result = await core.sendStreamFrame({
      platform: 'mock',
      conversationId: 'c',
      streamId: 's',
      op: 'finish',
      content: 'final',
    });
    assert.equal(result.ok, false);
    const failed = status.events.find((e) => e.status === 'failed');
    assert.ok(failed);
    assert.match(failed!.reason ?? '', /threw/);
    assert.match(failed!.reason ?? '', /connection reset/);
  });

  it('skips if streamId missing', async () => {
    const { core, adapter, status } = makeCore();
    await core.start();
    const result = await core.sendStreamFrame({
      platform: 'mock',
      conversationId: 'c',
      streamId: '',
      op: 'finish',
      content: 'final',
    });
    assert.equal(result.ok, false);
    assert.equal(adapter.streamCalls.length, 0);
    assert.ok(status.events.find((e) => e.status === 'skipped'));
  });
});

// ── Capability fallback (Plan 041 KR1 / KR2 — the v1.0.29
//    three bugs all disappear under the runtime). ──────────

describe('IMGatewayCore — v1.0.29 bug regression', () => {
  it('a 1-shot send that succeeds exactly once never trips retry / dedup', async () => {
    // Pre-v1.0.29: 5s timeout resolved(true) made sendReply
    // "succeed" even when the server had rejected. After: only
    // adapter.ok=true is treated as success, and dedup is keyed
    // on (conv, content) so the same content in the same conv
    // within 30s is a no-op.
    const adapter = new MockAdapter({
      oneShot: () => ({ ok: true, accepted: true }),
    });
    const { core, status } = makeCore({ adapter, dedupWindow: 30_000 });
    await core.start();
    for (let i = 0; i < 5; i++) {
      await core.sendOneShot({ platform: 'mock', conversationId: 'c', content: 'same' });
    }
    assert.equal(adapter.oneShotCalls.length, 1);
    assert.equal(status.events.filter((e) => e.status === 'sending').length, 1);
    assert.equal(status.events.filter((e) => e.status === 'sent').length, 1);
    assert.equal(status.events.filter((e) => e.status === 'skipped').length, 4);
  });

  it('a flaky send (1 fail, 2 success) reports the final success, not the failure', async () => {
    // Pre-v1.0.29: the first 40008 error was reported as
    // "sent succeeded" because the 5s timeout resolved(true). After:
    // the runtime waits for the adapter to return a real ok and
    // only emits a "sent" event on the successful attempt.
    let n = 0;
    const adapter = new MockAdapter({
      oneShot: () => {
        n++;
        if (n === 1) return { ok: false, accepted: false, errcode: 40008, reason: 'invalid message type' };
        return { ok: true, accepted: true };
      },
    });
    const { core, status } = makeCore({ adapter, retryDelays: [0, 0, 0] });
    await core.start();
    const result = await core.sendOneShot({
      platform: 'mock',
      conversationId: 'c',
      content: 'hello',
    });
    assert.equal(result.ok, true);
    // We DO log 1 'failed' (the first attempt that errored with 40008),
    // plus 1 'sent' (the second attempt that succeeded). The IM
    // settings panel uses the *last* status to color the badge;
    // the in-between 'failed' lets the operator see the retry happened.
    const failed = status.events.filter((e) => e.status === 'failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].errcode, 40008);
    assert.equal(status.events.filter((e) => e.status === 'sent').length, 1);
  });
});
