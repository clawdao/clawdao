/**
 * ⭐⭐ v1.0.34 / plan 109 —— 侧写守卫：「会话不在内存表里时，通知仍能落盘」。
 *
 * ## 它守什么
 *
 * `pi-runtime.appendSessionCustomMessage` 的内存路径（`session.sendCustomMessage`）
 * 前提是**会话在 `_employeeEntries` 里** ⇒
 * 侧写重启过、或这个会话**从未在本进程被 prompt 过** ⇒ 找不到 ⇒ 直接 `false`
 * ⇒ 通知落不了盘 ⇒ 用户刷新后**看不见**「员工回报」。
 *
 * ⇒ 本守卫断言：**文件级兜底**真的把 custom 消息写进了 JSONL。
 *
 * @module server/__tests__/plan109-custom-message-fallback
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ⚠️ `paths.ts` 在**模块加载时**读 `CLAWDAO_HOME` ⇒ 必须在 import 之前设好。
const HOME = mkdtempSync(join(tmpdir(), 'clawdao-plan109-'));
process.env.CLAWDAO_HOME = HOME;

const { appendSessionCustomMessage, getSessionFile } = await import('../pi-runtime');
const { appendCustomMessageToFile } = await import('../session-custom-message');

/** 造一个最小的会话 JSONL（Pi SDK 的 SessionManager.open 需要 `session` 头）。 */
function seedSessionFile(sessionKey: string): string {
  const file = getSessionFile(sessionKey);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      type: 'session',
      version: 1,
      id: sessionKey,
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      name: '',
    }) + '\n',
    'utf-8',
  );
  return file;
}

function readEntries(file: string): any[] {
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

describe('plan 109 · G6 —— custom 消息落盘（内存路径 + 文件级兜底）', () => {
  afterAll(() => {
    try {
      rmSync(HOME, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  });

  test('① 文件级：追加一条 custom_message（customType + 正文）', () => {
    const file = seedSessionFile('clawdao:ceo:plan109-file-1');
    const ok = appendCustomMessageToFile(file, 'task-report', '✅ 任务完成：落盘测试');
    expect(ok).toBe(true);

    const entries = readEntries(file);
    const last = entries[entries.length - 1];
    expect(last.type).toBe('custom_message');
    expect(last.customType).toBe('task-report');
    expect(JSON.stringify(last.content)).toContain('落盘测试');
  });

  test('② ⭐ 会话**不在内存表**里 ⇒ appendSessionCustomMessage 仍能落盘（文件级兜底）', async () => {
    const key = 'clawdao:ceo:plan109-fallback-1';
    const file = seedSessionFile(key);

    // 这个会话**从未**在本进程被 prompt 过 ⇒ 内存路径必然找不到 ⇒ 只能走兜底。
    const ok = await appendSessionCustomMessage(key, 'dispatch-report', '【员工回报 · Alex】兜底落盘');
    expect(ok).toBe(true);

    const entries = readEntries(file);
    const last = entries[entries.length - 1];
    expect(last.type).toBe('custom_message');
    expect(last.customType).toBe('dispatch-report');
    expect(JSON.stringify(last.content)).toContain('兜底落盘');
  });

  test('③ 文件不存在 ⇒ 返回 false（不抛、不建文件）', async () => {
    const ok = await appendSessionCustomMessage(
      'clawdao:ceo:plan109-missing-1',
      'task-report',
      '不该落盘',
    );
    expect(ok).toBe(false);
  });
});
