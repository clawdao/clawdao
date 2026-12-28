/**
 * getSessionModelContextWindow.test.ts — v1.0.32 (Plan 049 follow-up)
 *
 * Smoke coverage for the new helper that reads a session's bound model
 * (provider / modelId / contextWindow) for the token-usage pill. The
 * happy path (in-memory `_employeeEntries` cache hit) is exercised
 * every time a session is created; the JSONL-fallback path is
 * end-to-end exercised by the live endpoint at
 * `GET /api/sessions/:key/model` once the user has a session that
 * was closed + reopened. Here we just lock down the "no model bound"
 * contracts that the FE relies on.
 */
import { describe, expect, test } from 'bun:test';

describe('getSessionModelContextWindow — null contracts', () => {
  test('1. unknown sessionKey → null (in-memory miss + JSONL absent)', async () => {
    const { getSessionModelContextWindow } = await import('../pi-runtime');
    const r = await getSessionModelContextWindow(
      'clawdao:definitely-never-existed-' + Math.random().toString(36).slice(2),
    );
    expect(r).toBe(null);
  });

  test('2. sessionKey with illegal characters still returns null (no throw)', async () => {
    const { getSessionModelContextWindow } = await import('../pi-runtime');
    // Defensive: weird session keys (e.g. empty after prefix) must not
    // crash the helper, even when the file path resolves to nothing.
    const r = await getSessionModelContextWindow('clawdao:');
    expect(r).toBe(null);
  });
});

describe('getSessionModelContextWindow — JSONL fallback', () => {
  // Regression lock (2026-09-11): the fallback used to call pi-ai's
  // `getModels()`, which 0.80.10 exports only from the `/compat` subpath.
  // esbuild turned the missing named export into `undefined(provider)` in
  // the shipped bundle → TypeError → caught → null → `GET
  // /api/sessions/:key/model` answered 404 on every poll, forever. The
  // tests above never caught it because they only assert the null path.
  test('3. model_change entry → resolves provider + contextWindow', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');

    const home = mkdtempSync(join(tmpdir(), 'clawdao-cw-'));
    mkdirSync(join(home, 'sessions', 'ceo'), { recursive: true });
    mkdirSync(join(home, '.clawdao'), { recursive: true });
    writeFileSync(join(home, '.clawdao', 'models.json'), '{"providers":[]}\n');
    const now = new Date().toISOString();
    writeFileSync(
      join(home, 'sessions', 'ceo', 't1.jsonl'),
      [
        JSON.stringify({ type: 'session', version: 3, id: 't1', timestamp: now, cwd: home }),
        JSON.stringify({
          type: 'model_change', id: 'm1', parentId: null, timestamp: now,
          provider: 'minimax-cn', modelId: 'MiniMax-M3',
        }),
      ].join('\n') + '\n',
    );

    const prevHome = process.env.CLAWDAO_HOME;
    const prevConfig = process.env.CLAWDAO_CONFIG_HOME;
    process.env.CLAWDAO_HOME = home;
    process.env.CLAWDAO_CONFIG_HOME = join(home, '.clawdao');
    try {
      const { getSessionModelContextWindow } = await import('../pi-runtime');
      const r = await getSessionModelContextWindow('clawdao:ceo:t1');
      expect(r?.provider).toBe('minimax-cn');
      expect(r?.modelId).toBe('MiniMax-M3');
      expect(r?.contextWindow).toBeGreaterThan(0);
    } finally {
      if (prevHome === undefined) delete process.env.CLAWDAO_HOME;
      else process.env.CLAWDAO_HOME = prevHome;
      if (prevConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
      else process.env.CLAWDAO_CONFIG_HOME = prevConfig;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
