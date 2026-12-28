/**
 * approval-gate.test.ts — 审批闸门覆盖面的守卫
 *
 * v1.0.33 / fix-09（Windows 兼容）
 *
 * ⚠️ 守的是一条**安全契约**：
 *   Windows 上没装 Git 时，我们把会话的 shell 换成了 Pi 自带的 `powershell` 工具。
 *   它和 bash 一样能执行任意命令 —— 如果没进 `GATED_TOOLS`，
 *   用户的「授权」开关对它**完全失效**，且没有任何报错（静默的安全回归）。
 *
 *   ⇒ 判据：任何「能执行命令」的工具，都必须在 GATED_TOOLS 里。
 *     这条测试就是防止以后再加 shell 类工具时忘了加。
 */

import { describe, expect, it } from 'vitest';

import { GATED_TOOLS } from '../approval-gate';

describe('approval gate 覆盖面（fix-09）', () => {
  it('① ⭐⭐ bash / powershell / write / edit 全部在闸门内', () => {
    expect(GATED_TOOLS.has('bash')).toBe(true);
    expect(GATED_TOOLS.has('powershell')).toBe(true);
    expect(GATED_TOOLS.has('write')).toBe(true);
    expect(GATED_TOOLS.has('edit')).toBe(true);
  });

  it('② ⭐ 只读工具不进闸门（否则会被无谓地拦）', () => {
    expect(GATED_TOOLS.has('read')).toBe(false);
    expect(GATED_TOOLS.has('install_app')).toBe(false);
  });
});
