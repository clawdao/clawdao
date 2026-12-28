/**
 * v1.0.29 — LegacyV1Adapter shim tests.
 *
 * The shim is temporary: it adapts the 8 v1 `PlatformAdapter`
 * implementations to v2 so the new IMGatewayCore can drive them
 * uniformly. Each test in this file corresponds to one conversion
 * seam between v1 and v2.
 *
 * Run with: `yarn test` (Node 22's built-in test runner).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { LegacyV1Adapter } from '../legacyV1Shim.js';
import type { Request, Response } from 'express';
import type { AdapterStartOptions } from '../adapter.js';
import type { PlatformAdapter as V2Adapter } from '../adapter.js';
import type { NormalizedMessage, SendResult } from '../types.js';

// ── V1 stub helpers ─────────────────────────────────────

interface V1Msg {
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName?: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
  groupName?: string;
  isMentioned?: boolean;
  metadata?: Record<string, unknown>;
}

interface V1Adapter {
  name: string;
  validate(config: Record<string, unknown>): boolean;
  init(config: Record<string, unknown>): Promise<{ success: boolean; error?: string; webhookPath?: string }>;
  parseWebhook(req: Request): Promise<V1Msg | { challenge: string } | null>;
  sendReply(
    config: Record<string, unknown>,
    conversationId: string,
    content: string,
    options?: Record<string, unknown>,
  ): Promise<boolean>;
  sendStreamReply?: (
    config: Record<string, unknown>,
    conversationId: string,
    streamId: string,
    content: string,
    finish: boolean,
  ) => Promise<boolean>;
  startPolling?: (
    config: Record<string, unknown>,
    onMessage: (msg: V1Msg) => void,
    onError?: (err: { errcode: number; errmsg: string; phase: 'auth' | 'protocol' }) => void,
  ) => Promise<() => void>;
}

function makeV1Stub(overrides: Partial<V1Adapter> = {}): V1Adapter {
  return {
    name: 'stub',
    validate: () => true,
    init: async () => ({ success: true, webhookPath: '/webhook/stub' }),
    parseWebhook: async () => null,
    sendReply: async () => true,
    ...overrides,
  };
}

function makeReq(body: unknown): Request {
  return { body } as unknown as Request;
}

interface ResWrapper {
  res: Response;
  /** Read the captured status code at the time of call. */
  status(): number;
  /** Read the captured JSON body at the time of call. */
  jsonBody(): unknown;
}

function makeRes(): ResWrapper {
  let status = 200;
  let jsonBody: unknown = null;
  const res = {
    status(s: number) {
      status = s;
      return this;
    },
    json(b: unknown) {
      jsonBody = b;
      return this;
    },
  } as unknown as Response;
  // We don't return `{ res, status, jsonBody }` because destructuring
  // would snapshot the values at the time of destructuring; the
  // tests want to read the captured values AFTER `handleWebhook`
  // has called res.status()/res.json(). A pair of getter methods
  // is the simplest way to keep the closure live.
  return {
    res,
    status: () => status,
    jsonBody: () => jsonBody,
  };
}

function makeShim(v1: V1Adapter): { shim: V2Adapter; hooks: AdapterStartOptions; inbound: NormalizedMessage[]; pollingStopCalls: number; authErrors: Array<{ errcode?: number; errmsg: string; phase: 'auth' | 'protocol' }> } {
  const inbound: NormalizedMessage[] = [];
  const authErrors: Array<{ errcode?: number; errmsg: string; phase: 'auth' | 'protocol' }> = [];
  let pollingStopCalls = 0;
  const hooks: AdapterStartOptions = {
    onMessage: (m) => inbound.push(m),
    onError: (e) => authErrors.push(e),
  };
  const shim = new LegacyV1Adapter(v1 as ConstructorParameters<typeof LegacyV1Adapter>[0]) as unknown as V2Adapter;
  // Decorate the shim's onError forwarding so we can also probe startPolling
  // end-of-life — we need the same onMessage callback in the shim's
  // start, so this is double-tracking the polling stop counter via a
  // custom v1 stub.
  return { shim, hooks, inbound, pollingStopCalls, authErrors };
}

