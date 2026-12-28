/**
 * `port-probe.ts` 的守卫 —— 重点钉那些「写错了不会报错、只会静默失效」的地方。
 *
 * ⭐ 2026-12-07：本模块的归属白名单曾与 Rust `endpoints/ownership.rs` **漂移**：
 *   Rust 早已修好「Windows 反斜杠路径一个 marker 都命中不了」（2026-10-23 实测 bug），
 *   sidecar 这份没跟上 ⇒ 这里用单测把**归一化**和**marker 宽度**同时钉住。
 */

import { describe, expect, test } from 'bun:test';

import {
  OWN_MARKERS,
  getProcessCwd,
  getProcessExePath,
  isOwnPath,
  isOwnProcess,
  normalizeForMatch,
} from '../port-probe';

describe('normalizeForMatch / isOwnPath（逐字对齐 Rust ownership.rs）', () => {
  test('⭐ 反斜杠 + 大小写都要归一（否则 Windows 上恒 false）', () => {
    expect(normalizeForMatch('C:\\Users\\devuser\\ClawDao\\bin\\bun.exe')).toBe(
      'c:/users/devuser/clawdao/bin/bun.exe',
    );
  });

  test('macOS 安装版 / 运行时 / dev 仓库 / npm 全局包 ⇒ 认得', () => {
    for (const ours of [
      '/Applications/ClawDao.app/Contents/Resources/embedded/agent-server/bin/bun',
      '/Users/devuser/.clawdao/services/agent-server/bin/bun',
      '/Users/devuser/Documents/projects/Hub/clawdao/packages/clawdao/bin/bun',
      '/Users/devuser/.nvm/versions/node/v24.21.0/lib/node_modules/@clawdao/clawdao/node_modules/bun/bin/bun',
    ]) {
      expect(isOwnPath(ours)).toBe(true);
    }
  });

  test('⭐⭐ Windows 的四种「自家」形态（2026-10-23 真 bug 的回归点）', () => {
    for (const ours of [
      'C:\\Users\\devuser\\AppData\\Local\\ClawDao\\embedded\\agent-server\\bin\\bun.exe',
      'C:\\Users\\devuser\\.clawdao\\services\\agent-server\\bin\\bun.exe',
      'C:\\Projects\\clawdao\\packages\\clawdao\\bin\\bun.exe',
      'C:\\Users\\devuser\\AppData\\Local\\nvm\\v24.21.0\\node_modules\\@clawdao\\clawdao\\node_modules\\bun\\bin\\bun.exe',
    ]) {
      expect(isOwnPath(ours)).toBe(true);
    }
  });

  test('⭐ 别人的 node / postgres / 系统服务 ⇒ 绝不命中（这是 kill 的唯一闸门）', () => {
    for (const foreign of [
      '/usr/local/bin/node',
      '/Users/devuser/.hermes/node/bin/node',
      '/opt/homebrew/bin/postgres',
      '/usr/sbin/cupsd',
      'C:\\Program Files\\nodejs\\node.exe',
    ]) {
      expect(isOwnPath(foreign)).toBe(false);
    }
  });

  test('⭐ marker 宽度不许放宽：与 Rust 同为 4 条', () => {
    expect(OWN_MARKERS).toHaveLength(4);
    for (const m of OWN_MARKERS) {
      expect(m).toBe(m.toLowerCase());
      expect(m.startsWith('/')).toBe(true);
      expect(m.endsWith('/')).toBe(true);
    }
  });
});

describe('进程现场取证', () => {
  test('自己的 pid ⇒ exe 路径查得到、且 isOwnProcess 按路径判（不抛）', () => {
    const exe = getProcessExePath(process.pid);
    expect(exe).not.toBeNull();
    // bun test 跑在仓库里 ⇒ 路径含 /clawdao/ ⇒ 判为自家；不在仓库里就是 false。
    // 两种都合法，钉的是「判据只看路径、且查不到时按不是我们的处理」。
    expect(isOwnProcess(process.pid)).toBe(isOwnPath(exe ?? ''));
  });

  test('⭐ 查不到的 pid ⇒ 一律按「不是我们的」（宁可留着也不误杀）', () => {
    expect(isOwnProcess(0)).toBe(false);
    expect(isOwnProcess(-1)).toBe(false);
    expect(isOwnProcess(2 ** 30)).toBe(false);
  });

  test('getProcessCwd：自己的 pid 查得到，且落在当前工作目录里', () => {
    if (process.platform === 'win32') {
      // Windows 暂不支持 ⇒ 如实返回 null（调用方按「未知」处理）。
      expect(getProcessCwd(process.pid)).toBeNull();
      return;
    }
    const cwd = getProcessCwd(process.pid);
    expect(cwd).not.toBeNull();
    // macOS 上 /var 与 /private/var 可能是同一处 ⇒ 只断言「互为父子目录」。
    const a = (cwd ?? '').replace(/\/+$/, '');
    const b = process.cwd().replace(/\/+$/, '');
    expect(a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)).toBe(true);
  });

  test('getProcessCwd：非法 / 不存在的 pid ⇒ null', () => {
    expect(getProcessCwd(0)).toBeNull();
    expect(getProcessCwd(-1)).toBeNull();
    expect(getProcessCwd(2 ** 30)).toBeNull();
  });
});
