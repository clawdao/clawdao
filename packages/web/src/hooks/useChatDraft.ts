/**
 * hooks/useChatDraft.ts — v1.0.27-pi UX follow-up
 *
 * Tiny localStorage-backed "draft" hook so the chat input keeps its
 * content across page navigations and app reloads. The user's
 * 2026-08-24 ask:
 *
 *   "在会话输入框输入的内容，默认保存起来，即便跳转到其他页面，
 *    回来后还能继续输入"
 *
 * — i.e. typing a long prompt, hopping to the Settings tab to copy
 * an API key, then jumping back to the chat should NOT lose the
 * half-typed prompt. The previous behaviour dropped it on unmount.
 *
 * Design constraints:
 *   - SSR-safe: localStorage is only touched inside `useEffect` so
 *     server-side rendering (rare for this app, but possible for the
 *     docs site) doesn't blow up.
 *   - Per-session isolation: the key includes the session id so two
 *     different chat sessions don't share drafts. New sessions with
 *     no draft get an empty string.
 *   - The hook returns a `[value, setValue]` pair that mirrors
 *     `useState`'s shape so the existing `setInput` / `value` props
 *     on `<ChatInput />` are drop-in. We just swap the source of
 *     truth from `useState` to this hook.
 *   - Explicit clear: callers should call `clearDraft()` after a
 *     successful send (the existing `handleSend` already calls
 *     `setInput('')` — we add `clearDraft()` next to it so the
 *     localStorage copy is wiped too). Without the explicit clear,
 *     a re-mount after send would re-populate the input from
 *     stale localStorage.
 *   - Storage key versioning: prefixed with `clawdao:ceo-chat:draft:v1:`
 *     so a future schema change (e.g. multiple drafts per session)
 *     can ship as `v2:` without colliding with the old single-string
 *     format.
 *
 * ⭐ v1.0.39 / plan 182 —— 本文件是「输入框草稿」命名空间的**唯一真源**
 * （`CHAT_DRAFT_NAMESPACE`）：附件暂存（`useAttachmentDraft.ts`）也用这个根，
 * 两边共用一个命名空间 ⇒ 不会各写各的前缀。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * ⭐ `clawdao:ceo-chat:` 命名空间根 —— **全仓只在本文件拼**
 * （plan 070 命名空间守卫：单一真源）。
 * 文字草稿（这里）与附件暂存（`useAttachmentDraft.ts`）共用这一个根
 * ⇒ 改命名空间时只改这一处。
 */
export const CHAT_DRAFT_NAMESPACE = 'clawdao:ceo-chat:';

const STORAGE_PREFIX = `${CHAT_DRAFT_NAMESPACE}draft:v1:`;

function keyFor(sessionId: string | null | undefined): string {
  return `${STORAGE_PREFIX}${sessionId ?? '__default__'}`;
}

function readFromStorage(sessionId: string | null | undefined): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(keyFor(sessionId)) ?? '';
  } catch {
    // localStorage can throw in private-browsing / quota-exceeded
    // cases. We swallow — the worst case is the user loses the
    // draft on refresh, but the in-memory state still works.
    return '';
  }
}

function writeToStorage(sessionId: string | null | undefined, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === '') {
      // v1.0.27-pi UX follow-up — drop the key entirely on
      // empty value so the localStorage namespace stays
      // clean (don't accumulate empty-string entries per
      // session). Quota-bounded apps care about this.
      window.localStorage.removeItem(keyFor(sessionId));
    } else {
      window.localStorage.setItem(keyFor(sessionId), value);
    }
  } catch {
    // Same swallow — see readFromStorage.
  }
}

export interface UseChatDraftResult {
  /** Current draft value. Use as the controlled value of the input. */
  draft: string;
  /**
   * Update the draft. Persists to localStorage on every change.
   *
   * Accepts either a plain string (replace) or a functional
   * updater `(prev) => next` (append / transform). The functional
   * form is the safe choice for callers that don't want to close
   * over a stale `draft` value — see SessionPanel / ceo-chat's
   * STT auto-append effect, which fires repeatedly as the
   * recognizer streams chunks in.
   */
  setDraft: (value: string | ((prev: string) => string)) => void;
  /** Explicitly wipe the persisted draft (call after a successful send). */
  clearDraft: () => void;
}

/**
 * ⭐ v1.0.35 / plan 123 —— **交接稿**键（跨页把内容带进输入框）。
 *
 * ## 为什么草稿存储契约住在**这一个文件**里
 *
 * 老板页输入框的草稿有两个消费者：`ceo-chat.tsx`（老板页）与 `SessionPanel`
 * （员工会话）⇒ 键的**前缀与语义**必须只有一份实现，否则两份一漂就写不进去。
 * ⇒ plan 123 的「在老板页打开」也走这里（`features/feedback/openInBoss.ts` 只调用，
 *   **不自己拼键**）。
 *
 * ## 为什么交接稿要**独立**一个键
 *
 * 会话草稿键是**按会话 id** 分的（`clawdao:ceo-chat:draft:v1:<sessionId>`），
 * 而「发现」页这一刻**未必知道**老板页会用哪个会话 id（`activeSessionId`
 * 可能在老板页挂载后才从磁盘恢复）⇒ 直接写会话键会写到一个用不上的桶里。
 * ⇒ 改用**独立交接键**，由消费方（老板页）自己决定落到哪个会话。
 */
