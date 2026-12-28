/**
 * ceoChat.rename.test.ts — v1.0.33 / fix-36 守卫
 *
 * 守的是「用户手动重命名」在 **Redux 状态**这一层的两件事：
 *   G1 `renameSession` 之后，`customTitle` 必须被写上
 *      （展示名链路只认 `customTitle` ⇒ 不写 ⇒ 用户改的名字被盖掉
 *        ⇒ 「重命名按钮点了没反应」）。
 *   G2 空标题**不**改名（沿用既有语义：空串 ⇒ 保留旧标题）。
 *   G3 `updatedAt` 仍然会更新（改名后会话浮到列表顶部）。
 */
import { describe, expect, it, vi } from 'vitest';

import ceoChatReducer, {
  createSession,
  renameSession,
  type CeoChatState,
} from '../ceoChat.slice';

function emptyState(): CeoChatState {
  return {
    sessions: [],
    activeSessionId: null,
    messages: [],
    meta: undefined,
    pinnedIds: [],
  } as unknown as CeoChatState;
}

describe('ceoChat slice — renameSession（v1.0.33 / fix-36）', () => {
  it('G1 ⭐ 重命名会同时写 `title` 与 `customTitle`', () => {
    let state = ceoChatReducer(emptyState(), createSession({ id: 'ceo-1' }));
    state = ceoChatReducer(
      state,
      renameSession({ id: 'ceo-1', title: '  发布会预演  ' }),
    );
    const s = state.sessions.find((x) => x.id === 'ceo-1')!;
    expect(s.title).toBe('发布会预演');
    expect(s.customTitle).toBe('发布会预演');
  });

  it('G2 空标题不改名（保留旧标题）', () => {
    // ⭐ 用假时钟（同 G3 的写法）：`renameSession` 会**无条件**刷新
    //   `updatedAt`（`ceoChat.slice.ts:888`），而真实时钟是**毫秒**精度
    //   ⇒ 两次 dispatch 跨过一个毫秒时 `updatedAt` 就会变
    //   ⇒ 断言它「不变」等于**测运气**（全量跑时机器忙 ⇒ 偶发失败）。
    //
    // ⚠️ 本用例的意图是「**标题**不被改」，`updatedAt` 与之无关 ⇒ 不断言它。
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-28T00:00:00.000Z'));
      let state = ceoChatReducer(emptyState(), createSession({ id: 'ceo-1' }));
      state = ceoChatReducer(state, renameSession({ id: 'ceo-1', title: '原名' }));
      vi.setSystemTime(new Date('2026-10-28T00:05:00.000Z'));
      state = ceoChatReducer(state, renameSession({ id: 'ceo-1', title: '   ' }));
      const s = state.sessions.find((x) => x.id === 'ceo-1')!;
      expect(s.title).toBe('原名');
      expect(s.customTitle).toBe('原名');
    } finally {
      vi.useRealTimers();
    }
  });

  it('G3 改名会更新 `updatedAt`（会话浮到列表顶部）', () => {
    // ⭐ 用假时钟：真实时钟是**毫秒**精度，连续两次 dispatch 常常落在
    //   同一个毫秒里 ⇒ 直接比字符串会偶发失败（测的是运气，不是行为）。
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-28T00:00:00.000Z'));
      let state = ceoChatReducer(emptyState(), createSession({ id: 'ceo-1' }));
      const before = state.sessions.find((x) => x.id === 'ceo-1')!.updatedAt;
      vi.setSystemTime(new Date('2026-10-28T00:05:00.000Z'));
      state = ceoChatReducer(state, renameSession({ id: 'ceo-1', title: '新名' }));
      const after = state.sessions.find((x) => x.id === 'ceo-1')!.updatedAt;
      expect(after).not.toBe(before);
      expect(after).toBe('2026-10-28T00:05:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('G4 建会话时播种的占位标题**不是**用户起的名（customTitle 留空）', () => {
    const state = ceoChatReducer(emptyState(), createSession({ id: 'ceo-1' }));
    const s = state.sessions.find((x) => x.id === 'ceo-1')!;
    expect(s.title).toMatch(/^新会话 /);
    expect(s.customTitle ?? null).toBeNull();
  });
});
