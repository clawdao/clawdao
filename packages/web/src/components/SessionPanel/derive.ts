import type { Session, SessionMessage } from '../../store/sessionSlice';
import { stripAllInjectedBlocks } from '../../services/chat/injectedBlocks';

/**
 * v1.0.x-15 — session / project display-name helpers.
 *
 * Two pure functions powers the Codex-style sidebar (see plan §2 / §3):
 *   - `resolveDisplayName(session, ord)`   → 主标题(会话列表 / 置顶 / 任务)
 *   - `resolveProjectSubtitle(cwd, all, now)` → 项目副标题
 *
 * Both go through `cleanAndTruncate(text)` — the same 7-step cleaning
 * pipeline that strips fenced code / inline `code` / URLs, collapses
 * whitespace, and cuts at the first sentence boundary or hard max length.
 *
 * ponytail: single file, no state.  All randomness avoided — callers
 * pass `now` for tests.  No LLM, no async — these are sync string ops
 * that have to win on every sidebar re-render.
 */

const CN_MAX = 24;       // §2.2 step 6 — Chinese char cap for 派生名
const EN_MAX = 48;       // §2.2 step 6 — English char cap for 派生名
const SUBTITLE_MAX = 32; // §3.6 — project subtitle hard cap (Unicode chars)
const LANDED_WINDOW_MS = 30_000; // §3.1 — unlanded grace period
const FALLBACK_AGGREGATE_DAYS = 14; // §3.3 — span threshold for "最新活动 N 天前"

const FENCE_BLOCK = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]+`/g;
const URL_PATTERN = /\bhttps?:\/\/\S+|\b[\w-]+(?:[.-][\w-]+)+\.[a-z]{2,}(?:\/\S*)?/gi;
const SENTENCE_END = /[。.!?!]/;

const isAscii = (ch: string) => ch.charCodeAt(0) < 128;

/**
 * 7-step cleaning + truncation pipeline (§2.2).
 *
 * @param text   raw input (typically first user message)
 * @param max    hard cap in Unicode codepoints; `undefined` picks CN/EN defaults
 */
export const cleanAndTruncate = (text: string, max?: number): string => {
  if (!text) return '';
  let out = text;

  // 1. drop fenced code blocks
  out = out.replace(FENCE_BLOCK, '');
  // 2. inline backticks → placeholder
  out = out.replace(INLINE_CODE, '代码');
  // 3. drop URLs (http(s) and bare domains)
  out = out.replace(URL_PATTERN, '');
  // 4. collapse whitespace runs
  out = out.replace(/\s+/g, ' ').trim();
  if (!out) return '';

  // 5. cut at first sentence boundary if present
  const match = SENTENCE_END.exec(out);
  if (match && match.index + 1 < out.length) {
    out = out.slice(0, match.index + 1);
  }

  // 6. apply length cap — differs CN vs EN
  const cap = typeof max === 'number'
    ? max
    : (out.length > 0 && !isAscii(out[0]) ? CN_MAX : EN_MAX);
  // count Unicode codepoints, not UTF-16 units (emoji-safe)
  const codepoints = Array.from(out);
  if (codepoints.length > cap) {
    out = codepoints.slice(0, cap).join('') + '…';
  }

  // 7. trim trailing quotes / punctuation
  return out.replace(/[\s"'""''`]+$/u, '');
};

/**
 * First user message in the session, ignoring purely whitespace /
 * system-role messages.  Returns `''` if none is usable.
 */
const firstUserText = (msgs: SessionMessage[]): string => {
  for (const m of msgs) {
    if (m.role !== 'user') continue;
    // sidecar 注入的 `<project cwd="…">` XML 会打到第一条 user 消息头上
    // (bug 003 family);先剥再判空,派生标题才显示真实输入。
    //
    // ⭐ v1.0.33 / fix-41 —— 尾部还有按需层技能详解等注入块 ⇒ 一并剥。
    const t = stripAllInjectedBlocks((m.content || '').trim());
    if (t) return t;
  }
  return '';
};

const firstAssistantText = (msgs: SessionMessage[]): string => {
  for (const m of msgs) {
    if (m.role !== 'agent') continue;
    const t = (m.content || '').trim();
    if (t) return t;
  }
  return '';
};

/**
 * Resolve the sidebar title for a single session (§2.1 4-step fallback).
 * `fallbackOrdinal` is used only when the session has no usable content,
 * keeping UUIDs out of the UI entirely.
 */
export const resolveDisplayName = (
  session: Session,
  fallbackOrdinal: number,
): string => {
  const title = stripAllInjectedBlocks((session.title || '').trim());
  if (title) return title;
  const u = firstUserText(session.messages);
  if (u) return cleanAndTruncate(u);
  const a = firstAssistantText(session.messages);
  if (a) return cleanAndTruncate(a);
  return `未命名会话 #${fallbackOrdinal}`;
};

/**
 * ⭐ v1.0.36 / plan 140 —— 侧车在「没有消息」时给 `firstMessage` 的占位符。
 * （`pi-runtime.ts`：`firstMessage: firstMessage || '(no messages)'`）
 * ⇒ 判「有没有用户消息」时必须把它排除掉。
 */
const NO_MESSAGES_PLACEHOLDER = '(no messages)';

