/**
 * plan 101 —— 「读上下文占用」必须**永不抛**。
 *
 * 现场（2026-11-07 真机）：员工会话点「确认压缩」⇒ `Internal server error`。
 * 日志：`getContextUsage()` → `calculateContextTokens(undefined)` →
 * `undefined is not an object (evaluating 'usage.totalTokens')`。
 *
 * 两件事必须同时成立：
 *   ① 安全读取器把异常/非法值折成 `undefined`，**不抛**；
 *   ② 生产代码**只有**它允许调 `getContextUsage`（静态守卫，剥注释后扫）。
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  _resetContextUsageWarningForTests,
  readContextUsageSafe,
} from '../context-usage';
import { stripComments } from './helpers/strip-comments';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('readContextUsageSafe —— 正常口径', () => {
  test('SDK 正常返回 ⇒ 原样透传（不改口径）', () => {
    const got = readContextUsageSafe({
      getContextUsage: () => ({ tokens: 267_000, contextWindow: 1_000_000, percent: 26.7 }),
    });
    expect(got).toEqual({ tokens: 267_000, contextWindow: 1_000_000, percent: 26.7 });
  });

  test('tokens: null（刚压缩完）⇒ percent 也是 null', () => {
    const got = readContextUsageSafe({
      getContextUsage: () => ({ tokens: null, contextWindow: 128_000, percent: null }),
    });
    expect(got).toEqual({ tokens: null, contextWindow: 128_000, percent: null });
  });

  test('percent 缺失 ⇒ 由 tokens / window 补出来', () => {
    const got = readContextUsageSafe({
      getContextUsage: () => ({ tokens: 32_000, contextWindow: 128_000, percent: null }),
    });
    expect(got?.percent).toBe(25);
  });

  test('没有 getContextUsage / 返回 undefined / window 非法 ⇒ undefined', () => {
    expect(readContextUsageSafe(undefined)).toBeUndefined();
    expect(readContextUsageSafe({})).toBeUndefined();
    expect(readContextUsageSafe({ getContextUsage: () => undefined })).toBeUndefined();
    expect(
      readContextUsageSafe({
        getContextUsage: () => ({ tokens: 1, contextWindow: 0, percent: 0 }),
      }),
    ).toBeUndefined();
  });
});

describe('readContextUsageSafe —— ⭐ 真机异常（这条不抛，压缩才不会 500）', () => {
  test('getContextUsage() 抛 TypeError ⇒ 返回 undefined，绝不向上抛', () => {
    _resetContextUsageWarningForTests();
    const source = {
      getContextUsage: () => {
        throw new TypeError("undefined is not an object (evaluating 'usage.totalTokens')");
      },
    };
    let result: unknown = 'not-called';
    expect(() => {
      result = readContextUsageSafe(source);
    }).not.toThrow();
    expect(result).toBeUndefined();
  });

  test('同一个进程只警告一次（不会每回合刷屏）', () => {
    _resetContextUsageWarningForTests();
    const calls: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      calls.push(args.map(String).join(' '));
    };
    try {
      const source = {
        getContextUsage: () => {
          throw new Error('boom');
        },
      };
      readContextUsageSafe(source);
      readContextUsageSafe(source);
      readContextUsageSafe(source);
    } finally {
      console.warn = original;
    }
    expect(calls.length).toBe(1);
  });
});

describe('⭐ 静态守卫：生产代码不许直接调 getContextUsage', () => {
  test('只有 context-usage.ts 允许调用（防空抽 + 只允许一处）', () => {
    const hits: Array<{ file: string; count: number }> = [];
    let scanned = 0;

    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        const st = statSync(abs);
        if (st.isDirectory()) {
          if (name === '__tests__' || name === 'node_modules' || name === 'dist') continue;
          walk(abs);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        scanned += 1;
        const src = stripComments(readFileSync(abs, 'utf-8'));
        const count = (src.match(/\.getContextUsage\b/g) ?? []).length;
        if (count > 0) hits.push({ file: relative(SERVER_DIR, abs), count });
      }
    };
    walk(SERVER_DIR);

    // 防空抽：路径/正则坏掉时不能「0 匹配并静默通过」。
    expect(scanned).toBeGreaterThan(80);
    expect(hits.length).toBeGreaterThan(0);

    const offenders = hits.filter((h) => h.file !== 'context-usage.ts');
    expect(offenders).toEqual([]);
  });
});
