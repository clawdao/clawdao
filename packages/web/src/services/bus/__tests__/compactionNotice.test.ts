/**
 * src/services/bus/__tests__/compactionNotice.test.ts — v1.0.33 / fix-30
 *
 * 钉住「**正在压缩** / **已压缩**」两条提示真的落到 UI 状态。
 *
 * ## 背景（2026-10-25 用户实测）
 *
 * > 「每次会话压缩，正常应该输出一行文字提醒，显示会话正在压缩，或已经压缩，
 * > 让用户了解，但是目前没有从执行的步骤里看到任何关于会话压缩的步骤。」
 *
 * ⭐ 真机取证：会话 JSONL 里有 **6 个 compaction entry**（压缩**确实**发生了），
 * 但侧写日志里 `auto-compact` **一行都没有** ⇒ 真机上的压缩是
 * **Pi SDK 自己贴窗时压的**（`compaction_start` / `compaction_end`），
 * 而**侧写压根没监听** ⇒ 事件被丢弃 ⇒ 前端这两条提示**永远不出现**。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-F1 | `session.compacting` ⇒ `compactPhase = 'compacting'`（药丸显示「正在压缩…」） |
 * | G-F2 | `session.compacted` ⇒ `autoCompactNotice` 有值（药丸显示「已自动整理 114k→34k」） |
 * | G-F3 | 自动压缩完成后 phase **复位**为 `idle`（否则「正在压缩」会一直挂着） |
 * | G-F4 | 形状不对的事件（没有 sessionKey）⇒ 静默忽略，不污染状态 |
 */
import { describe, expect, test } from 'vitest';
import { store } from '../../../store';
import { selectAutoCompactNotice, selectCompactPhase } from '../../../store/slices/tokenUsage.slice';
import {
  handleSessionCompactedEvent,
  handleSessionCompactingEvent,
} from '../tokenUsageBridge';

const KEY = 'clawdao:ceo:ceo-fix30-compaction';

describe('fix-30 — 压缩提示必须真的落到 UI 状态', () => {
  test('⭐ G-F1：session.compacting ⇒ compactPhase = compiling', () => {
    const ok = handleSessionCompactingEvent({ sessionKey: KEY, tokensBefore: 114_434 });
    expect(ok).toBe(true);
    expect(selectCompactPhase(store.getState(), KEY)).toBe('compacting');
  });

  test('⭐ G-F2：session.compacted ⇒ 出现「已自动整理」提示（带前后 token 数）', () => {
    handleSessionCompactingEvent({ sessionKey: KEY, tokensBefore: 114_434 });
    const ok = handleSessionCompactedEvent({
      sessionKey: KEY,
      tokensBefore: 114_434,
      tokensAfter: 22_598,
      manual: false,
      via: 'sdk',
    });
    expect(ok).toBe(true);
    const notice = selectAutoCompactNotice(store.getState(), KEY);
    expect(notice, '自动压缩的可见提示没有落进状态 ⇒ 药丸什么都不会显示').not.toBeNull();
    expect(notice!.tokensBefore).toBe(114_434);
    expect(notice!.tokensAfter).toBe(22_598);
  });

  test('⭐ G-F3：自动压缩完成后 phase 复位为 idle', () => {
    handleSessionCompactingEvent({ sessionKey: KEY, tokensBefore: 114_434 });
    expect(selectCompactPhase(store.getState(), KEY)).toBe('compacting');
    handleSessionCompactedEvent({
      sessionKey: KEY,
      tokensBefore: 114_434,
      tokensAfter: 22_598,
      manual: false,
    });
    expect(
      selectCompactPhase(store.getState(), KEY),
      '自动压缩后 phase 必须复位 ⇒ 否则「正在压缩…」会一直挂着',
    ).toBe('idle');
  });

  test('⭐ G-F4：形状不对的事件 ⇒ 静默忽略，不污染状态', () => {
    expect(handleSessionCompactingEvent({ tokensBefore: 1 })).toBe(false);
    expect(handleSessionCompactingEvent(null)).toBe(false);
    expect(handleSessionCompactedEvent({ tokensBefore: 1, tokensAfter: 2 })).toBe(false);
  });
});
