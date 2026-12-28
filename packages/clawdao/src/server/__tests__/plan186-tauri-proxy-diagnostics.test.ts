/**
 * plan 186 W4 —— **路由真的会把诊断行打出来**（守卫纯函数不够）。
 *
 * ## 为什么这条守卫不可省
 *
 *   `describeCommandObservation` 是纯函数 ⇒ 它可以被测得很漂亮；
 *   但**路由有没有真的调用它**是另一件事 —— 上一次这类事故
 *   （2026-12-11 的 `employee_update` 超时）恰恰是「**日志里什么都没有**」，
 *   而当时路由里**压根没有诊断这段逻辑** ⇒ 纯函数测试再好看也证明不了现场。
 *
 *   ⇒ 这里走**真实路由**（`app.request`）+ **真实 abort 信号**：
 *     客户端在命令执行前就断开 ⇒ sidecar 必须留下一行
 *     「client disconnected」⇒ 下次同样的故障，日志里就有答案。
 *
 * ⭐ 判据不与被测对象共用口径：断言的是**路由调用后的 `console.warn` 内容**
 *   （而不是「某个内部函数被调用过」）。
 */

import { describe, test, expect } from 'bun:test';
import { app } from '../launcher';
import { getAuthToken } from '../auth';

/** 抓一段时间里的 `console.warn` 输出。 */
async function captureWarnings<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  try {
    const result = await fn();
    return { result, warnings };
  } finally {
    console.warn = original;
  }
}

describe('plan 186 W4 · POST /api/tauri/:cmd 的诊断', () => {
  test('⭐ ① 客户端已断开 ⇒ 必须留下「client disconnected」这一行', async () => {
    const controller = new AbortController();
    // ⚠️ **先** abort 再发请求 ⇒ signal 已经是 aborted 状态
    //   （已 abort 的 signal 不会再派发 abort 事件 ⇒ 路由必须先读 `.aborted`）。
    controller.abort();

    const { result, warnings } = await captureWarnings(async () => {
      return await app.request('/api/tauri/employee_list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getAuthToken()}`,
        },
        body: JSON.stringify({ orgId: 'plan186-no-such-org' }),
        signal: controller.signal,
      });
    });

    // 命令本身仍然**照常执行**（sidecar 不因为客户端跑了就不干活）。
    expect(result.status).toBe(200);
    // ⭐ 关键断言：日志里必须出现「客户端先放弃了」这一行。
    expect(
      warnings.some((w) => w.includes('client disconnected') && w.includes('employee_list')),
      `断开时没有留下诊断行（实际 warnings=${JSON.stringify(warnings)}）`,
    ).toBe(true);
  });

  test('⭐ ② 客户端正常 ⇒ **不许**出现「client disconnected」（不制造噪音）', async () => {
    const { result, warnings } = await captureWarnings(async () => {
      return await app.request('/api/tauri/employee_list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getAuthToken()}`,
        },
        body: JSON.stringify({ orgId: 'plan186-no-such-org' }),
      });
    });

    expect(result.status).toBe(200);
    expect(warnings.some((w) => w.includes('client disconnected'))).toBe(false);
  });
});
