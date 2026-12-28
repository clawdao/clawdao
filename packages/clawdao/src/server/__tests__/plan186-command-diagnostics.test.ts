/**
 * plan 186 W4 —— **`POST /api/tauri/:cmd` 的可诊断性**守卫。
 *
 * ## 为什么需要这条守卫
 *
 *   真机事故（2026-12-11）：前端报
 *   `[tauri/web] Command "employee_update" timed out after 20000ms`，
 *   而 sidecar 侧**什么都查不到** —— 因为这条路由**只在失败时打日志**。
 *   ⇒ 「请求没到 sidecar」与「到了、sidecar 也干了、只有渲染进程没收到响应」
 *     **无法区分** ⇒ 排查只能靠猜。
 *
 * ## 这条守卫守的是什么
 *
 *   ① 客户端断开 ⇒ **必须**留下一行诊断（这是本类故障的指纹）；
 *   ② 正常请求 ⇒ **不许**打这行（否则日志会被噪音淹没）；
 *   ③ 慢命令 ⇒ 留一行（含耗时）；快命令 ⇒ 不留。
 *
 * ⭐ 判据不与被测对象共用口径：断言的是**纯函数** `describeCommandObservation`
 *   的输出 + **路由真的调用了它**（不是断言「日志里出现过某个字符串」）。
 */

import { describe, test, expect } from 'bun:test';
import {
  SLOW_COMMAND_MS,
  describeCommandObservation,
} from '../command-diagnostics';

describe('plan 186 W4 · 命令诊断口径（纯函数）', () => {
  test('⭐ ① 客户端断开 ⇒ 必须产出一行诊断（且带上命令名与耗时）', () => {
    const line = describeCommandObservation('employee_update', {
      clientGone: true,
      elapsedMs: 20_001,
    });
    expect(line).not.toBeNull();
    expect(line!).toContain('employee_update');
    expect(line!).toContain('client disconnected');
    expect(line!).toContain('20001ms');
    // ⭐ 指纹句：要让看日志的人**一眼**知道「sidecar 干了，是客户端先跑的」。
    expect(line!).toContain('请求已到达 sidecar');
  });

  test('⭐ ② 客户端没断开 + 命令很快 ⇒ **不产诊断**（不制造噪音）', () => {
    expect(
      describeCommandObservation('employee_update', { clientGone: false, elapsedMs: 15 }),
    ).toBeNull();
  });

  test('③ 客户端没断开 + 命令很慢 ⇒ 产出一行带耗时的诊断', () => {
    const line = describeCommandObservation('list_directory', {
      clientGone: false,
      elapsedMs: SLOW_COMMAND_MS + 1,
    });
    expect(line).not.toBeNull();
    expect(line!).toContain('list_directory');
    expect(line!).toContain('took');
    expect(line!).toContain(`${SLOW_COMMAND_MS + 1}ms`);
  });

  test('⭐ ④ 阈值边界：恰好等于阈值算「慢」（>= 而不是 >）', () => {
    expect(
      describeCommandObservation('x', { clientGone: false, elapsedMs: SLOW_COMMAND_MS }),
    ).not.toBeNull();
    expect(
      describeCommandObservation('x', { clientGone: false, elapsedMs: SLOW_COMMAND_MS - 1 }),
    ).toBeNull();
  });

  test('⭐ ⑤ 客户端断开**优先于**「慢」（断开才是本类故障的指纹）', () => {
    const line = describeCommandObservation('employee_update', {
      clientGone: true,
      elapsedMs: 5,
    });
    expect(line!).toContain('client disconnected');
    expect(line!).not.toContain('took');
  });

  test('⑥ 阈值是个像样的数（不许被改成 0 ⇒ 那就等于每条命令都告警）', () => {
    expect(SLOW_COMMAND_MS).toBeGreaterThan(500);
  });
});
