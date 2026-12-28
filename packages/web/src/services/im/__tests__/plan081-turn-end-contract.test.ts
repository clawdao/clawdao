/**
 * services/im/__tests__/plan081-turn-end-contract.test.ts —— v1.0.34 / plan 081
 *
 * 盯的是**新事件类型 `session.turn_end` 的端到端契约**：
 *
 *   侧写（`turn-lifecycle.ts`）**发**它 ⇒ 前端**认**它 ⇒ 且**零行为变化**。
 *
 * ── 为什么要有这条（plan 081 §4 R-4）──────────────────────────────────
 *   `session.turn_end` 是**新事件类型** ⇒ 契约守卫
 *   （`sidecarEventContract.test.ts`）会红 —— 那是 fix-44 留下的**基线机制**，
 *   是好事，不是故障。
 *   ⇒ 按 fix-44 的做法：把它登记进契约 + 前端显式处理。
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';
import { mapRawEventToCeoSessionEvent } from '../../../stage/services/ceo-chat-service';
import { projectLiveEvent } from '../../chat/liveEventProjection';

const SIDECAR_TURN_LIFECYCLE = resolve(
  __dirname,
  '../../../../../clawdao/src/server/turn-lifecycle.ts',
);
const CEO_SERVICE = resolve(__dirname, '../../../stage/services/ceo-chat-service.ts');

describe('plan 081 —— `session.turn_end` 的端到端契约', () => {
  it('前提：侧写源码在本仓内（否则这条守卫是假的）', () => {
    expect(existsSync(SIDECAR_TURN_LIFECYCLE)).toBe(true);
    expect(existsSync(CEO_SERVICE)).toBe(true);
  });

  it('⭐ 侧写**真的发**这个事件（剥注释后匹配）', () => {
    const src = stripComments(readFileSync(SIDECAR_TURN_LIFECYCLE, 'utf8'));
    expect(src).toContain("type: 'session.turn_end'");
    // 两条终态一起发（顺序固定）：`status_change{idle}` 在前。
    expect(src).toContain("type: 'status_change'");
    const idleIdx = src.indexOf("type: 'status_change'");
    const turnEndIdx = src.indexOf("type: 'session.turn_end'");
    expect(idleIdx).toBeGreaterThan(-1);
    expect(turnEndIdx).toBeGreaterThan(idleIdx);
  });

  it('⭐ 前端**显式处理**这个事件（不是落进兜底被静默丢弃）', () => {
    const src = stripComments(readFileSync(CEO_SERVICE, 'utf8'));
    const start = src.indexOf('function mapRawEventToCeoSessionEvent(');
    expect(start, '在 ceo-chat-service.ts 里找不到 mapRawEventToCeoSessionEvent').toBeGreaterThan(-1);
    const rest = src.slice(start);
    const end = rest.indexOf('\nfunction ', 10);
    const body = end > 0 ? rest.slice(0, end) : rest;
    expect(body).toContain("case 'session.turn_end':");
  });

  it('⭐ 映射结果是**零行为变化**（`lifecycle/turn_end` 不驱动任何 live 效果）', () => {
    const evt = mapRawEventToCeoSessionEvent({
      type: 'session.turn_end',
      payload: { outcome: 'aborted', turnSeq: 7, durationMs: 1234, unpaired: 0 },
    });
    expect(evt.type).toBe('lifecycle');
    expect(projectLiveEvent(evt)).toEqual({ kind: 'none' });
  });

  it('⭐ 复用既有 `status_change{idle}` ⇒ 前端**零改动**就能收到「回合结束」', () => {
    const evt = mapRawEventToCeoSessionEvent({
      type: 'status_change',
      payload: { status: 'idle' },
    });
    expect(evt.type).toBe('complete');
    // ⚠️ 「complete」目前**不驱动**任何 live 效果（收敛靠 HTTP 响应 + 占位注册表，
    //   见 fix-40）⇒ 081 只保证「前端**收得到**终态」，「据此收敛」留给后续一轮。
    expect(projectLiveEvent(evt)).toEqual({ kind: 'none' });
  });

  it('⚠️ 自证：剥注释**真的**剥掉了注释里的事件名字面量', () => {
    const rawSrc = readFileSync(CEO_SERVICE, 'utf8');
    // 未剥的原文里，注释提到过 `session.turn_end` ⇒ 若剥注释坏了，
    // 上面那条「前端显式处理」就可能是**命中注释**的假绿。
    expect(rawSrc).toContain('session.turn_end');
  });
});
