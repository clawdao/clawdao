/**
 * src/server/__tests__/session-identity-provenance.test.ts
 *
 * v1.0.32 / plan 070 W2 —— **会话 id 的来源必须是 ClawDao**（⇒ 与 SDK 物理同源）。
 *
 * ## 为什么这条最重要
 *
 * fix-27 的根因是「两把钥匙开一把锁」：
 * 扩展按 SDK 的 sessionId 计数、侧写按自己的 key 重置 ⇒ 两边操作的是 Map 里
 * **不同的条目** ⇒ 重置无效 ⇒ 回合级预算退化成「会话级永久配额」。
 *
 * ⭐ 根治不是「两处都记得用同一个 key」（约定 ⇒ 迟早再犯），
 * 而是**只有一个字符串** ⇒ 办法 = **由 ClawDao 生成 sessionId 并写进
 * JSONL header.id** ⇒ SDK 打开时读到的就是它。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-S2a | 新建会话文件时，header.id == 我们指定的 id（不是 SDK 自己生成的） |
 * | G-S2b | 已存在的文件**一个字都不改**（旧会话的 id 不能被悄悄换掉） |
 * | G-S2c | pi-runtime 里 `ensureSessionFileWithId` 必须在 `SessionManager.open` **之前**调用 |
 * | G-S2d | `SessionEntry.sessionId` 必须取自 `manager.getSessionId()`（= header.id） |
 * | G-S2e | 跨边界状态（回合预算）必须用 `entry.sessionId`，不许用 `entry.key` |
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSessionFileWithId, readSessionFileHeader } from '../session-file';
import { stripComments } from './helpers/strip-comments';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-prov-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('G-S2a / G-S2b — 会话 id 由 ClawDao 创建', () => {
  test('⭐ 新建文件时 header.id == 我们指定的 id', () => {
    const file = join(dir, 'ceo', 'sess-1.jsonl');
    const id = ensureSessionFileWithId(file, 'my-session-id');
    expect(id).toBe('my-session-id');

    const header = readSessionFileHeader(file)!;
    expect(header.id).toBe('my-session-id');
    expect(header.type).toBe('session');
    // 写出的第一行必须是合法 JSON（SDK 打开时读它）
    const firstLine = readFileSync(file, 'utf8').split('\n')[0];
    expect(() => JSON.parse(firstLine)).not.toThrow();
  });

  test('⭐ 不指定 id 时由我们生成 uuid v4（不是 SDK 顺手生成）', () => {
    const file = join(dir, 'sess-2.jsonl');
    const id = ensureSessionFileWithId(file);
    expect(id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(readSessionFileHeader(file)!.id).toBe(id);
  });

  test('⭐ 已存在的文件一个字都不改（旧会话的 id 不能被悄悄换掉）', () => {
    const file = join(dir, 'old.jsonl');
    const original = [
      JSON.stringify({ type: 'session', version: 3, id: 'old-uuid-1234' }),
      JSON.stringify({ type: 'user', id: 'm1', text: 'hi' }),
      '',
    ].join('\n');
    writeFileSync(file, original, 'utf8');

    const returned = ensureSessionFileWithId(file, 'new-id-should-be-ignored');
    expect(returned, '已存在文件时必须返回原有 id').toBe('old-uuid-1234');
    expect(readFileSync(file, 'utf8')).toBe(original);
  });

  test('⭐ 目录不存在时自动创建', () => {
    const file = join(dir, 'a', 'b', 'c', 'sess.jsonl');
    ensureSessionFileWithId(file, 'deep-id');
    expect(existsSync(file)).toBe(true);
    expect(readSessionFileHeader(file)!.id).toBe('deep-id');
  });
});

describe('G-S2c / G-S2d / G-S2e — sidecar 侧的接线', () => {
  const runtime = readFileSync(
    join(import.meta.dir, '..', 'pi-runtime.ts'),
    'utf8',
  );
  const src = stripComments(runtime);

  test('⭐ ensureSessionFileWithId 必须在打开会话（openSessionFile）之前调用', () => {
    const ensureAt = src.indexOf('ensureSessionFileWithId(file');
    // ⭐ plan 196 / P2-8：打开入口收敛到 `session-open.ts::openSessionFile()`
    //   （1.8.0 起 `SessionManager.open` 的 sessionDir 语义变了，见该文件头注）
    //   ⇒ 判据跟着改成新入口名，否则这条会「找不到调用」而红，
    //     或被下一个改法随手改成恒真。
    const openAt = src.indexOf('openSessionFile(file)');
    expect(ensureAt, '没找到 ensureSessionFileWithId 调用 —— 实现搬家了？').toBeGreaterThan(-1);
    expect(openAt, '没找到 openSessionFile 调用 —— 打开入口改名了？').toBeGreaterThan(-1);
    expect(
      ensureAt,
      'ensureSessionFileWithId 必须在打开会话**之前** ⇒ ' +
        '否则 SDK 会自己 newSession() 生成另一个 id ⇒ 两侧不同源',
    ).toBeLessThan(openAt);
  });

  test('⭐ SessionEntry.sessionId 必须取自 manager.getSessionId()', () => {
    expect(src).toContain('sessionId: manager.getSessionId()');
  });

  test('⭐ 跨边界状态必须用 entry.sessionId，不许用 entry.key', () => {
    // 回合预算：重置与读硬收尾原因都必须按 sessionId。
    // ⭐ plan 189 —— 字面量改正则：beginUserTurnBudget(entry, …) 现在还传
    //   now / unattended 选项，守卫量的仍是「第一个参数是整个 entry」。
    expect(src).toMatch(/beginUserTurnBudget\(\s*entry\s*[,)]/);
    // ⭐ v1.0.33 / fix-27 W7：预算型硬收尾已退役 ⇒ 只剩「空转收尾」。
    expect(src).toContain('readLastTurnSpinStop(entry)');
    // ⚠️ 不许出现「自己挑 key」的写法。
    expect(src).not.toMatch(/resetTurnBudget\(\s*entry\.(key|sdkSessionId)\s*\)/);
    expect(src).not.toMatch(/getLastTurnBudgetStop\(\s*entry\.(key|sdkSessionId)\s*\)/);
  });

  test('⭐ 销毁会话时必须按 sessionId 清预算状态', () => {
    expect(src).toContain('clearTurnBudgetState(old.sessionId)');
    expect(src).not.toContain('clearTurnBudgetState(old.sdkSessionId)');
  });
});
