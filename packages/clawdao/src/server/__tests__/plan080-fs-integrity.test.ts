/**
 * __tests__/plan080-fs-integrity.test.ts —— v1.0.34 / plan 080
 *
 * 两条真机控制台错误（2026-11-01）在 sidecar 侧的根因：
 *
 *  ① **启动即 4 条 400** —— 前端按时清理陈旧临时项，目标早就不在了，
 *     旧的 `deleteEntry` 抛 `Failed to read metadata` ⇒ 路由映射成 400。
 *     ⇒ 删除必须**幂等**（`rmSync` 本来就用 `force: true`）。
 *  ② `readTextFile` 的两种「读不到」（不存在 / 是目录）原本共用一句
 *     含糊的 `Failed to read metadata`（目录还会冒出底层 EISDIR）。
 *     ⇒ 给能看懂的文案；**状态码映射不动**（仍是 400）。
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deleteEntry, readTextFile } from '../commands/fs';

const root = mkdtempSync(join(tmpdir(), 'clawdao-plan080-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('deleteEntry —— 删除必须幂等', () => {
  test('目标不存在 ⇒ 直接成功（不抛错，前端不会拿到 400）', () => {
    expect(() => deleteEntry({ root, path: 'nope/never-existed.txt' })).not.toThrow();
    expect(existsSync(join(root, 'nope'))).toBe(false);
  });

  test('文件存在 ⇒ 照旧删掉', () => {
    const file = join(root, 'to-delete.txt');
    writeFileSync(file, 'x');
    deleteEntry({ root, path: 'to-delete.txt' });
    expect(existsSync(file)).toBe(false);
  });

  test('目录存在 ⇒ 递归删掉（force 不变，行为与改动前一致）', () => {
    const dir = join(root, 'dir-to-delete');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'inner.txt'), 'x');
    deleteEntry({ root, path: 'dir-to-delete' });
    expect(existsSync(dir)).toBe(false);
  });

  test('连删两次也不抛（幂等 ⇔ 可重试）', () => {
    const file = join(root, 'twice.txt');
    writeFileSync(file, 'x');
    deleteEntry({ root, path: 'twice.txt' });
    expect(() => deleteEntry({ root, path: 'twice.txt' })).not.toThrow();
  });
});

describe('readTextFile —— 两种「读不到」的文案', () => {
  test('不存在 ⇒ `File not found: <path>`', () => {
    expect(() => readTextFile({ root, path: 'missing.txt' })).toThrow('File not found: missing.txt');
  });

  test('是目录 ⇒ `Path is a directory: <path>`', () => {
    mkdirSync(join(root, 'a-dir'), { recursive: true });
    expect(() => readTextFile({ root, path: 'a-dir' })).toThrow('Path is a directory: a-dir');
  });

  test('正常文件仍能读（改动没有波及主路径）', () => {
    writeFileSync(join(root, 'ok.txt'), 'hello');
    expect(readTextFile({ root, path: 'ok.txt' })).toBe('hello');
  });
});
