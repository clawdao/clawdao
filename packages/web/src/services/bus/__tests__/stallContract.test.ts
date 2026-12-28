/**
 * stallContract.test.ts — v1.0.33 / plan 074 W4
 *
 * ⭐ **跨端契约守卫**：sidecar 发的事件与 FE 认的事件是**两个仓里的两段代码**
 * （sidecar 在 `src-tauri/resources/embedded/agent-server/`，FE 在 `src/`）。
 * 它们之间只有「事件 type 字符串 + 字段名」这一条**没有任何类型系统保护**的约定。
 *
 * 历史上正是这类约定断过（`session.compacted` 发到字面量 topic，FE 根本收不到）。
 * ⇒ 这条守卫把两端的 type 名与字段名**钉在一起**：任一端改了名字 ⇒ 立刻转红。
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ⭐ plan 076 S1.1：核心主程序搬到 `packages/clawdao/src/server/`
//   （原 `apps/desktop/src-tauri/resources/embedded/agent-server/src/`）。
//   从 `packages/web/src/services/bus/__tests__` 上溯 4 级到 `packages/`。
const PACKAGES_ROOT = resolve(__dirname, '../../../../..');
const SIDECAR_ROOT = resolve(PACKAGES_ROOT, 'clawdao/src/server');
// 前端侧仍相对 `packages/web/`。
const DESKTOP_ROOT = resolve(PACKAGES_ROOT, 'web');

describe('⭐ 停滞事件跨端契约（sidecar ↔ FE）', () => {
  const sidecarSrc = readFileSync(resolve(SIDECAR_ROOT, 'pi-runtime.ts'), 'utf-8');
  const watchdogSrc = readFileSync(resolve(SIDECAR_ROOT, 'stall-watchdog.ts'), 'utf-8');
  const bridgeSrc = readFileSync(
    resolve(DESKTOP_ROOT, 'src/services/bus/stallBridge.ts'),
    'utf-8',
  );
  const adapterSrc = readFileSync(
    resolve(DESKTOP_ROOT, 'src/services/adapters/agent-server.ts'),
    'utf-8',
  );

  test('事件 type 名两端一致', () => {
    expect(sidecarSrc).toContain("type: 'session.stalled'");
    expect(adapterSrc).toContain("'session.stalled'");
  });

  test('字段名两端一致', () => {
    for (const field of ['sessionKey', 'waitedMs', 'turnElapsedMs', 'alertCount', 'thresholdMs']) {
      expect(watchdogSrc, `watchdog 应产出 ${field}`).toContain(field);
      expect(bridgeSrc, `bridge 应消费 ${field}`).toContain(field);
    }
  });

  test('⭐ sidecar 侧**没有** abort/stop 停滞会话的路径（只告警）', () => {
    // 看门狗模块里不能出现任何 abort 调用 —— 深度思考本来就慢，
    // 打断会毁掉整个长回合（plan 074 §7 的铁律）。
    expect(watchdogSrc).not.toMatch(/\.abort\(/);
    expect(watchdogSrc).not.toMatch(/cancelActivePrompt/);
  });

  test('看门狗确实挂在回合生命周期上（begin / output / end）', () => {
    expect(sidecarSrc).toContain('getStallWatchdog().beginTurn(');
    expect(sidecarSrc).toContain('getStallWatchdog().noteOutput(');
    expect(sidecarSrc).toContain('getStallWatchdog().endTurn(');
  });
});
