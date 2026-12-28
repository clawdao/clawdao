/**
 * shell-tool.test.ts — 「给模型哪个 shell」的决策守卫
 *
 * v1.0.33 / fix-09（Windows 兼容）
 *
 * ⚠️ 这个模块守的是一条**用户体验底线**：
 *   Windows 上没装 Git ⇒ Pi 的 bash 工具是死的 ⇒ 员工的工具箱里
 *   一个能执行命令的工具都没有 ⇒ 装应用必然失败（用户 2026-10-20 实测）。
 *   所以「Windows 无 Git ⇒ 必须换成 powershell」这条规则不能被改回去。
 */

import { describe, expect, it } from 'vitest';

import {
  planShellTool,
  isBashAvailable,
  gitBashCandidates,
  type ShellProbe,
} from '../shell-tool';

function probe(over: Partial<ShellProbe> = {}): ShellProbe {
  return {
    platform: 'win32',
    fileExists: () => false,
    whichBash: () => null,
    env: {},
    ...over,
  };
}

describe('gitBashCandidates', () => {
  it('列出 Git for Windows 的已知安装位置', () => {
    const c = gitBashCandidates({ ProgramFiles: 'C:\\Program Files' });
    expect(c).toContain('C:\\Program Files\\Git\\bin\\bash.exe');
    const c2 = gitBashCandidates({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' });
    expect(c2).toContain('C:\\Program Files (x86)\\Git\\bin\\bash.exe');
  });
});

describe('isBashAvailable（判据必须与 Pi 的 getShellConfig 同源）', () => {
  it('① Windows：装了 Git for Windows ⇒ 有 bash', () => {
    const p = probe({
      env: { ProgramFiles: 'C:\\Program Files' },
      fileExists: (f) => f === 'C:\\Program Files\\Git\\bin\\bash.exe',
    });
    expect(isBashAvailable(p)).toBe(true);
  });

  it('② Windows：PATH 上有 bash.exe ⇒ 有 bash', () => {
    const p = probe({ whichBash: () => 'C:\\msys64\\usr\\bin\\bash.exe' });
    expect(isBashAvailable(p)).toBe(true);
  });

  it('③ Windows：什么都没有 ⇒ 没有 bash（用户的真实情况）', () => {
    expect(isBashAvailable(probe())).toBe(false);
  });

  it('④ 非 Windows ⇒ 一律有 shell（Pi 会退回 sh）', () => {
    expect(isBashAvailable(probe({ platform: 'darwin' }))).toBe(true);
  });
});

describe('planShellTool', () => {
  it('① ⭐⭐ Windows 无 Git ⇒ 换 powershell，并把注定失败的 bash 摘掉', () => {
    const plan = planShellTool(probe());
    expect(plan.usePowerShell).toBe(true);
    expect(plan.excludeBash).toBe(true);
    // 必须告诉模型用 PowerShell 语法，否则它还会照 bash 的习惯写命令
    expect(plan.note).toContain('powershell');
    expect(plan.note).toContain('PowerShell 语法');
  });

  it('② ⭐ Windows 装了 Git ⇒ 保持 bash（别给模型两种语法）', () => {
    const plan = planShellTool(probe({ whichBash: () => 'C:\\Git\\bin\\bash.exe' }));
    expect(plan.usePowerShell).toBe(false);
    expect(plan.excludeBash).toBe(false);
    expect(plan.note).toBe('');
  });

  it('③ ⭐ 非 Windows ⇒ 完全不动（macOS/Linux 保持现状）', () => {
    const plan = planShellTool(probe({ platform: 'darwin' }));
    expect(plan.usePowerShell).toBe(false);
    expect(plan.excludeBash).toBe(false);
    expect(plan.note).toBe('');
  });
});
