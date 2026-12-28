/**
 * services/chat/__tests__/ceoSessionId.test.ts — v1.0.37
 *
 * 锁住「CEO 回合会话 id」的唯一解析口径（见 `../ceoSessionId.ts`）。
 *
 * 背景（真机缺陷）：v1.0.30 把 CEO 存储改成 per-session 之后，
 * **语音入口**（`useStageVoiceChat` ×3 + `App.tsx` 的 `overlay:voice-to-ceo`）
 * 构造的 `HandlerContext` 里没有 `sessionId` ⇒ `createCeoSessionViaAgentServer`
 * 收到空串并硬抛
 * `[createCeoSessionViaAgentServer] sessionId is required (v1.0.30+ per-session CEO storage)`。
 *
 * 这里断言三件事：
 *   1. 显式给的 id 永远优先（后台唤醒要发往「发起派工的那个会话」）；
 *   2. 没给（空串 / 纯空白 / undefined）时回落到**当前激活会话**
 *      —— 语音/浮层的消息本来也写在这个会话里，口径一致；
 *   3. 一个会话都没有时**自愈创建**（复用既有 `createSession` action），
 *      而不是让空串流到 per-session 存储去写 `sessions/ceo/.jsonl`。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  resolveCeoSessionId,
  type CeoSessionIdPort,
} from '../ceoSessionId';
import { store } from '../../../store';
import { createSession, deleteSession } from '../../../store/slices/ceoChat.slice';

/** 记录 port 被怎么用过 —— 用来证明「显式 id 时不碰 store」。 */
function makePort(active: string | null, created: string | null) {
  const calls = { getActive: 0, create: 0 };
  const port: CeoSessionIdPort = {
    getActiveSessionId: () => {
      calls.getActive += 1;
      return active;
    },
    createSession: () => {
      calls.create += 1;
      return created;
    },
  };
  return { port, calls };
}

describe('resolveCeoSessionId — CEO 会话 id 的唯一解析口径', () => {
  it('显式 id 优先，且完全不碰 store', () => {
    const { port, calls } = makePort('active-1', 'created-1');

    expect(resolveCeoSessionId('wake-target-9', port)).toBe('wake-target-9');
    expect(calls.getActive).toBe(0);
    expect(calls.create).toBe(0);
  });

  it('空串 / 纯空白 / undefined 都视为「没给」⇒ 回落到当前激活会话', () => {
    const { port, calls } = makePort('active-1', 'created-1');

    expect(resolveCeoSessionId('', port)).toBe('active-1');
    expect(resolveCeoSessionId('   ', port)).toBe('active-1');
    expect(resolveCeoSessionId(undefined, port)).toBe('active-1');
    expect(resolveCeoSessionId(null, port)).toBe('active-1');
    expect(calls.create).toBe(0);
  });

  it('store 里一个会话都没有 ⇒ 自愈创建一个（不返回空串）', () => {
    const { port, calls } = makePort(null, 'created-1');

    expect(resolveCeoSessionId(undefined, port)).toBe('created-1');
    expect(calls.create).toBe(1);
  });

  it('自愈也拿到空 ⇒ 明确报错（宁可炸在源头，也不要拿空串去写 .jsonl）', () => {
    const { port } = makePort(null, null);

    expect(() => resolveCeoSessionId('', port)).toThrow(/无法确定 CEO 会话 id/);
  });

  describe('默认端口 = ceoChat slice（真 store 接线）', () => {
    beforeEach(() => {
      // 每个用例先确保有一个激活会话（store 是单例，用例之间会互相影响）
      store.dispatch(createSession(undefined));
    });

    it('没给 id ⇒ 用当前激活会话，且它非空', () => {
      const active = store.getState().ceoChat.activeSessionId as string | null;
      expect(active).toBeTruthy();

      const resolved = resolveCeoSessionId(undefined);

      expect(resolved).toBe(active);
      expect(store.getState().ceoChat.activeSessionId).toBe(active);
    });

    it('会话被删光（activeSessionId 为 null）⇒ 自愈新建并成为激活会话', () => {
      // 删到没有会话为止
      for (let guard = 0; guard < 20; guard += 1) {
        const id = store.getState().ceoChat.activeSessionId as string | null;
        if (!id) break;
        store.dispatch(deleteSession(id));
      }
      expect(store.getState().ceoChat.activeSessionId).toBeNull();

      const resolved = resolveCeoSessionId(undefined);

      expect(resolved).toBeTruthy();
      expect(store.getState().ceoChat.activeSessionId).toBe(resolved);
      expect(
        (store.getState().ceoChat.sessions as { id: string }[]).some((s) => s.id === resolved),
      ).toBe(true);
    });
  });
});
