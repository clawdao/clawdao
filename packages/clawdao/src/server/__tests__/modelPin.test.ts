/**
 * modelPin.test.ts — needsModelRepin() unit tests.
 *
 * Regression coverage for the 2026-08-20 stale-session-model bug:
 * getOrCreateEmployeeSession() used to key its cache only on
 * (tools, cwd), so a renderer model-pin change was silently dropped
 * and the session kept answering with the old provider (deepseek)
 * even after the user switched everything to minimax. The fix re-pins
 * the cached session in place via setModel() when the pin changes —
 * this helper decides when that re-pin is needed.
 *
 * Run with `bun test src/__tests__/modelPin.test.ts` from the
 * agent-server root.
 */
import { describe, expect, test } from 'bun:test';
import { needsModelRepin } from '../pi-runtime';

describe('needsModelRepin', () => {
  test('no pin → never repin', () => {
    expect(needsModelRepin({ provider: 'deepseek', id: 'deepseek-v4-pro' }, undefined, undefined)).toBe(false);
    expect(needsModelRepin({ provider: 'deepseek', id: 'deepseek-v4-pro' }, 'minimax', undefined)).toBe(false);
  });

  test('same pin as current model → no repin', () => {
    expect(
      needsModelRepin({ provider: 'minimax', id: 'MiniMax-M3' }, 'minimax', 'MiniMax-M3'),
    ).toBe(false);
  });

  test('different provider or model → repin', () => {
    expect(
      needsModelRepin({ provider: 'deepseek', id: 'deepseek-v4-pro' }, 'minimax', 'MiniMax-M3'),
    ).toBe(true);
    expect(
      needsModelRepin({ provider: 'minimax', id: 'MiniMax-M2.7' }, 'minimax', 'MiniMax-M3'),
    ).toBe(true);
  });

  test('session without a model → repin when pin provided', () => {
    expect(needsModelRepin(undefined, 'minimax', 'MiniMax-M3')).toBe(true);
    expect(needsModelRepin(null, 'minimax', 'MiniMax-M3')).toBe(true);
  });
});

// N-5 (Plan 037-B) — the optional `expected` endpoint/protocol also
// forces a re-pin when the session's current model drifted from it.
describe('needsModelRepin — N-5 expected baseUrl/api', () => {
  const current = {
    provider: 'minimax-cn',
    id: 'MiniMax-M3',
    api: 'anthropic-messages',
    baseUrl: 'https://api.minimaxi.com/anthropic',
  };

  test('matching expected → no repin', () => {
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        api: 'anthropic-messages',
        baseUrl: 'https://api.minimaxi.com/anthropic',
      }),
    ).toBe(false);
  });

  // ── ⚠️ 2026-10-21 修订：漂移用例改用**同族**漂移值 ─────────────────
  //
  // 原来两条用的值（`https://proxy.example.com/v1` / `api:
  // 'openai-completions'`）配着 anthropic 族的 current，构成**混搭** ——
  // 那种覆盖在 `resolvePinnedModel` 里**不会生效**（那次改动就是本次
  // 404 的根因，见 `endpointProtocolPairing.test.ts`）。
  //
  // ⇒ 漂移判据必须与覆盖规则**完全一致**：覆盖不生效 ⇒ 也不该判成
  // 「需要重钉」（否则每轮都重建 session，徒增开销 + 丢上下文）。
  test('baseUrl drift → repin（同族换端点）', () => {
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://proxy.example.com/anthropic',
      }),
    ).toBe(true);
  });

  test('⭐ 混搭的 baseUrl 漂移 → 不重钉（覆盖本就不会生效）', () => {
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://proxy.example.com/v1',
      }),
    ).toBe(false);
  });

  test('api drift → repin（同族换协议）', () => {
    const openaiCurrent = {
      provider: 'deepseek',
      id: 'deepseek-v4-pro',
      api: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
    };
    expect(
      needsModelRepin(openaiCurrent, 'deepseek', 'deepseek-v4-pro', {
        api: 'openai-responses',
      }),
    ).toBe(true);
  });

  test('⭐ 混搭的 api 漂移 → 不重钉（openai wire 配 anthropic 端点）', () => {
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        api: 'openai-completions',
      }),
    ).toBe(false);
  });

  test('non-chat expected baseUrl (video_generation) never triggers repin', () => {
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://api.minimaxi.com/v1/video_generation',
      }),
    ).toBe(false);
  });

  test('expected omitted → legacy provider/id-only behavior', () => {
    expect(needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', undefined)).toBe(false);
    expect(needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {})).toBe(false);
  });
});
