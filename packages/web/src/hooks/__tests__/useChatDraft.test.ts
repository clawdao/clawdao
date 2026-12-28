// @vitest-environment jsdom
/**
 * useChatDraft.test.ts — v1.0.27-pi UX follow-up
 *
 * Tests for the chat-input draft persistence hook. The user's ask
 * was: keep the half-typed prompt across page navigations and
 * app reloads. The contract:
 *
 *   1. First mount of a session reads the persisted value (if any).
 *   2. Each `setDraft` call writes synchronously to localStorage.
 *   3. Switching sessions (`sessionId` change) swaps the in-memory
 *      AND on-disk draft to the new session's value.
 *   4. `clearDraft` empties both React state and localStorage.
 *   5. Empty value is stored as a removed key (no quota burn).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useChatDraft,
  appendChatDraft,
  writeSkillHandoff,
  consumeSkillHandoff,
} from '../useChatDraft';

beforeEach(() => {
  // Wipe any persisted drafts left over from prior tests so each
  // case starts from a clean localStorage. The hook keys under
  // `clawdao:ceo-chat:draft:v1:*` so we just clear those.
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k && k.startsWith('clawdao:ceo-chat:draft:v1:')) {
      localStorage.removeItem(k);
    }
  }
});

describe('useChatDraft — v1.0.27-pi UX follow-up', () => {
  it('starts with an empty string when no draft is persisted', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    expect(result.current.draft).toBe('');
  });

  it('persists `setDraft` to localStorage under the per-session key', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    act(() => result.current.setDraft('hello world'));
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBe('hello world');
  });

  it('reads the persisted value on a fresh mount', () => {
    // Seed localStorage as if a previous session left a draft.
    localStorage.setItem('clawdao:ceo-chat:draft:v1:session-A', 'saved from before');
    const { result } = renderHook(() => useChatDraft('session-A'));
    expect(result.current.draft).toBe('saved from before');
  });

  it('isolates drafts between sessions', () => {
    const a = renderHook(() => useChatDraft('session-A'));
    const b = renderHook(() => useChatDraft('session-B'));
    act(() => a.result.current.setDraft('for A'));
    act(() => b.result.current.setDraft('for B'));
    expect(a.result.current.draft).toBe('for A');
    expect(b.result.current.draft).toBe('for B');
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBe('for A');
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-B')).toBe('for B');
  });

  it('swaps drafts when the active session changes', () => {
    localStorage.setItem('clawdao:ceo-chat:draft:v1:session-A', 'A content');
    localStorage.setItem('clawdao:ceo-chat:draft:v1:session-B', 'B content');
    const { result, rerender } = renderHook(({ sid }) => useChatDraft(sid), {
      initialProps: { sid: 'session-A' as string | null },
    });
    expect(result.current.draft).toBe('A content');
    rerender({ sid: 'session-B' });
    expect(result.current.draft).toBe('B content');
    rerender({ sid: 'session-A' });
    expect(result.current.draft).toBe('A content');
  });

  it('clearDraft empties both React state and localStorage', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    act(() => result.current.setDraft('will be cleared'));
    expect(result.current.draft).toBe('will be cleared');
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBe('will be cleared');
    act(() => result.current.clearDraft());
    expect(result.current.draft).toBe('');
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBeNull();
  });

  it('setDraft with empty string removes the key (no empty-string storage)', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    act(() => result.current.setDraft('something'));
    act(() => result.current.setDraft(''));
    // The key is removed (not stored as an empty string), so quota
    // doesn't burn across hundreds of cleared sessions.
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBeNull();
  });

  it('falls back gracefully when localStorage is unavailable (private mode)', () => {
    // Simulate a browser that throws on localStorage access (e.g.
    // Safari private mode quota error). The hook should not throw.
    const original = window.localStorage;
    const stub = {
      getItem: () => {
        throw new Error('quota exceeded');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
      removeItem: () => {
        throw new Error('quota exceeded');
      },
    } as unknown as Storage;
    Object.defineProperty(window, 'localStorage', { value: stub, configurable: true });
    try {
      const { result } = renderHook(() => useChatDraft('session-A'));
      // The hook should still expose a working (in-memory) draft
      // even when storage throws.
      act(() => result.current.setDraft('in-memory only'));
      expect(result.current.draft).toBe('in-memory only');
      act(() => result.current.clearDraft());
      expect(result.current.draft).toBe('');
    } finally {
      Object.defineProperty(window, 'localStorage', {
        value: original,
        configurable: true,
      });
    }
  });

  // v1.0.29-pi regression — user reported (2026-09-01):
  //   "这里输入的内容，跳转到其他页面，应该保留着。"
  // The original c1cd5181 fix wired useChatDraft into
  // stage/components/ceo-chat.tsx but missed
  // components/SessionPanel/index.tsx — the main chat surface still
  // used bare `useState('')`, so navigating to another tab unmounted
  // the input and dropped the half-typed prompt.
  //
  // This regression test pins the contract that the hook itself is
  // safe to use across the mount → unmount → remount cycle (i.e.
  // the SessionPanel pattern: user types → tab-switch unmounts the
  // panel → tab-switch back remounts it). It does NOT mount the
  // real SessionPanel (which is 3500+ lines and pulls in a dozen
  // store slices); instead it uses the hook in isolation to prove
  // the storage round-trip is what survives the lifecycle gap.
  it('survives unmount + remount of the same sessionId (SessionPanel regression)', () => {
    // 1) First mount — type something. This is what the user does
    //    before navigating away.
    const first = renderHook(() => useChatDraft('session-A'));
    act(() => first.result.current.setDraft('user typed this, then switched tabs'));
    expect(first.result.current.draft).toBe('user typed this, then switched tabs');
    first.unmount();

    // 2) Second mount (page navigation back) — the in-memory state
    //    is gone because the panel unmounted, but the localStorage
    //    copy must still be there.
    expect(
      localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A'),
    ).toBe('user typed this, then switched tabs');

    // 3) Re-mount the hook with the same sessionId — the draft
    //    must come back, exactly as the user left it.
    const second = renderHook(() => useChatDraft('session-A'));
    expect(second.result.current.draft).toBe('user typed this, then switched tabs');

    // 4) Send → clear. The post-send `setDraft('')` call removes
    //    the key so a future re-mount doesn't re-populate stale
    //    content. (SessionPanel already calls setMessageInput('')
    //    on successful send; the hook treats empty as explicit clear.)
    act(() => second.result.current.setDraft(''));
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBeNull();
    second.unmount();
  });

  // v1.0.29-pi follow-up — `setDraft` now accepts a functional
  // updater so callers can append/transform without closing over
  // a stale `draft` value. The STT auto-append effect in
  // SessionPanel / ceo-chat relies on this contract: when the
  // recognizer streams a new transcript chunk in, the effect
  // fires, the append runs against the LATEST in-memory value,
  // and the localStorage write happens for the merged string.
  // Without the functional form, two rapid transcripts would
  // race and the second would clobber the first.
  it('accepts a functional updater that appends to the latest value', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    act(() => result.current.setDraft('first chunk'));
    act(() => result.current.setDraft((prev) => prev + ' second chunk'));
    expect(result.current.draft).toBe('first chunk second chunk');
    expect(
      localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A'),
    ).toBe('first chunk second chunk');
  });

  it('functional updater sees the most recent value across multiple rapid fires', () => {
    // Simulate the STT effect's race condition: two appends land
    // in the same React commit window. The functional form inside
    // setDraftState gives each updater the freshly-committed
    // value, so the chunks concatenate instead of clobbering.
    const { result } = renderHook(() => useChatDraft('session-A'));
    act(() => {
      result.current.setDraft('A');
      result.current.setDraft((prev) => prev + 'B');
      result.current.setDraft((prev) => prev + 'C');
    });
    expect(result.current.draft).toBe('ABC');
  });
});

// ⭐ v1.0.37 / plan 152 —— `appendChatDraft`：语音结果写进输入框的通道。
//
// 用户 2026-11-26 报：「语音一停止就自动提交发送」⇒ 发送权必须回到用户手里
// ⇒ 语音识别结束后把文字放进输入框（草稿），由用户自己点发送。
describe('appendChatDraft — 语音结果进输入框（plan 152）', () => {
  beforeEach(() => {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('clawdao:ceo-chat:draft:v1:')) {
        localStorage.removeItem(k);
      }
    }
  });

  it('D1 ⭐ 空草稿 ⇒ 追加后就是那一段文字', () => {
    expect(appendChatDraft('session-A', '今天天气不错')).toBe(true);
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBe('今天天气不错');
  });

  it('D2 ⭐ 已有草稿 ⇒ **追加**而不是覆盖（用户手敲的内容不能丢）', () => {
    appendChatDraft('session-A', '用户手敲的');
    appendChatDraft('session-A', '语音说的');
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBe(
      '用户手敲的\n语音说的',
    );
  });

  it('D3 ⭐ 同窗口即时生效：读方（useChatDraft）**立刻**看到新值', () => {
    const { result } = renderHook(() => useChatDraft('session-A'));
    expect(result.current.draft).toBe('');
    // ⚠️ 浏览器的 `storage` 事件只在**别的标签页**触发 ⇒ 同窗口必须自己通知。
    act(() => {
      appendChatDraft('session-A', '语音说的');
    });
    expect(result.current.draft).toBe('语音说的');
  });

  it('D4 ⭐ 不串会话：别的会话的草稿不受影响', () => {
    const a = renderHook(() => useChatDraft('session-A'));
    const b = renderHook(() => useChatDraft('session-B'));
    act(() => {
      appendChatDraft('session-A', '给 A');
    });
    expect(a.result.current.draft).toBe('给 A');
    expect(b.result.current.draft).toBe('');
  });

  it('D5 ⭐ 空白文本不写盘（返回 false，调用方可自行兜底）', () => {
    expect(appendChatDraft('session-A', '   ')).toBe(false);
    expect(localStorage.getItem('clawdao:ceo-chat:draft:v1:session-A')).toBeNull();
  });
});

describe('D6 — 技能交接（2026-11-29：让AI创建自动选中 skill）', () => {
  it('⭐ 写入后消费一次即清空，不残留导致下次误选', () => {
    expect(writeSkillHandoff(['skill-creator'])).toBe(true);
    expect(consumeSkillHandoff()).toEqual(['skill-creator']);
    expect(consumeSkillHandoff()).toEqual([]);
  });

  it('⭐ 只保留字符串 id，脏数据不进「能力」选择器', () => {
    expect(writeSkillHandoff(['employee-creator', 42 as unknown as string])).toBe(true);
    expect(consumeSkillHandoff()).toEqual(['employee-creator']);
  });
});