/**
 * ⭐ v1.0.36 / plan 140 —— 「这个会话有没有**用户**消息」。
 *
 * ## 为什么不能只扫 `session.messages`
 *
 * W2（惰性水合）之后，列表期**不拉正文** ⇒ `session.messages` 是空的
 * ⇒ 拿它当判据 ⇒ 「这个项目落地过没有」永远判不出来 ⇒ 项目副标题退化。
 *
 * ## 判据（元数据 ⇔ 旧判据等价）
 *
 * · `messageCount` —— 磁盘上 `type === 'message'` 的条目数（>0 ⇒ 磁盘上有内容）；
 * · `firstMessage` —— 磁盘上的第一条**用户**消息（侧车只填 role === 'user' 的）。
 *
 * ⚠️ 老结构（没有这两个字段的单测夹具 / 旧数据）⇒ 回退扫 `messages`。
 */
export const hasUserMessage = (session: Session): boolean => {
  if (typeof session.messageCount === 'number' || typeof session.firstMessage === 'string') {
    const first = session.firstMessage ?? '';
    const hasUserText = first.trim().length > 0 && first !== NO_MESSAGES_PLACEHOLDER;
    return (session.messageCount ?? 0) > 0 && hasUserText;
  }
  return firstUserText(session.messages).length > 0;
};

/**
 * ⭐ v1.0.36 / plan 140 —— 会话列表的**消息数**显示口径（**单一机制**）。
 *
 * ## 为什么不能只读 `messages.length`
 *
 * W2（惰性水合）之后，列表期**不拉正文** ⇒ `session.messages` 是空的
 * ⇒ 拿它当判据 ⇒ 列表上**所有**会话都显示「0 条消息」
 * （⚠️ 这是 2026-11-21 真机 UI 自检抓到的回归 —— 见 plan 140 §4.5）。
 *
 * ## 口径（取**两者较大值**）
 *
 * · `messageCount` —— **磁盘事实**（侧车列表行自带）⇒ 列表期就有；
 * · `messages.length` —— **内存事实**（正文已水合 / 正在聊）⇒ 可能比磁盘新。
 *
 * ⇒ 列表期取磁盘、聊过之后取内存 ⇒ 两个阶段都显示真实条数。
 *
 * ⚠️ **单一口径**：`SessionSidebar` / `ArchivedSessionRow` / `CeoSessionRow`
 *   三个列表都走这里 ⇒ 不要在组件里各写一份（§10）。
 */
export const displayMessageCount = (session: {
  messageCount?: number;
  messages?: readonly unknown[] | null;
}): number => Math.max(session.messageCount ?? 0, session.messages?.length ?? 0);

const parseTime = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
};

/**
 * §3 — project preview subtitle.
 *
 * Caller has already filtered `sessionsInProject` to the right cwd
 * (the sidebar holds the `projects: Record<sessionId, cwd>` mapping
 * inside `useSessionMeta`).  We do not touch the storage layer here.
 *
 * Priority chain:
 *   1. (sticky) `project.description` — out of scope; not yet wired.
 *   2. first 落地 session in this project → its `resolveDisplayName`.
 *   3. most recent unlanded session's `resolveDisplayName`.
 *   4. empty / all-failed fallback.
 *
 * `now` is injected so the 30s gate is testable; in real renders the
 * caller passes `Date.now()`.  Per §4.5 we never write `landedAt` here.
 */
export const resolveProjectSubtitle = (
  sessionsInProject: readonly Session[],
  now: number = Date.now(),
): string => {
  if (sessionsInProject.length === 0) return '尚未发起对话';

  // Step 2 — landed (has user message AND createdAt + 30s ≤ now)
  const byUpdatedDesc = [...sessionsInProject].sort((a, b) => {
    const ta = parseTime(b.updatedAt || b.createdAt);
    const tb = parseTime(a.updatedAt || a.createdAt);
    return ta - tb;
  });

  for (const s of byUpdatedDesc) {
    // ⭐ v1.0.36 / plan 140 —— 正文按需水合 ⇒ 改用**元数据**判「有没有用户消息」
    const has = hasUserMessage(s);
    if (!has) continue;
    const createdMs = parseTime(s.createdAt);
    if (!Number.isFinite(createdMs)) continue;
    if (createdMs + LANDED_WINDOW_MS > now) continue;
    return cleanAndTruncate(resolveDisplayName(s, 0), SUBTITLE_MAX);
  }

  // Step 3 — most recent unlanded session (any content)
  const freshest = byUpdatedDesc[0];
  if (freshest) {
    const freshestName = resolveDisplayName(freshest, 0);
    if (!/^未命名会话 #/.test(freshestName)) {
      return cleanAndTruncate(freshestName, SUBTITLE_MAX);
    }
  }

  // Step 4 — all sessions are unnamed / empty content → aggregate fallback
  const n = sessionsInProject.length;
  const freshestCreated = parseTime(byUpdatedDesc[0].createdAt);
  if (
    Number.isFinite(freshestCreated) &&
    now - freshestCreated > FALLBACK_AGGREGATE_DAYS * 86_400_000
  ) {
    const days = Math.floor((now - freshestCreated) / 86_400_000);
    return `最新活动 ${days} 天前`;
  }
  return `静默活动 ${n} 条`;
};

// Re-export internal helpers for unit tests; keep them out of the
// default barrel so consumers don't grow dependent on them.
export const __test__ = { firstUserText, firstAssistantText, parseTime, hasUserMessage };
