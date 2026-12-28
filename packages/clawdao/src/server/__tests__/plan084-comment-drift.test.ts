/**
 * `plan084-comment-drift.test.ts` —— v1.0.34 / plan 084 · sidecar 侧注释漂移守卫。
 *
 * ⭐ 084 §3 的 #1 / #3 / #4 / #8 都是「**注释说 A、代码是 B**」型不一致
 *   （代码是对的，注释是旧的）⇒ 修法就是改注释。
 *   但「改了注释」没有量具 ⇒ 半年后又会漂回去 ⇒ 这里钉住。
 *
 * ⚠️ **本守卫判的就是注释** ⇒ **不能剥注释**（剥了就没得判）——
 *   这与本仓其它静态守卫的纪律**正好相反**（那些判的是代码形态）。
 *   ⇒ 为避免误伤：
 *   · 只断言**精确的过期字面量**（不是泛泛的「5 分钟」）；
 *   · 只落在**头注释**范围内（历史沿革的正文注释允许提到旧值）。
 *
 * 覆盖：
 *   #1 `routes/approval.ts` 的「120s timeout」（真实口径 60s，fix-26 定）
 *   #3 `ask-user-question.ts` 头注释的「5-minute default timeout」（真实 60s）
 *   #4 同上头注释的「proceeding with default」（真实口径 = recommended option）
 *   #8 `desktop-command.ts` 头注释的回填路由名（实际 = /api/desktop-command/result）
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const SERVER_DIR = new URL('..', import.meta.url).pathname;

/** 读文件的头注释（第一个块注释）。 */
function headerOf(rel: string): string {
  const src = readFileSync(join(SERVER_DIR, rel), 'utf8');
  const end = src.indexOf('*/');
  expect(end).toBeGreaterThan(-1);
  return src.slice(0, end + 2);
}

function sourceOf(rel: string): string {
  return readFileSync(join(SERVER_DIR, rel), 'utf8');
}

describe('plan 084 · sidecar 注释漂移', () => {
  test('#1 审批回执路由不再写「120s timeout」（真实 60s）', () => {
    const src = sourceOf('routes/approval.ts');
    expect(src).not.toContain('120s timeout');
  });

  test('#3 问答扩展的头注释写的是 60s（不是 5-minute）', () => {
    const header = headerOf('extensions/ask-user-question.ts');
    expect(header).not.toContain('5-minute');
    expect(header).toContain('60s default timeout');
  });

  test('#4 超时措辞是「recommended option」（不是「proceeding with default」）', () => {
    const header = headerOf('extensions/ask-user-question.ts');
    expect(header).not.toContain('proceeding with default');
    expect(header).toContain('recommended');
  });

  test('#8 desktop-command 头注释的回填路由名是对的', () => {
    const src = sourceOf('extensions/desktop-command.ts');
    expect(src).not.toContain('/api/create-employee/result');
    expect(src).toContain('/api/desktop-command/result');
  });
});