export const CEO_DRAFT_HANDOFF_KEY = `${STORAGE_PREFIX}handoff:v1`;

/**
 * ⭐ v1.0.37 / plan 152 —— **同窗口**的草稿变更通知表。
 *
 * ## 为什么不能只靠 `window.addEventListener('storage')`
 *
 * 浏览器**只在其它标签页**写入时才派发 `storage` 事件；**同一个窗口**里的写入
 * **不会**派发。而「语音识别结果写进 CEO 输入框」恰恰发生在**同一个窗口**
 * （Stage 的语音会话 ↔ Stage 右列的 CEO 对话面板）
 * ⇒ 必须由写方**主动**通知订阅方。
 *
 * ## 为什么放在这个文件
 *
 * 草稿的「键前缀 + 读写 + 通知」必须只有**一份**实现（coding-standards §10）——
 * 否则写方与读方各拼一次键，改前缀时必然漂。
 */
type DraftListener = (sessionId: string | null | undefined, value: string) => void;

const draftListeners = new Set<DraftListener>();

function notifyDraftListeners(sessionId: string | null | undefined, value: string): void {
  for (const listener of draftListeners) {
    try {
      listener(sessionId, value);
    } catch (e) {
      console.error('[useChatDraft] draft listener failed:', e);
    }
  }
}

/**
 * 把一段文本**追加**到指定会话的草稿（同窗口即时生效）。
 *
 * ⭐ v1.0.37 / plan 152 —— 用途：语音识别结束后把文字放进输入框，
 *   **由用户自己点发送**（用户 2026-11-26 报「语音一停止就自动提交发送」
 *   ⇒ 发送权必须回到用户手里）。
 *
 * @param sessionId 目标会话 id（与 `useChatDraft` 用的是同一个键）。
 * @param text 要追加的文本（首尾空白会被裁掉；空文本不写）。
 * @returns 是否写成功（隐私模式 / 配额满时为 false —— 调用方需自行兜底）。
 */
export function appendChatDraft(
  sessionId: string | null | undefined,
  text: string,
): boolean {
  const addition = (text ?? '').trim();
  if (!addition) return false;
  if (typeof window === 'undefined') return false;
  try {
    const key = keyFor(sessionId);
    const prev = (window.localStorage.getItem(key) ?? '').trimEnd();
    // ⭐ 用换行分隔：语音是一整段话，与用户手敲的内容应当**视觉可分**。
    const next = prev ? `${prev}\n${addition}` : addition;
    window.localStorage.setItem(key, next);
    notifyDraftListeners(sessionId, next);
    return true;
  } catch {
    // 同上：写盘失败不抛 —— 最坏情况是用户看不到草稿。
    return false;
  }
}

/**
 * 把一段文本**写进**指定会话的草稿（**替换**语义，同窗口即时生效）。
 *
 * ⭐ v1.0.38 —— 用途：整理面板把任务说明预填进整理员会话的输入框
 * （用户 2026-12-08：「跳转到会话窗口，允许用户修改提示词」）。
 * 与 `appendChatDraft` 的区别：**替换**而不是追加 —— 任务说明是整段，
 * 追加会把用户原有草稿顶在前面。
 *
 * ⚠️ 键的拼法仍然只在本文件（plan 070 命名空间守卫：单一真源）。
 *
 * @returns 是否写成功（隐私模式 / 配额满时为 false —— 调用方需自行兜底）。
 */
export function writeChatDraft(
  sessionId: string | null | undefined,
  text: string,
): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const key = keyFor(sessionId);
    const next = text ?? '';
    if (next === '') {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, next);
    }
    notifyDraftListeners(sessionId, next);
    return true;
  } catch {
    // 同上：写盘失败不抛 —— 最坏情况是用户看不到预填的说明。
    return false;
  }
}

/** 写入交接稿（**失败不抛** —— 返回 false 由调用方提示）。 */
export function writeChatDraftHandoff(text: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(CEO_DRAFT_HANDOFF_KEY, text);
    return true;
  } catch {
    // 隐私模式 / 配额满 ⇒ 最坏情况是用户手动复制，不该让整个交互炸掉
    return false;
  }
}

/** 消费交接稿（读出来**并删掉** ⇒ 不会重复灌进输入框）。 */
export function consumeChatDraftHandoff(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const text = window.localStorage.getItem(CEO_DRAFT_HANDOFF_KEY);
    if (!text) return null;
    window.localStorage.removeItem(CEO_DRAFT_HANDOFF_KEY);
    return text;
  } catch {
    return null;
  }
}