// ── Tests ──────────────────────────────────────────────

describe('LegacyV1Adapter — v1 → v2 shape', () => {
  it('exposes the v1 name as v2 name', () => {
    const { shim } = makeShim(makeV1Stub({ name: 'dingtalk' }));
    assert.equal(shim.name, 'dingtalk');
  });

  it('streamUpgrade capability reflects whether v1 has sendStreamReply', () => {
    const without = makeShim(makeV1Stub());
    assert.equal(without.shim.capabilities.streamUpgrade, false);

    const withStream = makeShim(makeV1Stub({
      sendStreamReply: async () => true,
    }));
    assert.equal(withStream.shim.capabilities.streamUpgrade, true);
  });
});

describe('LegacyV1Adapter — validate / init', () => {
  it('validate delegates to v1', () => {
    let called = false;
    const v1 = makeV1Stub({
      validate: (cfg) => { called = true; return cfg.ok === true; },
    });
    const { shim } = makeShim(v1);
    assert.equal(shim.validate({ ok: true }), true);
    assert.equal(shim.validate({ ok: false }), false);
    assert.equal(called, true);
  });

  it('init returns the v1 init result and stashes config + webhookPath', async () => {
    const { shim } = makeShim(makeV1Stub());
    const result = await shim.init({ token: 'x', secret: 'y' });
    assert.deepEqual(result, { success: true, webhookPath: '/webhook/stub' });
    // The shim exposes the webhookPath publicly for the sidecar to
    // mount the right express route.
    const shimWithHook = shim as unknown as { webhookPath: string | null };
    assert.equal(shimWithHook.webhookPath, '/webhook/stub');
  });

  it('init returns the v1 error if v1 init fails', async () => {
    const v1 = makeV1Stub({
      init: async () => ({ success: false, error: 'bad creds' }),
    });
    const { shim } = makeShim(v1);
    const result = await shim.init({});
    assert.deepEqual(result, { success: false, error: 'bad creds' });
  });
});

