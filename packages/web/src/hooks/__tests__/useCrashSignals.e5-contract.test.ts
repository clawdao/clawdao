/**
 * plan 090 守卫 G4/G5 —— **503 契约形状不许被当故障信号**。
 *
 * ## 盯的是什么
 *
 * `gateway_get_status` 是 native-only 命令（`commands/native-only.ts`）⇒ 浏览器
 * 形态下 gateway 必回 **503**，而 `webInvoke()` 会把它变成**契约形状**
 * `{webMode:true, available:false, error:…}`（`webModeNoSentinel.test.ts` 的 G3
 * 逐字钉死它**不是**内部控制流哨兵）。
 *
 * 旧实现：E5 轮询直接读 `status.status` ⇒ 恒 `undefined` ⇒ 每 30s 记一个 strike
 * ⇒ **每 90 秒报一条「sidecar 异常退出」假警报**。
 * 实测时间戳：页面 `00:46:30` 挂载，E5 在 `00:48:00` 到 —— 正好 3 × 30s。
 * ⭐ 而那条 503 **就是 sidecar 自己回的** ⇒ 「sidecar 死了」必假。
 *
 * ⚠️ 为什么测**纯函数**而不是「挂 hook + 假定时器跑 90 秒」：
 * 轮询里的动态 `import()` 在 vitest 的**假定时器**下不会结算（模块解析要真事件
 * 循环）⇒ 那种测试测的是定时器框架，不是判据。判据抽成纯函数后，
 * `strikes` 的推进 / 归零 / 跳过全部可直接断言。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { classifyGatewayStatus, CRASH_STATUS_STRIKES } from '../useCrashSignals';

/** gateway 对 native-only 命令的**契约形状**（逐字取自 `webInvoke` 的 503 分支）。 */
const CONTRACT_SHAPE = {
  webMode: true,
  available: false,
  error: 'Command "gateway_get_status" requires Tauri native runtime',
};

describe('G4 E5 判据：契约形状 ⇒ 跳过；真故障 ⇒ 上报', () => {
  it('⭐⭐⭐ 契约形状：连打 5 次也**不上报**，且 strikes 一步都不推进', () => {
    let strikes = 0;
    for (let i = 0; i < 5; i += 1) {
      const verdict = classifyGatewayStatus(CONTRACT_SHAPE, strikes);
      expect(verdict.report).toBeNull();
      expect(verdict.strikes).toBe(0);
      strikes = verdict.strikes;
    }
  });

  it('⭐ 契约形状**不重置**已有的 strikes（它不是 running）', () => {
    // 假定已经积了 2 个 strike（例如瞬时抖动），来一次契约形状不该把计数抹平
    expect(classifyGatewayStatus(CONTRACT_SHAPE, 2).strikes).toBe(2);
  });

  it('⭐ `status:"error"` 立刻上报（真崩了不等 3 次），且带回真因', () => {
    const verdict = classifyGatewayStatus(
      { status: 'error', error: 'port 5292 held by another instance' },
      0,
    );
    expect(verdict.report).toBe('port 5292 held by another instance');
    expect(verdict.strikes).toBe(0);
  });

  it(`⭐ 连续 ${CRASH_STATUS_STRIKES} 次「不是 running」才报（第 1、2 次只计数）`, () => {
    let strikes = 0;

    const first = classifyGatewayStatus({ status: 'stopped' }, strikes);
    expect(first.report).toBeNull();
    strikes = first.strikes;
    expect(strikes).toBe(1);

    const second = classifyGatewayStatus({ status: 'stopped' }, strikes);
    expect(second.report).toBeNull();
    strikes = second.strikes;
    expect(strikes).toBe(2);

    const third = classifyGatewayStatus({ status: 'stopped' }, strikes);
    expect(third.report).toBe('sidecar 状态异常：stopped');
    expect(third.strikes).toBe(0);
  });

  it('⭐ `running` 把 strikes 归零', () => {
    expect(classifyGatewayStatus({ status: 'running' }, 2)).toEqual({
      strikes: 0,
      report: null,
    });
  });

  it('⭐ 返回值不是对象（undefined / null / 字符串）⇒ 按「不是 running」计数，不炸', () => {
    expect(classifyGatewayStatus(undefined, 0).strikes).toBe(1);
    expect(classifyGatewayStatus(null, 0).strikes).toBe(1);
    expect(classifyGatewayStatus('nope', 2).report).toBe('sidecar 状态异常：unknown');
  });

  it('⭐ `error` 字段不是字符串时不拼出 "[object Object]"', () => {
    const verdict = classifyGatewayStatus({ status: 'error', error: { a: 1 } }, 0);
    expect(verdict.report).toBe('sidecar 状态异常：error');
  });
});

describe('G5 源码级：谓词必须在读 `.status` **之前**，且接线不能被拆', () => {
  const source = stripSourceComments(
    readFileSync(resolve(__dirname, '..', 'useCrashSignals.ts'), 'utf8'),
  );

  it('⭐ `isNativeUnavailableResult` 出现在读 `rec.status` 之前', () => {
    const predicateAt = source.indexOf('isNativeUnavailableResult(status)');
    const readAt = source.indexOf('rec.status');

    expect(predicateAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(-1);
    // ⭐ 顺序才是判据：先识别形状、后读字段。挪到后面 ⇒ 红。
    expect(predicateAt).toBeLessThan(readAt);
  });

  it('⭐ 轮询真的走这条纯函数（不是「写了判据但没人调」）', () => {
    expect(source).toMatch(/classifyGatewayStatus\(status,\s*strikes\)/);
    expect(source).toMatch(/strikes\s*=\s*verdict\.strikes/);
  });

  it('⭐ 注释里确实记着这条坑（判据不是对着空白自证）', () => {
    const raw = readFileSync(resolve(__dirname, '..', 'useCrashSignals.ts'), 'utf8');
    expect(raw).toMatch(/503/);
    expect(raw).toMatch(/90/);
  });
});
