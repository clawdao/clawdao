/**
 * token-count.test.ts — Plan 048 W4 coverage.
 */
import { describe, expect, test } from 'bun:test';
import {
  _resetTokenCountCacheForTests,
  estimateTokens,
  readTokenCount,
  resolveSessionFile,
} from '../token-count';
import { writeFileSync, unlinkSync, utimesSync } from 'fs';

describe('estimateTokens', () => {
  test('1. empty string → 0 tokens', () => {
    expect(estimateTokens('').tokens).toBe(0);
  });

  test('2. chars/4 heuristic matches bundled Pi SDK', () => {
    const r = estimateTokens('x'.repeat(4000));
    expect(r.chars).toBe(4000);
    expect(r.tokens).toBe(1000);
  });

  test('3. odd length rounds up', () => {
    expect(estimateTokens('x'.repeat(401)).tokens).toBe(101);
  });
});

describe('readTokenCount', () => {
  test('1. missing file → null', () => {
    expect(readTokenCount('/tmp/definitely-missing-xyz.jsonl')).toBe(null);
  });

  test('2. real JSONL → counts chars + last id', () => {
    const tmp = `/tmp/token-count-test-${Date.now()}.jsonl`;
    try {
      writeFileSync(tmp, '{"id":"e1"}\n{"id":"e2"}\n{"id":"e3"}');
      const r = readTokenCount(tmp);
      expect(r).not.toBe(null);
      expect(r!.lastEntryId).toBe('e3');
      expect(r!.chars).toBeGreaterThan(0);
      expect(r!.tokens).toBeGreaterThan(0);
    } finally {
      unlinkSync(tmp);
    }
  });

  test('3. v1.0.32 — no compaction → whole-file chars (legacy)', () => {
    const tmp = `/tmp/token-count-test-nofold-${Date.now()}.jsonl`;
    try {
      const raw =
        '{"id":"e1","type":"message"}\n' +
        '{"id":"e2","type":"message","message":{"role":"assistant","content":[]}}';
      writeFileSync(tmp, raw);
      const r = readTokenCount(tmp);
      expect(r!.chars).toBe(raw.length);
    } finally {
      unlinkSync(tmp);
    }
  });

  test('4. v1.0.32 — latest compaction folds everything before firstKeptEntryId', () => {
    const tmp = `/tmp/token-count-test-fold-${Date.now()}.jsonl`;
    try {
      const bigOld =
        '{"id":"e1","type":"message","message":{"role":"user","content":[{"type":"text","text":"' +
        'x'.repeat(2000) +
        '"}]}}';
      const last =
        '{"id":"e2","type":"message","message":{"role":"assistant","content":[{"type":"text","text":"short"}]}}';
      const comp =
        '{"id":"c1","type":"compaction","parentId":"e2","summary":"[manual compact]","firstKeptEntryId":"e2","tokensBefore":500}';
      const raw = [bigOld, last, comp].join('\n');
      writeFileSync(tmp, raw);
      const r = readTokenCount(tmp);
      expect(r!.lastEntryId).toBe('c1');
      // effective = compaction entry + from firstKept (e2) to EOF.
      // Note: fold starts at the e2 LINE start (the `{`), so derive the
      // line start from indexOf — `"id":"e2"` itself sits 1 char in.
      const e2LineStart = raw.lastIndexOf('\n', raw.indexOf('"id":"e2"')) + 1;
      const effChars = raw.length - e2LineStart;
      expect(r!.chars).toBe(effChars);
      expect(r!.tokens).toBe(Math.ceil(effChars / 4));
      expect(r!.chars).toBeLessThan(raw.length); // old 2000-char message folded out
    } finally {
      unlinkSync(tmp);
    }
  });

  test('5. v1.0.32 — fold target missing → whole-file fallback (defensive)', () => {
    const tmp = `/tmp/token-count-test-ghost-${Date.now()}.jsonl`;
    try {
      const raw =
        '{"id":"e1","type":"message"}\n' +
        '{"id":"c1","type":"compaction","firstKeptEntryId":"ghost-id"}';
      writeFileSync(tmp, raw);
      const r = readTokenCount(tmp);
      expect(r!.chars).toBe(raw.length);
    } finally {
      unlinkSync(tmp);
    }
  });
});

describe('resolveSessionFile', () => {
  test('1. CEO key → ceo.jsonl', () => {
    expect(resolveSessionFile('clawdao:ceo', '/tmp/s')).toMatch(/ceo\.jsonl$/);
  });
  test('1b. CEO per-session key → ceo/<id>.jsonl (v1.0.30+)', () => {
    expect(resolveSessionFile('clawdao:ceo:abc-123', '/tmp/s')).toMatch(/ceo[\\/]abc-123\.jsonl$/);
  });
  test('2. Employee key → employee%3A<id>.jsonl（⭐⭐ CL-3：冒号转义，Windows 可落盘）', () => {
    // 旧行为是 `employee:abc.jsonl` —— Windows 上 open 必 ENOENT（真机派工 100% 失败）。
    expect(resolveSessionFile('clawdao:employee:abc', '/tmp/s')).toMatch(
      /employee%3Aabc\.jsonl$/,
    );
  });
  test('3. bare key passes through', () => {
    expect(resolveSessionFile('plain', '/tmp/s')).toMatch(/plain\.jsonl$/);
  });
});

/**
 * v1.0.30 runtime-stability fix — the 5 s `/api/token-count` poll used
 * to re-read AND re-parse the whole (potentially multi-MB) session JSONL
 * every time. `(mtimeMs, size)` caching must (a) return the same result
 * without a re-read when the file is unchanged and (b) invalidate the
 * moment the file grows.
 */
describe('readTokenCount — v1.0.30 (mtime,size) cache', () => {
  test('unchanged file → cache hit returns identical object', () => {
    const tmp = `/tmp/token-count-cache-${Date.now()}.jsonl`;
    try {
      _resetTokenCountCacheForTests();
      writeFileSync(tmp, '{"id":"e1"}\n{"id":"e2"}');
      const first = readTokenCount(tmp);
      const second = readTokenCount(tmp);
      // Same object identity ⇒ the second call short-circuited on the
      // cache and never re-parsed the file.
      expect(second).toBe(first);
    } finally {
      unlinkSync(tmp);
      _resetTokenCountCacheForTests();
    }
  });

  test('file growth → cache invalidated, fresh numbers', () => {
    const tmp = `/tmp/token-count-cache-grow-${Date.now()}.jsonl`;
    try {
      _resetTokenCountCacheForTests();
      writeFileSync(tmp, '{"id":"e1"}');
      const first = readTokenCount(tmp);
      expect(first!.lastEntryId).toBe('e1');

      // Append + bump mtime so the change is unambiguous even on a
      // coarse-resolution filesystem.
      writeFileSync(tmp, '{"id":"e1"}\n{"id":"e2","pad":"' + 'x'.repeat(400) + '"}');
      const future = new Date(Date.now() + 2000);
      utimesSync(tmp, future, future);

      const second = readTokenCount(tmp);
      expect(second).not.toBe(first);
      expect(second!.lastEntryId).toBe('e2');
      expect(second!.chars).toBeGreaterThan(first!.chars);
    } finally {
      unlinkSync(tmp);
      _resetTokenCountCacheForTests();
    }
  });
});