/**
 * ⭐ 2026-11-29 批注 —— **技能交接**稿（与文本交接稿配套）。
 *
 * ## 为什么单独一个键
 * 文本交接稿只搬正文；但「让AI创建技能 / 员工」点进来后，
 * 输入框下方的「能力」chips 还**没有选中**对应 skill（用户截图批注）
 * ⇒ AI 未必会调用 skill-creator / employee-creator。
 * 因此交接必须同时带「该选哪个技能」。
 *
 * ⚠️ 仍然只在本文件拼键（plan 070 命名空间守卫要求 `clawdao:ceo*` 单一真源），
 *    调用方（`openInBoss` / `aiCreateHandoff`）只 re-export / 调用，不自己拼。
 */
export const CEO_SKILL_HANDOFF_KEY = `${STORAGE_PREFIX}handoff-skills:v1`;

/** 写入要选中的 skill id 列表（空列表不写，返回 false）。 */
export function writeSkillHandoff(skillIds: readonly string[]): boolean {
  const ids = skillIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '');
  if (ids.length === 0 || typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(CEO_SKILL_HANDOFF_KEY, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}

/** 消费技能交接稿（读后即删；只保留字符串 id，脏数据不进选择器）。 */
export function consumeSkillHandoff(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CEO_SKILL_HANDOFF_KEY);
    if (!raw) return [];
    window.localStorage.removeItem(CEO_SKILL_HANDOFF_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.trim() !== '');
  } catch {
    return [];
  }
}

export function useChatDraft(sessionId: string | null | undefined): UseChatDraftResult {
  // v1.0.27-pi UX follow-up — initial state is read from
  // localStorage synchronously on first render. SSR-safety
  // is delegated to `readFromStorage` (which returns '' when
  // `window` is undefined), so this is safe in either
  // environment. We pass an initializer function so React's
  // `useState` doesn't call storage on every render — only on
  // mount.
  const [draft, setDraftState] = useState<string>(() => readFromStorage(sessionId));

  // v1.0.27-pi UX follow-up — when the active session changes
  // (e.g. user picks a different session in the sidebar), we
  // need to swap the draft to that session's persisted value.
  // The naive `useState(readFromStorage(sessionId))` only runs
  // on mount, so we re-read here. The `sessionId` dep means
  // the effect re-fires only when the session actually changes,
  // not on every keystroke.
  useEffect(() => {
    setDraftState(readFromStorage(sessionId));
  }, [sessionId]);

  // v1.0.27-pi UX follow-up — keep a ref to the latest
  // sessionId so `setDraft` always writes to the right key,
  // even if the caller captures a stale closure. This matters
  // for the `handleSend` path: the send handler is created
  // once per render and reads `input` from its closure; if the
  // user sends a message after switching sessions, the captured
  // `setInput` may still reference the previous session's
  // setter. The ref lets `setDraft` look up the *current*
  // session on every call.
  const sessionIdRef = useRef(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // ⭐ v1.0.37 / plan 152 —— 订阅**同窗口**的外部写入（如语音结果追加）。
  //   没有这一步，写方写进了 localStorage，读方却不知道 ⇒ 输入框不更新。
  useEffect(() => {
    const listener: DraftListener = (sid, value) => {
      const target = sid ?? '__default__';
      const current = sessionIdRef.current ?? '__default__';
      if (target !== current) return;
      setDraftState(value);
    };
    draftListeners.add(listener);
    return () => {
      draftListeners.delete(listener);
    };
  }, []);

  // v1.0.27-pi UX follow-up — single setState + write.
  // `setDraft` is wrapped in `useCallback` so the chat input's
  // memoised handlers don't see a fresh function on every render
  // (which would invalidate their `React.memo` equality).
  //
  // v1.0.29-pi follow-up — accept either a plain string OR a
  // functional updater `(prev) => next`. The functional form is
  // required by callers that don't want to close over a stale
  // `draft` value — most notably the STT auto-append path in
  // SessionPanel / ceo-chat, where multiple transcription chunks
  // can land in quick succession and each must be appended on top
  // of the LATEST input value (not the value at the time the
  // effect was scheduled). The `setDraftState` functional form
  // guarantees React gives us the freshest state inside the
  // updater, so the appended string is always correct.
  const setDraft = useCallback(
    (value: string | ((prev: string) => string)) => {
      setDraftState((prev) => {
        const next =
          typeof value === 'function' ? (value as (p: string) => string)(prev) : value;
        writeToStorage(sessionIdRef.current, next);
        return next;
      });
    },
    [],
  );

  // v1.0.27-pi UX follow-up — explicit clear for the
  // post-send path. We clear BOTH the React state (so the
  // input immediately empties) and the localStorage entry
  // (so a future re-mount doesn't re-populate stale content).
  // Returns a `void` to keep the call site tidy: `clearDraft()`.
  const clearDraft = useCallback(() => {
    setDraftState('');
    writeToStorage(sessionIdRef.current, '');
  }, []);

  return { draft, setDraft, clearDraft };
}
