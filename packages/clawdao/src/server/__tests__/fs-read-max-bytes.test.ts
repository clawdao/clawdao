/**
 * fs-read-max-bytes.test.ts —— v1.0.37 / plan 148：`read_text_file` 的**限量读**。
 *
 * ## 为什么要这条能力
 *
 * 大文件预览的卡死发生在**渲染**（WebKit 排版超长单行，2.3MB 实测 19.1s），
 * 但「只看开头」这条退路需要**只读文件的前一段** ——
 * 若只在前端截字符串，等于把整份文件都读进了内存。
 * ⇒ `maxBytes` 让服务端**只读前 N 字节**。
 *
 * ## 钉住的契约
 *
 * | `maxBytes` | 期望 |
 * |---|---|
 * | 不传 | **行为与从前完全一致**（全读） |
 * | 小于文件 | 只读前 N 字节 |
 * | 大于文件 | 全读 |
 * | 切在多字节字符中间 | 结果**不含**半个字符（不留 U+FFFD） |
 * | 非法值（0 / 负数 / 小数） | 忽略 ⇒ 等价于不传 |
 * | > 50MB | 报错（限量读也不突破内存上限） |
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { runCommand } from '../commands/registry';

let root: string;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'clawdao-maxbytes-'));
  root = join(base, 'root');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'small.txt'), 'hello world');
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(5000));
  // 「中」是 3 字节 ⇒ 用来测「切在多字节中间」
  writeFileSync(join(root, 'cjk.txt'), '中'.repeat(1000));
});

afterEach(() => {
  try {
    rmSync(resolve(root, '..'), { recursive: true, force: true });
  } catch {
    /* 清理失败不影响断言 */
  }
});

async function read(args: Record<string, unknown>): Promise<string> {
  const res = await runCommand('read_text_file', { root, ...args });
  expect(res.kind).toBe('ok');
  return res.kind === 'ok' ? (res.value as string) : '';
}

describe('read_text_file —— 限量读（maxBytes）', () => {
  test('① 不传 maxBytes ⇒ 全量（行为与从前完全一致）', async () => {
    const text = await read({ path: 'big.txt' });
    expect(text.length).toBe(5000);
  });

  test('② maxBytes 小于文件 ⇒ 只读前 N 字节', async () => {
    const text = await read({ path: 'big.txt', maxBytes: 10 });
    expect(text).toBe('x'.repeat(10));
  });

  test('③ maxBytes 大于文件 ⇒ 全读', async () => {
    const text = await read({ path: 'small.txt', maxBytes: 1024 * 1024 });
    expect(text).toBe('hello world');
  });

  test('④ ⭐ 切在多字节字符中间 ⇒ 不留半个字符（U+FFFD）', async () => {
    // 「中」= 3 字节 ⇒ 读 4 字节 = 1 个完整的「中」+ 半个「中」
    const text = await read({ path: 'cjk.txt', maxBytes: 4 });
    expect(text).toBe('中');
    expect(text.includes(String.fromCharCode(0xfffd))).toBe(false);
  });

  test('⑤ 非法 maxBytes（0 / 负数 / 小数）⇒ 忽略，等价于不传', async () => {
    expect(await read({ path: 'big.txt', maxBytes: 0 })).toHaveLength(5000);
    expect(await read({ path: 'big.txt', maxBytes: -5 })).toHaveLength(5000);
    expect(await read({ path: 'big.txt', maxBytes: 10.5 })).toHaveLength(5000);
  });

  test('⑥ maxBytes 超过 50MB ⇒ 报错（限量读也不突破内存上限）', async () => {
    const res = await runCommand('read_text_file', {
      root,
      path: 'big.txt',
      maxBytes: 60 * 1024 * 1024,
    });
    expect(res.kind).toBe('error');
    if (res.kind === 'error') expect(res.message).toMatch(/maxBytes too large/i);
  });

  test('⑦ 限量读**不绕过**越界防护（root 外的文件照样读不到）', async () => {
    const res = await runCommand('read_text_file', {
      root,
      path: '../outside/secret.txt',
      maxBytes: 10,
    });
    expect(res.kind).toBe('error');
  });
});
