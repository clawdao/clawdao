/**
 * sessionModelRepin.test.ts — pinned model must land as a `model_change`
 * entry in the session JSONL on every session lifecycle path.
 *
 * Regression coverage for the 2026-08-21 stale-model misreport:
 * `createAgentSession` treats `options.model` as the session's *initial*
 * model — it wins over the JSONL restore chain, but it does NOT append a
 * `model_change` entry. After every session recreate (sidecar restart,
 * tools/cwd fingerprint change, LRU eviction) the JSONL's last
 * model_change kept pointing at the *previous* model, so consumers of the
 * session file (including the employee itself, reading its own file via
 * bash/read) mis-read the stale entry as the current model. The fix in
 * pi-runtime.createSession() forces an explicit setModel() whenever the
 * restored history disagrees with the renderer's pin.
 *
 * Hermetic: HOME / CLAWDAO_HOME are pointed at a temp dir, PI_OFFLINE=1
 * disables the SDK's network catalog refresh, CLAWDAO_PI_NATIVE_MCP=0
 * skips the MCP/web-search extension factories, and MINIMAX*_API_KEY
 * satisfy setModel()'s credential check.
 *
 * Run with `bun test src/__tests__/sessionModelRepin.test.ts` from the
 * agent-server root.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getOrCreateEmployeeSession } from '../pi-runtime';

let tmpHome: string;
let tmpCwd: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'HOME',
  'CLAWDAO_HOME',
  'PI_OFFLINE',
  'CLAWDAO_PI_NATIVE_MCP',
  'CLAWDAO_PI_NATIVE_SKILLS',
  'MINIMAX_API_KEY',
  'MINIMAX_CN_API_KEY',
] as const;

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-session-repin-'));
  tmpCwd = mkdtempSync(join(tmpdir(), 'clawdao-session-repin-cwd-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
  process.env.PI_OFFLINE = '1';
  process.env.CLAWDAO_PI_NATIVE_MCP = '0';
  process.env.CLAWDAO_PI_NATIVE_SKILLS = '0';
  // setModel() validates credentials — env keys are enough (no auth.json).
  process.env.MINIMAX_API_KEY = 'test-key';
  process.env.MINIMAX_CN_API_KEY = 'test-key';
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmpHome, { recursive: true, force: true });
  rmSync(tmpCwd, { recursive: true, force: true });
});

function sessionFile(employeeId: string): string {
  return join(process.env.CLAWDAO_HOME!, 'sessions', `employee:${employeeId}.jsonl`);
}

function readModelChanges(file: string): Array<{ provider: string; modelId: string }> {
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((ln) => ln.trim())
    .map((ln) => JSON.parse(ln))
    .filter((e) => e.type === 'model_change');
}

// The SDK's SessionManager defers persisting a brand-new session file
// until the first assistant message lands (`_persist`'s hasAssistant
// gate), so for sessions without a completed turn we assert on the
// in-memory branch instead of the on-disk JSONL.
function inMemoryModelChanges(
  entry: { session: unknown },
): Array<{ provider: string; modelId: string }> {
  const branch = (entry.session as any).sessionManager.getBranch() as Array<{
    type: string;
    provider: string;
    modelId: string;
  }>;
  return branch.filter((e) => e.type === 'model_change');
}

describe('createSession with a model pin records model_change in the JSONL', () => {
  test('fresh session: the initial pin is recorded as a model_change', async () => {
    const entry = await getOrCreateEmployeeSession(
      'repin-fresh',
      [],
      tmpCwd,
      'minimax-cn',
      'MiniMax-M3',
    );
    expect(entry.session.model?.provider).toBe('minimax-cn');
    expect(entry.session.model?.id).toBe('MiniMax-M3');

    // Fresh file persistence is deferred until the first assistant
    // message (SDK _persist gate) — assert on the in-memory branch.
    const changes = inMemoryModelChanges(entry);
    expect(changes.length).toBe(1);
    expect(changes[0]).toMatchObject({ provider: 'minimax-cn', modelId: 'MiniMax-M3' });
  });

  test('restore with a stale model_change: drift forces setModel + a new entry', async () => {
    // Simulate a pre-restart session file whose last model_change points
    // at the old deepseek pin (the exact shape observed in the wild).
    const file = sessionFile('repin-restore');
    mkdirSync(join(process.env.CLAWDAO_HOME!, 'sessions'), { recursive: true });
    writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session',
          id: 'repin-restore-session',
          timestamp: new Date().toISOString(),
          cwd: tmpCwd,
        }),
        JSON.stringify({
          type: 'model_change',
          id: 'mc-old',
          parentId: null,
          timestamp: new Date().toISOString(),
          provider: 'deepseek',
          modelId: 'deepseek-v4-pro',
        }),
      ].join('\n') + '\n',
    );

    const entry = await getOrCreateEmployeeSession(
      'repin-restore',
      [],
      tmpCwd,
      'minimax-cn',
      'MiniMax-M3',
    );
    expect(entry.session.model?.provider).toBe('minimax-cn');
    expect(entry.session.model?.id).toBe('MiniMax-M3');

    const changes = readModelChanges(file);
    expect(changes.length).toBe(2);
    expect(changes[0]).toMatchObject({ provider: 'deepseek', modelId: 'deepseek-v4-pro' });
    expect(changes[1]).toMatchObject({ provider: 'minimax-cn', modelId: 'MiniMax-M3' });
  });

  test('cached session reuse with a different pin re-pins in place (existing path)', async () => {
    const first = await getOrCreateEmployeeSession(
      'repin-cached',
      [],
      tmpCwd,
      'minimax-cn',
      'MiniMax-M3',
    );
    expect(first.session.model?.id).toBe('MiniMax-M3');

    const second = await getOrCreateEmployeeSession(
      'repin-cached',
      [],
      tmpCwd,
      'minimax',
      'MiniMax-M2.7',
    );
    // Same cached entry, re-pinned via setModel — not recreated.
    expect(second).toBe(first);
    expect(second.session.model?.provider).toBe('minimax');
    expect(second.session.model?.id).toBe('MiniMax-M2.7');

    const changes = inMemoryModelChanges(second);
    expect(changes.length).toBe(2);
    expect(changes[0]).toMatchObject({ provider: 'minimax-cn', modelId: 'MiniMax-M3' });
    expect(changes[1]).toMatchObject({ provider: 'minimax', modelId: 'MiniMax-M2.7' });
  });
});
