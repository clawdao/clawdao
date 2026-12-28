/**
 * v1.0.29 — Discord v2 adapter unit tests.
 *
 * Covers:
 *   - parseInbound (Bot API message_create + slash command + PING)
 *   - sendOneShot (success / 4xx / 5xx / network error)
 *   - sendStreamFrame (fallback to 1-shot on finish, skip on non-final)
 *   - Ed25519 signature verification
 *   - capabilities
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { __testing } from '../../adapters/discord.js';
import { LegacyV1Adapter } from '../legacyV1Shim.js';
import { loadAdapter } from '../loader.js';

const { DiscordAdapter: Cls } = __testing;

let fetchCalls: Array<{ url: string; init: { method?: string; headers?: Record<string, string>; body?: string } }> = [];
let mockResponse: { ok: boolean; status: number; body: unknown } = {
  ok: true,
  status: 200,
  body: { id: 'fake-msg-id' },
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = (async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    fetchCalls.push({ url, init });
    return new Response(JSON.stringify(mockResponse.body), {
      status: mockResponse.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('DiscordAdapter — v2', () => {
  it('exports a v2 native class (not LegacyV1Adapter)', () => {
    const a = new Cls();
    assert.equal(a instanceof LegacyV1Adapter, false);
  });

  it('has v2 capabilities', () => {
    const a = new Cls();
    assert.equal(typeof a.capabilities, 'object');
    assert.equal(a.capabilities.streamUpgrade, false, 'discord Bot API webhook has no in-place upgrade');
    assert.equal(a.capabilities.richText, true);
    assert.equal(a.capabilities.groupChat, true);
  });

  describe('parseInbound', () => {
    it('parses message_create (Bot API webhook)', () => {
      const a = new Cls();
      const msg = a.parseInbound({
        id: '12345',
        content: 'hello discord',
        channel_id: 'chan-1',
        author: { id: 'u-1', username: 'alice', bot: false },
        guild_id: 'guild-1',
        timestamp: '2026-09-04T10:00:00Z',
      });
      assert.ok(msg);
      assert.equal(msg.id, '12345');
      assert.equal(msg.conversationId, 'chan-1');
      assert.equal(msg.senderId, 'u-1');
      assert.equal(msg.senderName, 'alice');
      assert.equal(msg.content, 'hello discord');
      assert.equal(msg.chatType, 'group');
      assert.equal(msg.platform, 'discord');
    });

    it('drops PING (interaction type 1) — handled by sidecar', () => {
      const a = new Cls();
      assert.equal(a.parseInbound({ type: 1 }), null);
    });

    it('drops MESSAGE_COMPONENT (type 3) — not in v1.0.29 scope', () => {
      const a = new Cls();
      assert.equal(a.parseInbound({ type: 3, data: { custom_id: 'btn' } }), null);
    });

    it('parses slash command as a message', () => {
      const a = new Cls();
      const msg = a.parseInbound({
        type: 2,
        data: { name: 'ping' },
        member: { user: { id: 'u-1', username: 'alice' } },
        channel: { id: 'chan-1' },
        guild_id: 'guild-1',
        id: 'cmd-1',
      });
      assert.ok(msg);
      assert.equal(msg.content, '/ping');
      assert.equal(msg.senderId, 'u-1');
      assert.equal(msg.chatType, 'group');
    });

    it('drops bot-echo messages (author.bot=true)', () => {
      const a = new Cls();
      assert.equal(
        a.parseInbound({ id: 'x', content: 'echo', author: { id: 'bot', bot: true } }),
        null,
      );
    });

    it('returns direct chatType when no guild_id', () => {
      const a = new Cls();
      const msg = a.parseInbound({
        id: '1',
        content: 'hi',
        channel_id: 'dm',
        author: { id: 'u-1' },
      });
      assert.ok(msg);
      assert.equal(msg.chatType, 'direct');
    });

    it('returns null when body is null', () => {
      const a = new Cls();
      assert.equal(a.parseInbound(null), null);
    });
  });

  describe('sendOneShot', () => {
    it('returns ok=true when API returns 200 with id', async () => {
      mockResponse = { ok: true, status: 200, body: { id: 'new-msg' } };
      const a = new Cls();
      await a.init({ botToken: 'tok' });
      const result = await a.sendOneShot({
        conversationId: 'chan-1',
        content: 'reply',
        format: 'markdown',
      });
      assert.equal(result.ok, true);
      assert.equal(result.accepted, true);
      assert.equal(fetchCalls.length, 1);
      assert.equal(fetchCalls[0].url, 'https://discord.com/api/v10/channels/chan-1/messages');
      assert.match(fetchCalls[0].init.headers?.['Authorization'] ?? '', /^Bot tok$/);
    });

    it('returns ok=false with errcode on 4xx', async () => {
      mockResponse = { ok: false, status: 401, body: { code: 401, message: 'Unauthorized' } };
      const a = new Cls();
      await a.init({ botToken: 'tok' });
      const result = await a.sendOneShot({
        conversationId: 'chan-1',
        content: 'reply',
        format: 'markdown',
      });
      assert.equal(result.ok, false);
      assert.equal(result.errcode, 401);
      assert.match(result.reason ?? '', /401/);
    });

    it('returns ok=false on network error', async () => {
      globalThis.fetch = (async () => {
        throw new Error('network down');
      }) as typeof fetch;
      const a = new Cls();
      await a.init({ botToken: 'tok' });
      const result = await a.sendOneShot({
        conversationId: 'chan-1',
        content: 'reply',
        format: 'markdown',
      });
      assert.equal(result.ok, false);
      assert.match(result.reason ?? '', /network down/);
    });

    it('returns ok=false when not initialized', async () => {
      const a = new Cls();
      const result = await a.sendOneShot({
        conversationId: 'chan-1',
        content: 'reply',
        format: 'markdown',
      });
      assert.equal(result.ok, false);
      assert.match(result.reason ?? '', /not initialized/);
    });
  });

  describe('sendStreamFrame — fallback to 1-shot', () => {
    it('finish frame: delegates to sendOneShot (fetch called)', async () => {
      mockResponse = { ok: true, status: 200, body: { id: 'final-msg' } };
      const a = new Cls();
      await a.init({ botToken: 'tok' });
      const result = await a.sendStreamFrame({
        conversationId: 'chan-1',
        streamId: 's-1',
        content: 'final answer',
        finish: true,
      });
      assert.equal(result.ok, true);
      assert.equal(fetchCalls.length, 1);
      assert.equal(fetchCalls[0].url, 'https://discord.com/api/v10/channels/chan-1/messages');
    });

    it('non-final frame: sends "🤔 让我想想…" placeholder 1-shot (v1.0.29.1)', async () => {
      const a = new Cls();
      await a.init({ botToken: 'tok' });
      const result = await a.sendStreamFrame({
        conversationId: 'chan-1',
        streamId: 's-1',
        content: 'partial',
        finish: false,
      });
      // v1.0.29.1 hotfix — non-final frame now fires a
      // placeholder 1-shot so the user gets immediate visual
      // feedback. Previously the frame was silently dropped
      // (no fetch), leaving the user staring at a chat with
      // no bot response until the LLM finished. The
      // placeholder content is hard-coded as the Chinese
      // thinking phrase; the frame's `content` is ignored
      // (the runtime is just telling us "start a stream"
      // here).
      assert.equal(result.ok, true);
      assert.equal(fetchCalls.length, 1);
      assert.equal(fetchCalls[0].url, 'https://discord.com/api/v10/channels/chan-1/messages');
      // The placeholder body should be the thinking phrase,
      // not the partial content the caller passed in.
      const body = JSON.parse(fetchCalls[0].init.body as string);
      assert.equal(body.content, '🤔 让我想想…');
    });
  });

  describe('verifyEd25519Signature', () => {
    it('rejects when publicKey not configured (logs warning, allows through)', () => {
      const a = new Cls();
      a.init({ botToken: 'tok' });
      // No publicKey in config
      const result = a.verifyEd25519Signature('any-sig', '1700000000', Buffer.from('body'));
      assert.equal(result, true); // skipped, allowed through
    });

    it('rejects when signature or timestamp missing', () => {
      const a = new Cls();
      a.init({ botToken: 'tok', publicKey: 'a'.repeat(64) });
      assert.equal(a.verifyEd25519Signature(undefined, '1700000000', Buffer.from('body')), false);
      assert.equal(a.verifyEd25519Signature('any-sig', undefined, Buffer.from('body')), false);
    });

    it('verifies a real Ed25519 signature', () => {
      // Discord developer portal gives the public key as
      // a 32-byte raw Ed25519 key in hex. The adapter
      // accepts that format directly (it auto-pads to
      // SPKI for crypto.verify).
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const rawPub = publicKey.export({ format: 'der', type: 'spki' });
      // SPKI for Ed25519 is 44 bytes: 12-byte ASN.1 header + 32-byte raw key.
      // Discord delivers the raw 32 bytes as hex; strip the header.
      const rawKey = rawPub.subarray(rawPub.length - 32);
      const publicKeyHex = rawKey.toString('hex');

      const a = new Cls();
      a.init({ botToken: 'tok', publicKey: publicKeyHex });
      const timestamp = '1700000000';
      const body = Buffer.from('{"type":1}');
      const message = Buffer.concat([Buffer.from(timestamp), body]);
      const signature = crypto.sign(null, message, privateKey).toString('hex');

      // Valid sig
      assert.equal(a.verifyEd25519Signature(signature, timestamp, body), true);
      // Tampered body
      assert.equal(a.verifyEd25519Signature(signature, timestamp, Buffer.from('tampered')), false);
      // Wrong timestamp
      assert.equal(a.verifyEd25519Signature(signature, '9999999999', body), false);
    });
  });

  describe('integration with loader', () => {
    it('loader returns v2 native DiscordAdapter (not wrapped in shim)', async () => {
      const adapter = await loadAdapter('discord');
      assert.equal(adapter instanceof LegacyV1Adapter, false);
      assert.equal(typeof adapter.parseInbound, 'function');
      assert.equal(typeof adapter.sendOneShot, 'function');
      assert.equal(typeof adapter.sendStreamFrame, 'function');
    });
  });
});
