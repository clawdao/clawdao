/**
 * src/server/__tests__/session-owner-capability.test.ts
 *
 * v1.0.32 / plan 070 W5 —— **能力按 ownerId 解耦**（不该靠 key 前缀区分）。
 *
 * ## 为什么要这条
 *
 * 2026-10-24 取证：sidecar 里 CEO 的「特殊性」只剩**最后一处真特判** ——
 * `setSessionProject` **只接受** `clawdao:ceo:<id>`
 * ⇒ **员工会话根本绑不了项目**。
 *
 * ⭐ 而「CEO 是员工」⇒ 项目绑定是**会话的通用能力**，不该是 CEO 的特权。
 * ⇒ key 前缀承载的是「**归属**」，不是「**能力**」⇒ 能力判定必须看 ownerId。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-S9a | `setSessionProject` 必须按 sessionId 解析（**任何**会话都能绑） |
 * | G-S9b | 侧car 里不许再硬编码 `clawdao:ceo:` / `clawdao:employee:ceo` 字面量 |
 * | G-S9c | sidecar 侧 CEO 特判点**基线**（不许增长；W4 目标 0） |
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from './helpers/strip-comments';

const SERVER_DIR = join(import.meta.dir, '..');

function readServerSource(rel: string): string {
  return readFileSync(join(SERVER_DIR, rel), 'utf-8');
}

/** 剥注释后仍含 CEO 字面量的文件（唯一来源 identity 除外）。 */
function scanCeoLiteralFiles(): string[] {
  const offenders: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        walk(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        continue;
      }
      if (!entry.name.endsWith('.ts')) continue;
      const file = rel ? `${rel}/${entry.name}` : entry.name;
      if (file === 'session-identity.ts') continue; // ⭐ 唯一来源
      const src = stripComments(readFileSync(join(dir, entry.name), 'utf-8'));
      if (
        src.includes("'clawdao:ceo:'") ||
        src.includes('"clawdao:ceo:"') ||
        src.includes("'clawdao:employee:ceo'") ||
        src.includes('"clawdao:employee:ceo"')
      ) {
        offenders.push(file);
      }
    }
  };
  walk(SERVER_DIR, '');
  return offenders;
}

describe('G-S9a — 项目绑定是会话的通用能力（不是 CEO 的特权）', () => {
  test('⭐ setSessionProject 必须按 sessionId 解析，不许只认 CEO 前缀', () => {
    const src = stripComments(readServerSource('pi-runtime.ts'));
    const start = src.indexOf('export async function setSessionProject');
    expect(start, '没找到 setSessionProject —— 实现搬家了？').toBeGreaterThan(-1);
    const body = src.slice(start, start + 1400);

    expect(body, 'setSessionProject 必须用 normalizeSessionRef 解析出 sessionId').toContain(
      'normalizeSessionRef(',
    );
    expect(
      body,
      'setSessionProject 里还在按 `clawdao:ceo:` 前缀过滤 ⇒ 员工会话绑不了项目',
    ).not.toContain("startsWith('clawdao:ceo:')");
    expect(body, '绑定表的键必须是 sessionId').toContain('ref?.sessionId');
  });
});

describe('G-S9b / G-S9c — CEO 字面量只许住在唯一来源里', () => {
  test('⭐ sidecar 里不许再硬编码 CEO 的 key 字面量', () => {
    const offenders = scanCeoLiteralFiles();
    expect(
      offenders,
      `这些文件还硬编码着 CEO 的 key 字面量（应改用 session-identity 的常量）:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  test('⭐ CEO 特判点基线（不许增长）', () => {
    // ⭐ 基线 = W5 完成时的真实值（剥注释后统计「含 clawdao:ceo 的文件」）。
    //   W4（CEO 落回员工形态）会把它降到 0 ⇒ 那时下调这个数字。
    const BASELINE = 3;
    const offenders: string[] = [];
    const walk = (dir: string, rel: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        const src = stripComments(readFileSync(join(dir, entry.name), 'utf-8'));
        if (src.includes('clawdao:ceo')) offenders.push(rel ? `${rel}/${entry.name}` : entry.name);
      }
    };
    walk(SERVER_DIR, '');
    expect(
      offenders.length,
      `CEO 特判点涨到 ${offenders.length} 个（基线 ${BASELINE}）:\n${offenders.join('\n')}`,
    ).toBeLessThanOrEqual(BASELINE);
  });
});
