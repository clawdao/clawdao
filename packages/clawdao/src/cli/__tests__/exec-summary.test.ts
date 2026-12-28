/**
 * cli/__tests__/exec-summary.test.ts — v1.0.33 / plan 077
 *
 * CLI 侧「人话层」的守卫。
 *
 * ⭐ 背景：CLI 原来只打印 `[工具] bash`（工具名）⇒ 用户看不懂；
 *   plan 077 把人话层提到 `shared/exec-summary.ts`（**唯一真相源**，
 *   桌面端也引同一份）⇒ CLI 必须显示同一套措辞。
 *
 * 本文件守三件事：
 *   ① `tool_event` → 人话一行（不是工具名）
 *   ② 并行调用按 `toolCallId` 配对（不串台）
 *   ③ 回合末摘要与桌面端**逐字一致**（同源 ⇒ 措辞必然一致）
 */
import { describe, expect, test } from 'bun:test';

import { beginStep, endStep, summaryLine, toolEventLine, type CliStep } from '../exec-summary';

describe('CLI 人话层（plan 077）', () => {
  test('tool_call → 人话一行（不是工具名）', () => {
    const bash = toolEventLine({ toolName: 'bash', args: { command: 'cat package.json' } });
    expect(bash).toBe('查看文件 package.json');

    const read = toolEventLine({ toolName: 'read', args: { path: '/p/src/html-render.ts' } });
    expect(read).toBe('查看文件 html-render.ts');

    const test_ = toolEventLine({ toolName: 'bash', args: { command: 'npm test' } });
    expect(test_).toBe('运行测试');
  });

  test('认不出来的载荷 ⇒ 不打印（不猜）', () => {
    expect(toolEventLine(undefined)).toBeUndefined();
    expect(toolEventLine({})).toBeUndefined();
  });

  test('并行调用按 toolCallId 配对（不串台）', () => {
    const steps: CliStep[] = [];
    beginStep(steps, { toolName: 'bash', args: { command: 'ls -la' }, toolCallId: 'c1' }, 1000);
    beginStep(steps, { toolName: 'read', args: { path: '/p/a.ts' }, toolCallId: 'c2' }, 1010);

    // 先回 c2 的结果（乱序到达）
    const r2 = endStep(steps, { toolName: 'read', result: 'a\nb', isError: false, toolCallId: 'c2' }, 1200);
    expect(r2.step?.status).toBe('completed');
    expect(r2.step?.kind).toBe('read');
    // c1 还挂着
    expect(steps.find((s) => s.callId === 'c1')?.status).toBe('running');

    const r1 = endStep(steps, { toolName: 'bash', result: 'total 1440', isError: false, toolCallId: 'c1' }, 1500);
    expect(r1.step?.status).toBe('completed');
    expect(steps.find((s) => s.callId === 'c1')?.durationMs).toBe(500);
  });

  test('失败 ⇒ 状态 failed + 一行原因', () => {
    const steps: CliStep[] = [];
    beginStep(steps, { toolName: 'bash', args: { command: 'npm test' }, toolCallId: 'c1' }, 1000);
    const r = endStep(steps, { toolName: 'bash', result: 'FAIL a.test.ts\n  expected 16, got 15', isError: true, toolCallId: 'c1' }, 2000);
    expect(r.step?.status).toBe('failed');
    expect(r.desc?.note).toContain('FAIL a.test.ts');
  });

  test('同一 callId 重放 ⇒ 只记一次（摘要的步数不能虚高）', () => {
    const steps: CliStep[] = [];
    beginStep(steps, { toolName: 'bash', args: { command: 'ls -la' }, toolCallId: 'c1' }, 1000);
    beginStep(steps, { toolName: 'bash', args: { command: 'ls -la' }, toolCallId: 'c1' }, 1001);
    expect(steps).toHaveLength(1);
    expect(summaryLine(steps)).toContain('执行了 1 步');
  });

  test('回合末摘要：一行人话（与桌面端同源同措辞）', () => {
    const steps: CliStep[] = [];
    beginStep(steps, { toolName: 'read', args: { path: '/p/a.ts' }, toolCallId: 'c1' }, 1000);
    endStep(steps, { toolName: 'read', result: 'x', toolCallId: 'c1' }, 1100);
    beginStep(steps, { toolName: 'read', args: { path: '/p/b.ts' }, toolCallId: 'c2' }, 1200);
    endStep(steps, { toolName: 'read', result: 'y', toolCallId: 'c2' }, 1300);
    beginStep(steps, { toolName: 'bash', args: { command: 'npm test' }, toolCallId: 'c3' }, 1400);
    endStep(steps, { toolName: 'bash', result: 'ok', toolCallId: 'c3' }, 1500);

    const line = summaryLine(steps);
    expect(line).toBeDefined();
    expect(line).toContain('执行了 3 步');
    // ⭐ 全部成功时**不出现徽章**（Codex 式：成功徽章是噪音）
    expect(line).not.toContain('全部成功');
    expect(line).toContain('查看 2 个文件');
    expect(line).toContain('执行 1 条命令');
  });

  test('没有工具调用 ⇒ 不打摘要行', () => {
    expect(summaryLine([])).toBeUndefined();
  });
});
