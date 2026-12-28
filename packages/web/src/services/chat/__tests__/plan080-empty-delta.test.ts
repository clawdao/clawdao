/**
 * services/chat/__tests__/plan080-empty-delta.test.ts —— v1.0.34 / plan 080
 *
 * 「空增量不产生新状态」。2026-11-01 真机卡死里，**放大环节**就在这一层：
 *
 *   侧写每帧空 `text` ⇒ `projectLiveEvent` 产出 `{kind:'text_delta',delta:''}`
 *   ⇒ `applyLiveEffect` 返回**新对象** ⇒ 调用方认为「状态变了」 ⇒ dispatch
 *   ⇒ React 渲染嵌套超限（#185） ⇒ 弹窗画不出 / 点不动。
 *
 * ⇒ 两条硬判据：
 *   ① `projectLiveEvent` 对空 text / 空 thinking 帧返回 `{ kind: 'none' }`；
 *   ② `applyLiveEffect` 对空 delta 返回**同一引用**（`toBe`，不是 `toEqual`）。
 *
 * ⚠️ ②必须用 `toBe`：`toEqual` 对「结构相同的新对象」也通过 ⇒ 正好漏掉这个 bug。
 */

import { describe, expect, it } from 'vitest';

import { applyLiveEffect, projectLiveEvent, EMPTY_LIVE_STATE } from '../liveEventProjection';
import type { CeoSessionEvent } from '../../im/ceoSessionEvents';

const emptyText = { type: 'text_delta', text: '' } as unknown as CeoSessionEvent;
const emptyThinking = { type: 'thinking_delta', text: '' } as unknown as CeoSessionEvent;

describe('plan080 / projectLiveEvent —— 空增量 ⇒ none', () => {
  it('空 text_delta ⇒ none', () => {
    expect(projectLiveEvent(emptyText)).toEqual({ kind: 'none' });
  });

  it('空 thinking_delta ⇒ none', () => {
    expect(projectLiveEvent(emptyThinking)).toEqual({ kind: 'none' });
  });

  it('非空增量行为不变（没有把正常帧一起挡掉）', () => {
    expect(
      projectLiveEvent({ type: 'text_delta', text: '好' } as unknown as CeoSessionEvent),
    ).toEqual({ kind: 'text_delta', delta: '好' });
    expect(
      projectLiveEvent({ type: 'thinking_delta', text: '想' } as unknown as CeoSessionEvent),
    ).toEqual({ kind: 'thinking_delta', delta: '想' });
  });
});

describe('plan080 / applyLiveEffect —— 空 delta 必须返回同一个引用', () => {
  it('空 text delta ⇒ 同一引用', () => {
    const state = { content: '已有正文', thinkingBlocks: [] };
    expect(applyLiveEffect(state, { kind: 'text_delta', delta: '' })).toBe(state);
  });

  it('空 thinking delta ⇒ 同一引用', () => {
    const state = { content: '已有正文', thinkingBlocks: [] };
    expect(applyLiveEffect(state, { kind: 'thinking_delta', delta: '' })).toBe(state);
  });

  it('`none` 效果仍是同一引用（回归：原有语义不变）', () => {
    expect(applyLiveEffect(EMPTY_LIVE_STATE, { kind: 'none' })).toBe(EMPTY_LIVE_STATE);
  });

  it('非空 delta 产生**新**状态（真的内容不能被吞掉）', () => {
    const state = { content: 'A', thinkingBlocks: [] };
    const next = applyLiveEffect(state, { kind: 'text_delta', delta: 'B' });
    expect(next).not.toBe(state);
    expect(next.content).toBe('AB');
  });
});