describe('LegacyV1Adapter — start / stop', () => {
  it('start() calls v1.startPolling with a v1 message adapter', async () => {
    let startPollingCalled = false;
    let capturedConfig: Record<string, unknown> | null = null;
    const v1 = makeV1Stub({
      startPolling: async (cfg) => {
        startPollingCalled = true;
        capturedConfig = cfg;
        return () => undefined;
      },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({ token: 'tk' });
    await shim.start(hooks);
    assert.equal(startPollingCalled, true);
    assert.equal((capturedConfig as { token?: unknown } | null)?.token, 'tk');
  });

  it('start() is idempotent (second call is a no-op)', async () => {
    let calls = 0;
    const v1 = makeV1Stub({
      startPolling: async () => { calls++; return () => undefined; },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);
    await shim.start(hooks);
    assert.equal(calls, 1);
  });

  it('stop() calls the polling stop handle returned by v1', async () => {
    let stopCalled = false;
    const v1 = makeV1Stub({
      startPolling: async () => () => { stopCalled = true; },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);
    await shim.stop();
    assert.equal(stopCalled, true);
  });

  it('start() works without startPolling (HTTP-only adapter)', async () => {
    const v1 = makeV1Stub({}); // no startPolling
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    // Should not throw.
    await shim.start(hooks);
    await shim.stop();
  });
});

describe('LegacyV1Adapter — handleWebhook', () => {
  it('handles a v1 message and emits a NormalizedMessage via onMessage', async () => {
    const v1Msg: V1Msg = {
      messageId: 'm-1',
      conversationId: 'c-1',
      senderId: 'u-1',
      senderName: 'Alice',
      content: 'hello',
      chatType: 'group',
      timestamp: 1700000000,
      groupName: 'engineering',
      isMentioned: true,
    };
    const v1 = makeV1Stub({
      parseWebhook: async () => v1Msg,
    });
    const { shim, hooks, inbound } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const { res } = makeRes();
    await (shim as unknown as { handleWebhook: (r: Request, s: Response) => Promise<void> }).handleWebhook(makeReq({}), res);

    assert.equal(inbound.length, 1);
    assert.equal(inbound[0].id, 'm-1');
    assert.equal(inbound[0].conversationId, 'c-1');
    assert.equal(inbound[0].senderId, 'u-1');
    assert.equal(inbound[0].content, 'hello');
    assert.equal(inbound[0].chatType, 'group');
    assert.equal(inbound[0].platform, 'stub');
    assert.equal(inbound[0].mentionedSelf, true);
    // groupName was hoisted into metadata (so the runtime / frontend
    // can read it without poking raw).
    assert.equal(inbound[0].metadata?.groupName, 'engineering');
  });

  it('handles a v1 challenge (url_verification) without emitting a message', async () => {
    const v1 = makeV1Stub({
      parseWebhook: async () => ({ challenge: 'abc123' }),
    });
    const { shim, hooks, inbound } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const wrapper = makeRes();
    await (shim as unknown as { handleWebhook: (r: Request, s: Response) => Promise<void> }).handleWebhook(makeReq({}), wrapper.res);

    assert.equal(inbound.length, 0);
    assert.deepEqual(wrapper.jsonBody(), { challenge: 'abc123' });
  });

  it('handles a v1 null (not a message) with 200 + empty ok', async () => {
    const v1 = makeV1Stub({
      parseWebhook: async () => null,
    });
    const { shim, hooks, inbound } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const wrapper = makeRes();
    await (shim as unknown as { handleWebhook: (r: Request, s: Response) => Promise<void> }).handleWebhook(makeReq({}), wrapper.res);

    assert.equal(inbound.length, 0);
    assert.deepEqual(wrapper.jsonBody(), { ok: true });
  });

  it('returns 500 if adapter is not started', async () => {
    const v1 = makeV1Stub();
    const { shim } = makeShim(v1);
    // Note: do not call start()

    const wrapper = makeRes();
    await (shim as unknown as { handleWebhook: (r: Request, s: Response) => Promise<void> }).handleWebhook(makeReq({}), wrapper.res);

    assert.equal(wrapper.status(), 500);
    assert.match((wrapper.jsonBody() as { error: string }).error, /not started/);
  });
});

describe('LegacyV1Adapter — outbound (sendOneShot / sendStreamFrame)', () => {
  it('sendOneShot returns ok=true when v1.sendReply resolves true', async () => {
    const v1 = makeV1Stub({
      sendReply: async () => true,
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result: SendResult = await shim.sendOneShot({
      conversationId: 'c-1',
      content: 'hi',
      format: 'markdown',
    });
    assert.equal(result.ok, true);
    assert.equal(result.accepted, true);
  });

  it('sendOneShot returns ok=false when v1.sendReply resolves false', async () => {
    const v1 = makeV1Stub({
      sendReply: async () => false,
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result = await shim.sendOneShot({ conversationId: 'c-1', content: 'x', format: 'markdown' });
    assert.equal(result.ok, false);
    assert.equal(result.accepted, false);
  });

  it('sendOneShot catches v1.sendReply throw and returns failure', async () => {
    const v1 = makeV1Stub({
      sendReply: async () => { throw new Error('network down'); },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result = await shim.sendOneShot({ conversationId: 'c-1', content: 'x', format: 'markdown' });
    assert.equal(result.ok, false);
    assert.match(result.reason ?? '', /network down/);
  });

  it('sendStreamFrame: v1 without sendStreamReply → fall back to sendReply on finish frame (W3 review parity fix)', async () => {
    // v1 sidecar's _handleAgentStream had this fallback: when the
    // adapter lacked sendStreamReply, the finish frame was
    // delivered as a 1-shot via sendReply so the user still saw
    // the message. The v1 shim must preserve this — otherwise
    // non-streaming platforms (discord / telegram / wechat
    // iLink / feishu / onebot / dingtalk / qq / twitter) all
    // appear to fail their stream sends.
    let sendReplyCalled = false;
    let sendReplyContent = '';
    const v1 = makeV1Stub({
      // no sendStreamReply
      sendReply: async (_cfg, _conv, content) => {
        sendReplyCalled = true;
        sendReplyContent = content;
        return true;
      },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result = await shim.sendStreamFrame({
      conversationId: 'c-1',
      streamId: 's-1',
      content: 'final answer',
      finish: true,
    });
    assert.equal(sendReplyCalled, true, 'fallback should call sendReply');
    assert.equal(sendReplyContent, 'final answer');
    assert.equal(result.ok, true);
    assert.equal(result.accepted, true);
  });

  it('sendStreamFrame: v1 without sendStreamReply → skip non-final frames (no send, ok=true)', async () => {
    // start / update / cancel frames on a non-streaming platform
    // have no surface to upgrade. v1 sidecar skipped them; the
    // shim must return ok=true so the runtime doesn't emit a
    // misleading "failed" status. The finish frame's sendReply
    // is what actually delivers the user-visible message.
    const v1 = makeV1Stub({
      // no sendStreamReply
      sendReply: async () => true,
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    // start frame
    const r1 = await shim.sendStreamFrame({
      conversationId: 'c-1',
      streamId: 's-1',
      content: '🤔 让我想想…',
      finish: false,
    });
    assert.equal(r1.ok, true);
    assert.match(r1.reason ?? '', /non-final/);

    // update frame
    const r2 = await shim.sendStreamFrame({
      conversationId: 'c-1',
      streamId: 's-1',
      content: 'partial',
      finish: false,
    });
    assert.equal(r2.ok, true);
  });

  it('sendStreamFrame: v1 without sendStreamReply → finish frame failure surfaces correctly', async () => {
    // If the 1-shot sendReply also fails, the runtime should
    // see ok=false and emit a 'failed' status (not silently
    // succeed).
    const v1 = makeV1Stub({
      // no sendStreamReply
      sendReply: async () => false,
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result = await shim.sendStreamFrame({
      conversationId: 'c-1',
      streamId: 's-1',
      content: 'final',
      finish: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.accepted, false);
  });

  it('sendStreamFrame delegates to v1.sendStreamReply when present', async () => {
    let captured: { streamId: string; content: string; finish: boolean } | null = null;
    const v1 = makeV1Stub({
      sendStreamReply: async (_cfg, _conv, streamId, content, finish) => {
        captured = { streamId, content, finish };
        return true;
      },
    });
    const { shim, hooks } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);

    const result = await shim.sendStreamFrame({
      conversationId: 'c-1',
      streamId: 's-1',
      content: 'streaming final',
      finish: true,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(captured, { streamId: 's-1', content: 'streaming final', finish: true });
  });
});

describe('LegacyV1Adapter — startPolling onError forwarding', () => {
  it('forwards v1 onError to v2 options.onError', async () => {
    const v1 = makeV1Stub({
      startPolling: async (_cfg, _onMsg, onError) => {
        // Simulate the v1 adapter detecting a bad credential and
        // calling onError.
        onError?.({ errcode: 853000, errmsg: 'invalid bot_id or secret', phase: 'auth' });
        return () => undefined;
      },
    });
    const { shim, hooks, authErrors } = makeShim(v1);
    await shim.init({});
    await shim.start(hooks);
    assert.equal(authErrors.length, 1);
    assert.equal(authErrors[0].errcode, 853000);
    assert.equal(authErrors[0].phase, 'auth');
    assert.match(authErrors[0].errmsg, /invalid bot_id/);
  });
});
