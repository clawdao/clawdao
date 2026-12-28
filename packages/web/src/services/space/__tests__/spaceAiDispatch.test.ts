/**
 * ⭐ v1.0.38（真机 2026-12-08）—— 整理入口**必须真的跳到「员工」Tab**。
 *
 * ## 真机现场
 *
 * 点「AI 整理」→ 任务说明写进了整理员会话的输入框，但**界面还停在「空间」页**
 * ⇒ 用户以为「点了没反应」，得自己手动去点左边的「员工」才看到提示词。
 *
 * ## 判据要点
 *
 * - `openTidySession` 必须三件事一起做：`ensureSessionLoaded` + `setActiveSession`
 *   + **切视图**（发窗口事件；`activeView` 是 App 壳层的本地 state，只有
 *   `app/windowNavigation.ts` 能改）；
 * - 视图事件名只有一份真值（`NAVIGATE_TO_SESSIONS_EVENT`），注册方从发方 import。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockStoreDispatch = vi.fn();
vi.mock('../../../store', () => ({
  store: { dispatch: (...args: unknown[]) => mockStoreDispatch(...args) },
}));
vi.mock('../../../store/sessionSlice', () => ({
  ensureSessionLoaded: (payload: unknown) => ({ type: 'session/ensureSessionLoaded', payload }),
  setActiveSession: (sessionKey: string) => ({ type: 'session/setActiveSession', payload: sessionKey }),
}));
vi.mock('../../tauri', () => ({ invoke: vi.fn(async () => ({})) }));

import {
  NAVIGATE_TO_SESSIONS_EVENT,
  openTidySession,
  requestNavigateToSessions,
} from '../spaceAiDispatch';

beforeEach(() => {
  mockStoreDispatch.mockClear();
});

describe('⭐ 整理入口跳转（真机 2026-12-08）', () => {
  it('requestNavigateToSessions 派发的是唯一真值事件名', () => {
    const seen: string[] = [];
    const listener = (e: Event) => seen.push(e.type);
    window.addEventListener(NAVIGATE_TO_SESSIONS_EVENT, listener);
    try {
      requestNavigateToSessions();
    } finally {
      window.removeEventListener(NAVIGATE_TO_SESSIONS_EVENT, listener);
    }
    expect(seen).toEqual([NAVIGATE_TO_SESSIONS_EVENT]);
    expect(NAVIGATE_TO_SESSIONS_EVENT).toBe('clawdao-navigate-sessions');
  });

  it('⭐⭐ openTidySession = 灌会话 + 切激活 + **切到「员工」Tab**', async () => {
    const seen: string[] = [];
    const listener = (e: Event) => seen.push(e.type);
    window.addEventListener(NAVIGATE_TO_SESSIONS_EVENT, listener);
    try {
      await openTidySession('clawdao:employee:t-1');
    } finally {
      window.removeEventListener(NAVIGATE_TO_SESSIONS_EVENT, listener);
    }

    expect(mockStoreDispatch.mock.calls.map((c) => c[0])).toEqual([
      {
        type: 'session/ensureSessionLoaded',
        payload: { sessionKey: 'clawdao:employee:t-1', projectId: null, projectPath: null },
      },
      { type: 'session/setActiveSession', payload: 'clawdao:employee:t-1' },
    ]);
    // ⭐ 少了这一步就是真机那个「点了没反应」
    expect(seen).toEqual([NAVIGATE_TO_SESSIONS_EVENT]);
  });
});
