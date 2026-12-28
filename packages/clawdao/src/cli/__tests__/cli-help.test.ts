/**
 * plan 076 W5 —— **CLI 的「查帮助不许干活」**守卫。
 *
 * ⭐ 背景（实测踩到）：`clawdao desktop --help` 会**真的去拉起桌面端**
 * —— 因为 `--help` 只在**第一个**参数位置被识别（`clawdao --help`），
 * 子命令后面的 `--help` 被当成了普通参数 ⇒ 直接执行了命令。
 *
 * ⭐ 「看起来是查帮助、实际干了事」是最容易被误用的一类行为
 *   （`clawdao desktop --help` 会弹出一个应用窗口）。
 *
 * ⇒ 守卫：任何名词后面带 `--help` / `-h` ⇒ **只打印帮助、绝不执行**。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import { main } from '../index';

const realLog = console.log;
const realError = console.error;
let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  out = [];
  err = [];
  console.log = (...args: unknown[]) => {
    out.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    err.push(args.map(String).join(' '));
  };
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
});

/** 跑一次 CLI。 */
async function run(...args: string[]): Promise<number> {
  return main(['node', 'clawdao', ...args]);
}

describe('CLI —— 子命令级 --help', () => {
  test('⭐ `desktop --help` ⇒ 打印帮助，**不执行**', async () => {
    const code = await run('desktop', '--help');
    expect(code).toBe(0);
    const all = [...out, ...err].join('\n');
    expect(all).toContain('clawdao');
    // ⭐ 绝不能出现「已启动」这类**执行**痕迹
    expect(all).not.toContain('已启动');
  });

  test('⭐ `gateway --help` ⇒ 打印帮助，不起 gateway', async () => {
    const code = await run('gateway', '--help');
    expect(code).toBe(0);
    const all = [...out, ...err].join('\n');
    expect(all).toContain('gateway');
    expect(all).not.toContain('sidecar auto-started');
  });

  test('⭐ `-h` 同样被识别', async () => {
    const code = await run('desktop', '-h');
    expect(code).toBe(0);
    expect([...out, ...err].join('\n')).not.toContain('已启动');
  });

  test('⭐ 每个名词都有用法提示', async () => {
    for (const noun of ['desktop', 'gateway', 'doctor', 'agent', 'onboard', 'version']) {
      const code = await run(noun, '--help');
      expect(code).toBe(0);
      expect([...out, ...err].join('\n')).toContain('clawdao');
    }
  });

  test('⭐ `version --help` 打印帮助（不是版本号）—— 顺序一致性', async () => {
    const code = await run('version', '--help');
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('clawdao');
  });

  test('⭐ `version` / `--version` 仍打印版本号', async () => {
    await run('version');
    expect(out.join('\n').trim()).toMatch(/^\d+\.\d+\.\d+$/);
    out = [];
    await run('--version');
    expect(out.join('\n').trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('顶层 `--help` 仍然正常', async () => {
    const code = await run('--help');
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('clawdao — 本地 AI 数字员工运行时');
  });

  test('⭐ 未知名词 ⇒ 报错（不是静默成功）', async () => {
    const code = await run('不存在的命令');
    expect(code).not.toBe(0);
  });
});
