/**
 * `store/sessionListMerge.test.ts` —— 会话列表**合并语义**的单元守卫。
 *
 * ── 真机背景（2026-12-11 21:13）──────────────────────────────────────────────
 *   CEO 派了 3 单 ⇒ 磁盘上有 3 个任务会话文件、`GET /api/sessions` 也返回它们，
 *   但员工页左栏**一条都没有**（webview 的 localStorage 里连痕迹都没有）。
 *
 *   病根之一：列表的 reducer 是**整体替换**（`state.sessions = action.payload`）
 *   ⇒ ① 前端自建、还没落盘的会话会被冲掉；② 后端列表里没有的本地会话直接消失。
 *
 *   本文件钉住合并的三条判据：
 *     ① key 逐字相同 ⇒ 同一会话；
 *     ② 「去掉 `clawdao:` 前缀」后相同 ⇒ 同一会话（形态归一，**不许出两条**）；
 *     ③ 只增不删 + 正文不倒退。
 *
 * @module store/sessionListMerge.test
 */

import { describe, it, expect } from 'vitest';
import { mergeSessionList, matchLocalSession, localIdOfKey } from './sessionListMerge';
import type { Session } from './sessionSlice';

function makeSession(partial: Partial<Session> & { id: string }): Session {
  return {
    title: partial.id,
    agentIds: [],
    messages: [],
    characterId: null,
    avatarType: null,
    avatarModelUrl: null,
    projectId: null,
    createdAt: '2026-12-11T13:00:00.000Z',
    updatedAt: '2026-12-11T13:00:00.000Z',
    ...partial,
  } as Session;
}

describe('localIdOfKey —— 形态归一', () => {
  it('去掉 `clawdao:` 前缀', () => {
    expect(localIdOfKey('clawdao:abc')).toBe('abc');
    expect(localIdOfKey('clawdao:employee:emp-1:sid')).toBe('employee:emp-1:sid');
  });

  it('裸 id 原样返回', () => {
    expect(localIdOfKey('abc')).toBe('abc');
  });
});

describe('mergeSessionList —— 合并语义', () => {
  it('⭐ 后端返回的任务会话 ⇒ 合进列表（员工页可见的前提）', () => {
    const backend = makeSession({
      id: 'clawdao:employee:emp-codey:aa3f',
      projectId: 'proj-clawdao',
      messageCount: 0,
    });

    const merged = mergeSessionList([], [backend]);

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('clawdao:employee:emp-codey:aa3f');
    expect(merged[0].projectId).toBe('proj-clawdao');
  });

  it('⭐⭐ 只增不删：后端没提到的本地会话必须保留', () => {
    // 前端自建、还没落盘的会话（后端列表里没有）。
    const local = makeSession({ id: 'local-uuid-1', title: '我刚建的会话' });

    const merged = mergeSessionList([local], [makeSession({ id: 'clawdao:other' })]);

    expect(merged.map((s) => s.id).sort()).toEqual(['clawdao:other', 'local-uuid-1']);
  });

  it('⭐⭐ 后端返回空数组 ⇒ 列表**原封不动**（sidecar 不可达不等于「磁盘上没有」）', () => {
    const local = [makeSession({ id: 'a' }), makeSession({ id: 'b' })];

    const merged = mergeSessionList(local, []);

    expect(merged.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('⭐ 形态归一：前端裸 uuid ↔ 后端 `clawdao:<uuid>` 是**同一条**（不许出两条）', () => {
    const local = makeSession({ id: 'uuid-1', title: '本地标题' });
    const backend = makeSession({ id: 'clawdao:uuid-1', title: '后端标题' });

    const merged = mergeSessionList([local], [backend]);

    expect(merged).toHaveLength(1);
    // 本地 id 保持不变（前端真正在用的 key）
    expect(merged[0].id).toBe('uuid-1');
  });

  it('⭐ 正文不倒退：本地正文更长 ⇒ 保留本地那份（后端列表期恒空）', () => {
    const local = makeSession({
      id: 'uuid-1',
      messages: [
        { id: 'm1', role: 'user', content: '在吗', timestamp: '2026-12-11T13:00:00.000Z' },
      ] as Session['messages'],
    });
    const backend = makeSession({ id: 'clawdao:uuid-1', messages: [] });

    const merged = mergeSessionList([local], [backend]);

    expect(merged[0].messages).toHaveLength(1);
    expect(merged[0].messages[0].content).toBe('在吗');
  });

  it('⭐ 后端正文更长时取后端那份', () => {
    const local = makeSession({ id: 'uuid-1', messages: [] });
    const backend = makeSession({
      id: 'clawdao:uuid-1',
      messages: [
        { id: 'm1', role: 'user', content: '你好', timestamp: '2026-12-11T13:00:00.000Z' },
      ] as Session['messages'],
    });

    const merged = mergeSessionList([local], [backend]);

    expect(merged[0].messages).toHaveLength(1);
  });

  it('⭐⭐ 合并后同一会话**不会重复**（key 逐字相同）', () => {
    const local = makeSession({ id: 'clawdao:employee:emp-1:sid' });
    const backend = makeSession({ id: 'clawdao:employee:emp-1:sid' });

    const merged = mergeSessionList([local], [backend]);

    expect(merged).toHaveLength(1);
  });
});

describe('matchLocalSession —— 匹配判据', () => {
  it('key 逐字相同', () => {
    const local = [makeSession({ id: 'x' })];
    expect(matchLocalSession(makeSession({ id: 'x' }), local)?.id).toBe('x');
  });

  it('形态归一（去掉 clawdao: 前缀）', () => {
    const local = [makeSession({ id: 'uuid-1' })];
    expect(matchLocalSession(makeSession({ id: 'clawdao:uuid-1' }), local)?.id).toBe('uuid-1');
  });

  it('匹配不上 ⇒ undefined', () => {
    const local = [makeSession({ id: 'uuid-1' })];
    expect(matchLocalSession(makeSession({ id: 'clawdao:employee:e:s' }), local)).toBeUndefined();
  });
});
