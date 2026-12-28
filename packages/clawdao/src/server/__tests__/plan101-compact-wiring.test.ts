/**
 * plan 101 —— **接线级**守卫（模块测对了 ≠ 生产在用）。
 *
 * 三件事必须真的被接线，单测纯函数证明不了：
 *   ① `appendSessionMessage` 用 `isDuplicateAssistantAppend` + `toAppendableSessionMessage`；
 *   ② 手动压缩路由在「已经压过 / 没什么可压 / 正忙」时**不**降级折叠；
 *   ③ 自动压缩同样不把正常拒绝当「SDK 不可用」。
 *
 * ⚠️ 静态扫描先剥注释（本仓在这个坑上踩过三次：fix-26 / fix-27 / fix-39）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/strip-comments';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..');
const PI = stripComments(readFileSync(join(SERVER, 'pi-runtime.ts'), 'utf-8'));
const ROUTE = stripComments(
  readFileSync(join(SERVER, 'routes', 'session-manager.ts'), 'utf-8'),
);

function sliceBetween(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('① appendSessionMessage 的接线', () => {
  test('必须去重 + 用合法 AssistantMessage 形状', () => {
    const body = sliceBetween(PI, 'export async function appendSessionMessage', 'export async function deleteSessionFile');
    expect(body).toContain('isDuplicateAssistantAppend(');
    expect(body).toContain('toAppendableSessionMessage(');
  });
});

describe('② 手动压缩：正常拒绝不得降级折叠', () => {
  test('already-compacted / nothing-to-compact / busy 都在 foldSessionWithoutSummary 之前 return', () => {
    const block = sliceBetween(ROUTE, 'if (!outcome.ok) {', 'const after = readTokenCount(file);');
    const foldAt = block.indexOf('foldSessionWithoutSummary(');
    expect(foldAt).toBeGreaterThan(-1);
    for (const reason of ["'already-compacted'", "'nothing-to-compact'", "'busy'"]) {
      const at = block.indexOf(reason);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(foldAt);
    }
  });
});

describe('③ 自动压缩：正常拒绝不得降级折叠', () => {
  test('runAutoCompact 里同样在 fold 之前 return', () => {
    const fnStart = PI.indexOf('async function runAutoCompact(');
    expect(fnStart).toBeGreaterThan(-1);
    const block = PI.slice(fnStart, PI.indexOf('async function publishCompactedEvent', fnStart));
    const failAt = block.indexOf('if (!outcome.ok) {');
    expect(failAt).toBeGreaterThan(-1);
    const tail = block.slice(failAt);
    const foldAt = tail.indexOf('foldSessionWithoutSummary(');
    expect(foldAt).toBeGreaterThan(-1);
    for (const reason of ["'already-compacted'", "'nothing-to-compact'", "'busy'"]) {
      const at = tail.indexOf(reason);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(foldAt);
    }
  });
});
