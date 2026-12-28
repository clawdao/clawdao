/**
 * v1.0.29 — Adapter loader tests.
 *
 * The loader auto-detects v2 vs v1 vs missing-module by probing
 * the duck-typed shape of the imported module. This file
 * exercises the three detection branches.
 *
 * v2 branch — module default export has parseInbound +
 *   sendOneShot + start + stop. Loader uses it directly.
 * v1 branch — module default export has parseWebhook +
 *   sendReply + name. Loader wraps in LegacyV1Adapter.
 * stub branch — module import throws, OR default export has
 *   none of the recognized shapes. Loader returns stubAdapter.
 *
 * Run with: `yarn test` (Node 22's built-in test runner).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { loadAdapter, __testing } from '../loader.js';
import { stubAdapter } from '../adapter.js';
import type { PlatformAdapter } from '../adapter.js';

const { isV2, isV1 } = __testing;

// ── isV2 detection ─────────────────────────────────────

describe('loader.isV2', () => {
  it('returns true for a v2 PlatformAdapter shape', () => {
    const v2: PlatformAdapter = {
      name: 'fake',
      capabilities: {
        streamUpgrade: true,
        inlineResponseUrl: true,
        richText: true,
        groupChat: true,
      },
      validate: () => true,
      init: async () => ({ success: true }),
      parseInbound: () => null,
      sendOneShot: async () => ({ ok: true, accepted: true }),
      sendStreamFrame: async () => ({ ok: true, accepted: true }),
      start: async () => undefined,
      stop: async () => undefined,
    };
    assert.equal(isV2(v2), true);
  });

  it('returns false when parseInbound is missing', () => {
    assert.equal(
      isV2({
        name: 'x',
        sendOneShot: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      }),
      false,
    );
  });

  it('returns false when sendOneShot is missing', () => {
    assert.equal(
      isV2({
        name: 'x',
        parseInbound: () => null,
        start: () => undefined,
        stop: () => undefined,
      }),
      false,
    );
  });

  it('returns false when start is missing', () => {
    assert.equal(
      isV2({
        name: 'x',
        parseInbound: () => null,
        sendOneShot: () => undefined,
        stop: () => undefined,
      }),
      false,
    );
  });

  it('returns false when stop is missing', () => {
    assert.equal(
      isV2({
        name: 'x',
        parseInbound: () => null,
        sendOneShot: () => undefined,
        start: () => undefined,
      }),
      false,
    );
  });

  it('returns false for null / non-object', () => {
    assert.equal(isV2(null), false);
    assert.equal(isV2(undefined), false);
    assert.equal(isV2(42), false);
    assert.equal(isV2('string'), false);
  });
});

// ── isV1 detection ─────────────────────────────────────

describe('loader.isV1', () => {
  it('returns true for a v1 PlatformAdapter shape', () => {
    assert.equal(
      isV1({
        name: 'dingtalk',
        validate: () => true,
        init: async () => ({ success: true }),
        parseWebhook: async () => null,
        sendReply: async () => true,
      }),
      true,
    );
  });

  it('returns false when parseWebhook is missing', () => {
    assert.equal(
      isV1({
        name: 'dingtalk',
        validate: () => true,
        sendReply: async () => true,
      }),
      false,
    );
  });

  it('returns false when sendReply is missing', () => {
    assert.equal(
      isV1({
        name: 'dingtalk',
        validate: () => true,
        parseWebhook: async () => null,
      }),
      false,
    );
  });

  it('returns false when name is not a string', () => {
    assert.equal(
      isV1({
        name: 123,
        validate: () => true,
        parseWebhook: async () => null,
        sendReply: async () => true,
      }),
      false,
    );
  });

  it('returns false for null / non-object', () => {
    assert.equal(isV1(null), false);
    assert.equal(isV1(undefined), false);
    assert.equal(isV1({}), false);
  });
});

// ── loadAdapter — stub / fallback path ─────────────────
//
// We can't easily mock the dynamic import path without a
// dependency-injection refactor. The "module not found" branch
// is the most important to test (silent fallback to stub
// would otherwise be invisible), so we exercise that path
// directly. The v2 / v1 detection branches are covered by
// the unit tests above (isV2 / isV1 are the only logic
// loadAdapter branches on).

describe('loadAdapter — fallback paths', () => {
  it('returns stubAdapter when the module does not exist', async () => {
    const adapter = await loadAdapter('this-platform-does-not-exist-anywhere');
    assert.equal(adapter, stubAdapter);
  });

  it('returns stubAdapter when the path resolves to a file with no recognized default export', async () => {
    // `package.json` resolves to a JSON file with a `default` key
    // (the package metadata) which has none of the v2 / v1
    // methods. The loader should detect that and fall back
    // to stub.
    const adapter = await loadAdapter('../package');
    assert.equal(adapter, stubAdapter);
  });
});

// ── loadAdapter — real module path integration ───────────
//
// This test imports the real wechat-work v2 adapter module
// via loadAdapter and verifies it's loaded as v2 (not wrapped
// in LegacyV1Adapter, not stubbed). It also verifies the
// relative path (`../adapters/...` from `core/loader.ts` to
// `adapters/`) is correct — a v1.0.29 bug had the path as
// `./adapters/...` which would resolve to `dist/core/adapters/...`
// (a non-existent dir), silently falling back to stub at
// runtime. This test catches that regression.

describe('loadAdapter — real wechat-work v2 module', () => {
  it('loads the real wechat-work v2 adapter and detects it as v2', async () => {
    const adapter = await loadAdapter('wechat-work');
    assert.notEqual(adapter, stubAdapter, 'should not fall back to stub when wechat-work module exists');
    assert.equal(adapter.name, 'wechat-work');
    // v2 detection: has parseInbound, sendOneShot, start, stop
    // methods. The runtime depends on these.
    assert.equal(typeof (adapter as unknown as { parseInbound: unknown }).parseInbound, 'function');
    assert.equal(typeof (adapter as unknown as { sendOneShot: unknown }).sendOneShot, 'function');
    assert.equal(typeof (adapter as unknown as { start: unknown }).start, 'function');
    assert.equal(typeof (adapter as unknown as { stop: unknown }).stop, 'function');
  });
});
