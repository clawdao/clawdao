/**
 * migrateLegacySessionsDir.test.ts — Plan 038 P2.4 legacy session dir cleanup.
 *
 * Pre-2026-07-24 session JSONL files were written to
 * `~/.clawdao/sessions/`; they now live in `~/ClawDao/sessions/`.
 * `migrateLegacySessionsDir()` moves the leftovers one-shot at sidecar
 * startup. Coverage:
 *   1. legacy dir missing → no-op
 *   2. normal migration → files moved, legacy dir removed
 *   3. same-name target exists → skip, never overwrite, legacy dir kept
 *   4. idempotent re-run
 *
 * Hermetic: HOME / CLAWDAO_HOME are pointed at a fresh temp dir per
 * test — the real user home is never touched (same design as the
 * Rust-side `migration.rs` tests, see its lines 20-28).
 *
 * Run with `bun test src/__tests__/migrateLegacySessionsDir.test.ts`
 * from the agent-server root.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { migrateLegacySessionsDir } from '../pi-runtime';

let tmpHome: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['HOME', 'CLAWDAO_HOME'] as const;

function legacyDir(): string {
  return join(tmpHome, '.clawdao', 'sessions');
}

function newDir(): string {
  return join(tmpHome, 'ClawDao', 'sessions');
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-legacy-sessions-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('migrateLegacySessionsDir', () => {
  test('legacy dir missing → no-op, does not create the new dir', () => {
    expect(existsSync(legacyDir())).toBe(false);
    migrateLegacySessionsDir();
    expect(existsSync(legacyDir())).toBe(false);
    expect(existsSync(newDir())).toBe(false);
  });

  test('normal migration: files moved, legacy dir removed', () => {
    mkdirSync(legacyDir(), { recursive: true });
    writeFileSync(join(legacyDir(), 'ceo.jsonl'), '{"type":"session"}\n');
    writeFileSync(join(legacyDir(), 'employee-ada.jsonl'), '{"type":"session"}\n');

    migrateLegacySessionsDir();

    expect(readFileSync(join(newDir(), 'ceo.jsonl'), 'utf-8')).toBe('{"type":"session"}\n');
    expect(readFileSync(join(newDir(), 'employee-ada.jsonl'), 'utf-8')).toBe('{"type":"session"}\n');
    expect(existsSync(legacyDir())).toBe(false);
  });

  test('same-name target exists: skipped, never overwritten, legacy dir kept', () => {
    mkdirSync(legacyDir(), { recursive: true });
    writeFileSync(join(legacyDir(), 'ceo.jsonl'), 'LEGACY\n');
    writeFileSync(join(legacyDir(), 'employee-ada.jsonl'), 'ADA\n');
    mkdirSync(newDir(), { recursive: true });
    writeFileSync(join(newDir(), 'ceo.jsonl'), 'CURRENT\n');

    migrateLegacySessionsDir();

    // Existing target untouched; non-conflicting file still moved.
    expect(readFileSync(join(newDir(), 'ceo.jsonl'), 'utf-8')).toBe('CURRENT\n');
    expect(readFileSync(join(newDir(), 'employee-ada.jsonl'), 'utf-8')).toBe('ADA\n');
    // Skipped file stays behind and the legacy dir is preserved.
    expect(existsSync(legacyDir())).toBe(true);
    expect(readFileSync(join(legacyDir(), 'ceo.jsonl'), 'utf-8')).toBe('LEGACY\n');
  });

  test('idempotent: re-run after full and partial migration is safe', () => {
    // Full migration first.
    mkdirSync(legacyDir(), { recursive: true });
    writeFileSync(join(legacyDir(), 'ceo.jsonl'), 'ONE\n');
    migrateLegacySessionsDir();
    expect(existsSync(legacyDir())).toBe(false);
    // Second run with no legacy dir: no-op.
    migrateLegacySessionsDir();
    expect(readFileSync(join(newDir(), 'ceo.jsonl'), 'utf-8')).toBe('ONE\n');

    // Partial migration (conflict), then re-run: skip stays a skip.
    mkdirSync(legacyDir(), { recursive: true });
    writeFileSync(join(legacyDir(), 'ceo.jsonl'), 'TWO\n');
    migrateLegacySessionsDir();
    migrateLegacySessionsDir();
    expect(readFileSync(join(newDir(), 'ceo.jsonl'), 'utf-8')).toBe('ONE\n');
    expect(readFileSync(join(legacyDir(), 'ceo.jsonl'), 'utf-8')).toBe('TWO\n');
  });
});
