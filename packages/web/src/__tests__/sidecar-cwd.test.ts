/**
 * Smoke test for the sidecar's cwd boundary validator
 * (`packages/clawdao/src/server/cwd.ts` —— plan 076 S1.1 起核心主程序住
 *  `packages/clawdao/`，不再埋在 Tauri 的资源目录里)。
 *
 * This module is intentionally self-contained — it only depends on
 * Node built-ins (`node:path`, `node:fs`, `process.env`) — so we can
 * import it from the desktop vitest environment without spawning the
 * Bun sidecar. The path the tests need to resolve to is the user's
 * actual `~/ClawDao/` (auto-created if missing — that's the same
 * behaviour the sidecar relies on at startup), and we use `os.tmpdir()`
 * for cases that need a guaranteed-to-exist scratch path.
 *
 * Regression covered: before the trim + leading-BOM strip, a string
 * like `" C:\\Users\\devuser\\ClawDao"` (one leading space, possibly
 * introduced by a settings-store round-trip) failed `path.isAbsolute`
 * on Windows because the drive-letter check needs the very first
 * character. The error message displayed `C:\Users\devuser\ClawDao` in
 * its body, which made the failure look like a server-side bug. The
 * current validator strips leading BOM + whitespace and reports
 * `len=` / `first=0x…` / `last=0x…` in the error for fast diagnosis.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdirSync, rmSync, existsSync, symlinkSync } from 'fs';
// packages/web/src/__tests__ → 上溯 3 级到 packages/，再进 clawdao/
import { validateCwd } from '../../../clawdao/src/server/cwd';

const ORIGINAL_ALLOW_ANY = process.env.CLAWDAO_CWD_ALLOW_ANY;
const ORIGINAL_ALLOW_ROOTS = process.env.CLAWDAO_CWD_ALLOW_ROOTS;

describe('sidecar validateCwd (cwd.ts)', () => {
  beforeEach(() => {
    delete process.env.CLAWDAO_CWD_ALLOW_ANY;
    delete process.env.CLAWDAO_CWD_ALLOW_ROOTS;
  });

  afterEach(() => {
    if (ORIGINAL_ALLOW_ANY === undefined) delete process.env.CLAWDAO_CWD_ALLOW_ANY;
    else process.env.CLAWDAO_CWD_ALLOW_ANY = ORIGINAL_ALLOW_ANY;
    if (ORIGINAL_ALLOW_ROOTS === undefined) delete process.env.CLAWDAO_CWD_ALLOW_ROOTS;
    else process.env.CLAWDAO_CWD_ALLOW_ROOTS = ORIGINAL_ALLOW_ROOTS;
  });

  describe('empty / undefined input', () => {
    it('returns undefined for undefined', () => {
      expect(validateCwd(undefined)).toBeUndefined();
    });
    it('returns undefined for the empty string', () => {
      expect(validateCwd('')).toBeUndefined();
    });
    it('returns undefined for whitespace-only input (after trim it is empty)', () => {
      expect(validateCwd('   ')).toBeUndefined();
      expect(validateCwd('\t\n  ')).toBeUndefined();
    });
  });

  describe('absolute path accepted (Windows-style on win32, POSIX elsewhere)', () => {
    it('accepts a real existing directory and returns the resolved absolute path', () => {
      const dir = join(tmpdir(), 'clawdao-validate-cwd-test-existing');
      mkdirSync(dir, { recursive: true });
      try {
        const out = validateCwd(dir)!;
        expect(out).toBeTruthy();
        expect(existsSync(out)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('auto-creates a non-existent leaf when its parent exists', () => {
      const parent = join(tmpdir(), 'clawdao-validate-cwd-test-autocreate-parent');
      const child = join(parent, 'new-leaf');
      mkdirSync(parent, { recursive: true });
      try {
        expect(existsSync(child)).toBe(false);
        const out = validateCwd(child)!;
        expect(existsSync(out)).toBe(true);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    it('rejects an absolute path whose parent does not exist (no auto-create beyond one level)', () => {
      const bogus = join(tmpdir(), 'clawdao-nonexistent-parent', 'child', 'grandchild');
      expect(() => validateCwd(bogus)).toThrowError(/cwd does not exist/);
    });
  });

  describe('relative path rejection', () => {
    it('throws on a plain relative path', () => {
      expect(() => validateCwd('foo/bar')).toThrowError(/cwd must be absolute/);
    });

    it('throws on a drive-relative Windows path (`C:foo` is NOT absolute per spec)', () => {
      // `C:foo` is intentionally not absolute: the drive letter
      // without a separator means "current dir on the C drive".
      expect(() => validateCwd('C:foo')).toThrowError(/cwd must be absolute/);
    });

    it('error message includes len and first/last char code for diagnosis', () => {
      let caught: Error | undefined;
      try {
        validateCwd('foo/bar');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught).toBeDefined();
      expect(caught!.message).toMatch(/len=\d+/);
      expect(caught!.message).toMatch(/first=0x[0-9a-f]+/);
      expect(caught!.message).toMatch(/last=0x[0-9a-f]+/);
    });
  });

  describe('defensive trim / leading-BOM strip (regression for the production 500)', () => {
    it('accepts a Windows-style absolute path with a single leading space', () => {
      const dir = join(tmpdir(), 'clawdao-validate-cwd-test-leading-space');
      mkdirSync(dir, { recursive: true });
      try {
        // The exact shape that hit the renderer in production:
        //   " C:\Users\devuser\ClawDao"  (one leading space)
        // path.isAbsolute rejects this on Windows because the
        // drive-letter check needs the very first character.
        const out = validateCwd(' ' + dir)!;
        expect(out).toBeTruthy();
        expect(existsSync(out)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('accepts a Windows-style absolute path with a single leading BOM (U+FEFF)', () => {
      const dir = join(tmpdir(), 'clawdao-validate-cwd-test-leading-bom');
      mkdirSync(dir, { recursive: true });
      try {
        // String.prototype.trim() per ECMA-262 spec table 32 only
        // strips WhiteSpace + LineTerminator — it does NOT strip
        // U+FEFF. The validator pins this behaviour at the seam.
        const out = validateCwd('﻿' + dir)!;
        expect(out).toBeTruthy();
        expect(existsSync(out)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('accepts a Windows-style absolute path with both leading BOM and trailing whitespace', () => {
      const dir = join(tmpdir(), 'clawdao-validate-cwd-test-bom-and-trailing');
      mkdirSync(dir, { recursive: true });
      try {
        const out = validateCwd('﻿' + dir + ' \r\n')!;
        expect(out).toBeTruthy();
        expect(existsSync(out)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('CLAWDAO_CWD_ALLOW_ANY escape hatch', () => {
    it('returns the input verbatim when the env var is "1"', () => {
      process.env.CLAWDAO_CWD_ALLOW_ANY = '1';
      // Not absolute, does not exist — both would normally throw.
      const out = validateCwd('definitely-not-a-real-path');
      expect(out).toBe('definitely-not-a-real-path');
    });

    // ⭐ plan 076 W2.6：发布构建里这个逃生舱必须**无效**。
    it('is refused in release builds (CLAWDAO_RELEASE=1)', () => {
      process.env.CLAWDAO_CWD_ALLOW_ANY = '1';
      process.env.CLAWDAO_RELEASE = '1';
      try {
        expect(() => validateCwd('definitely-not-a-real-path')).toThrow(
          /disabled in release builds/,
        );
      } finally {
        delete process.env.CLAWDAO_RELEASE;
      }
    });
  });

  // ⭐ plan 076 W2.6：符号链接逃逸。
  describe('⭐ 符号链接逃逸必须被拒（plan 076 W2.6）', () => {
    it('拒绝「允许根内的软链指向根外」', () => {
      const base = join(tmpdir(), 'clawdao-cwd-symlink-test');
      const root = join(base, 'allowed');
      const outside = join(base, 'outside');
      mkdirSync(root, { recursive: true });
      mkdirSync(outside, { recursive: true });
      // allowed/link → outside（软链本身在允许根内，**目标**在根外）
      symlinkSync(outside, join(root, 'link'));
      process.env.CLAWDAO_CWD_ALLOW_ROOTS = root;
      try {
        expect(() => validateCwd(join(root, 'link'))).toThrow(
          /not under an allowed root/,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    it('允许根内的软链指向根内（不能误杀）', () => {
      const base = join(tmpdir(), 'clawdao-cwd-symlink-ok');
      const root = join(base, 'allowed');
      const inner = join(root, 'inner');
      mkdirSync(inner, { recursive: true });
      symlinkSync(inner, join(root, 'link'));
      process.env.CLAWDAO_CWD_ALLOW_ROOTS = root;
      try {
        expect(validateCwd(join(root, 'link'))).toBeTruthy();
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });

  describe('CLAWDAO_CWD_ALLOW_ROOTS allow-list', () => {
    it('accepts a path under an allowed root', () => {
      const root = join(tmpdir(), 'clawdao-allow-roots-test');
      const child = join(root, 'project');
      mkdirSync(child, { recursive: true });
      process.env.CLAWDAO_CWD_ALLOW_ROOTS = root;
      try {
        expect(validateCwd(child)).toBeTruthy();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('rejects a path outside the allowed root', () => {
      const root = join(tmpdir(), 'clawdao-allow-roots-test');
      const inside = join(root, 'project');
      const outside = join(tmpdir(), 'clawdao-allow-roots-outside');
      mkdirSync(inside, { recursive: true });
      mkdirSync(outside, { recursive: true });
      process.env.CLAWDAO_CWD_ALLOW_ROOTS = root;
      try {
        expect(() => validateCwd(outside)).toThrowError(/not under an allowed root/);
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });
});
