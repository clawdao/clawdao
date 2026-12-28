/**
 * ceoChat.sessionArchive.test.ts — 批注（2026-12-13 五次）守卫
 *
 * ── 背景 ────────────────────────────────────────────────────────────────
 * 用户在老板页点「应用」下拉里的「归档任务」，屏幕上**没有任何变化**
 * （根因：那个动作归档的是整个 `project`，而老板页的应用分组是按 CEO 会话的
 * 绑定推导的 ⇒ `projectByPath` 不看 `status`，分组照旧）。
 *
 * ⇒ 归档的正确粒度是**会话**，「归档任务」改名「归档会话」并挪进会话 ⋯ 菜单。
 * 本文件守的是它落地的那一层：
 *
 *   G1 `archiveCeoSession` 把 id 记进 `archivedIds`，**幂等**（重复点不重复记）。
 *   G2 `restoreCeoSession` 把 id 摘掉（幂等）。
 *   G3 `deleteSession` 顺手剪掉悬空归档 id（与 pinnedIds 同一套收口，
 *      否则磁盘/列表永远带一条指向不存在会话的标记）。
 *   G4 持久层：`persistCeoArchivedIds` 写 `ARCHIVED_PERSIST_KEY`，
 *      初始 state 从它读回 ⇒ 重启后归档态仍在（会话本体是磁盘真值，
 *      只有这个偏好走 localStorage）。
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';

import ceoChatReducer, {
  archiveCeoSession,
  restoreCeoSession,
  deleteSession,
  persistCeoArchivedIds,
  ARCHIVED_PERSIST_KEY,
  type CeoChatState,
} from '../ceoChat.slice';

function baseState(): CeoChatState {
  return {
    sessions: [
      {
        id: 'ceo-a',
        title: 'A',
        createdAt: '2026-12-13T00:00:00.000Z',
        updatedAt: '2026-12-13T00:00:00.000Z',
        messages: [],
      },
    ],
    activeSessionId: 'ceo-a',
    messages: [],
    pinnedIds: [],
    archivedIds: [],
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe('CEO 会话归档（批注 2026-12-13 五次）', () => {
  it('G1 归档：id 进 archivedIds，重复归档幂等', () => {
    const once = ceoChatReducer(baseState(), archiveCeoSession('ceo-a'));
    expect(once.archivedIds).toEqual(['ceo-a']);

    const twice = ceoChatReducer(once, archiveCeoSession('ceo-a'));
    expect(twice.archivedIds?.filter((id) => id === 'ceo-a')).toHaveLength(1);
  });

  it('G1b 归档不碰 pinnedIds（恢复后还能回到置顶区）', () => {
    const pinned = { ...baseState(), pinnedIds: ['ceo-a'] };
    const next = ceoChatReducer(pinned, archiveCeoSession('ceo-a'));
    expect(next.pinnedIds).toEqual(['ceo-a']);
    expect(next.archivedIds).toEqual(['ceo-a']);
  });

  it('G2 恢复：id 从 archivedIds 摘掉，重复恢复幂等', () => {
    const archived = ceoChatReducer(baseState(), archiveCeoSession('ceo-a'));
    const restored = ceoChatReducer(archived, restoreCeoSession('ceo-a'));
    expect(restored.archivedIds).toEqual([]);
    expect(ceoChatReducer(restored, restoreCeoSession('ceo-a')).archivedIds).toEqual([]);
  });

  it('G3 删除会话顺带剪掉悬空归档 id（不留悬空标记）', () => {
    const archived = ceoChatReducer(baseState(), archiveCeoSession('ceo-a'));
    const deleted = ceoChatReducer(archived, deleteSession('ceo-a'));
    expect(deleted.sessions).toHaveLength(0);
    expect(deleted.archivedIds).toEqual([]);
  });

  it('G4 持久化：写进 ARCHIVED_PERSIST_KEY，并作为初始 state 读回（重启后仍在）', async () => {
    persistCeoArchivedIds(['ceo-a']);
    expect(JSON.parse(localStorage.getItem(ARCHIVED_PERSIST_KEY) ?? 'null')).toEqual(['ceo-a']);

    // `initialState` 是**模块加载时**算的（`buildInitialState()`）⇒ 要验证
    // 「重启后读回」必须换一份模块实例，不能复用本文件顶部那个。
    vi.resetModules();
    const fresh = await import('../ceoChat.slice');
    const state = fresh.default(undefined, { type: '@@INIT' });
    expect(state.archivedIds).toEqual(['ceo-a']);
  });
});
