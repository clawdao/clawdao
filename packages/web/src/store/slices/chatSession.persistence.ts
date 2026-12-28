/**
 * store/slices/chatSession.persistence.ts — v1.0.33 / fix-35
 *
 * 「聊天会话缓存的落盘/裁剪」从 `chatSession.slice.ts` 拆出来（reducer 与
 * 缓存策略是两件事；原文件也因此回到 800 行硬门槛以内）。
 *
 * 为什么要有体积投影：安装版现场实测这条 localStorage 值 **3.6 MB** /
 * 1,016 条 execSteps，而老逻辑在**每个 Redux action** 上同步重写整包
 * ⇒ 一发消息主线程就被占满（见 `store/chatSessionPersistence.ts` +
 * `docs/plans/v1/v1.0.33/fix-35-send-freeze-and-preview-fullscreen.md`）。
 *
 * ⚠️ 这里只做「缓存」：完整历史永远在侧写 JSONL 里（plan 077 的重载管道）。
 */
import type { ChatSession } from '../../services/chat/types';
import type { ChatSessionStateData } from './chatSession.slice';

// ── localStorage persistence ─────────────────────────────────────────────
// v1.0.24+ bug 004 fix — survive app reloads. Pattern matches ceoChat.slice.
export const CHAT_SESSION_PERSIST_KEY = 'clawdao.chatSession.sessions.v1';

/**
 * v1.0.33 / fix-35 —— 持久化体积闸门（**localStorage 只是缓存，真相在侧写 JSONL**）。
 *
 * 现场证据（2026-10-27，安装版 `net.clawdao` 的 WKWebView LocalStorage）：
 *   - `clawdao.chatSession.sessions.v1` = **3,599,202 字节**（UTF-16）/ 1.8 MB JSON；
 *   - 内容 = 7 个会话 / **1,016 条 execSteps** / **0 条 messages**；
 *   - 单条步骤里最贵的是 `output`（854 KB）与 `argsPreview`（648 KB）；
 *   - localStorage sqlite 已 5.2 MB（配额 ~5 MB），WAL **51 MB**
 *     —— 每写一次就要把整条 3.6 MB 值重写一遍。
 *
 * 而 `store/index.ts` 过去是「只要任一会话有 execSteps ⇒ **每次 dispatch 立即写**」
 * ⇒ 一个 CEO 回合里几十上百个事件 ⇒ 主线程被 1.8 MB stringify + 3.6 MB
 * setItem 反复占满 ⇒ 用户看到的「发消息就卡死、点按钮长时间无响应」。
 *
 * ⇒ 缓存只留「最近、最能说明问题」的那一段：每会话 ≤ 200 条、全局 ≤ 400 条、
 *   单条 output ≤ 1 KB、argsPreview ≤ 400 字。完整历史永远在 JSONL 里。
 */
export const PERSIST_MAX_EXEC_STEPS_PER_SESSION = 200;
export const PERSIST_MAX_LEGACY_STEPS_PER_SESSION = 100;
export const PERSIST_MAX_EXEC_STEPS_TOTAL = 400;
export const PERSIST_MAX_STEP_OUTPUT_CHARS = 1_000;
export const PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS = 400;
/**
 * 启动时的一次性压缩阈值（字符数）。超过就重写一次投影后的缓存，
 * 把历史遗留的 1.8 MB 大包当场瘦下来（否则它会一直占着配额，
 * 连带 audit log / projects 的写入都可能 QuotaExceeded）。
 */
export const CHAT_SESSION_COMPACT_THRESHOLD = 800_000;
const PERSIST_OUTPUT_TRUNCATION_MARK = '\n…（缓存已截断，完整输出见会话文件）';

/**
 * 2026-08-29 — quota-safe persistence.
 *
 * 浏览器 localStorage 通常上限 ~5MB,长跑场景(员工 chat + CEO chat + 多个
 * scheduled task)容易爆。爆了之后每次 setItem 都会抛 QuotaExceededError,
 * 之前只 console.warn 一下,用户其实没感知——下次 reload 老 session 全没了。
 *
 * 修:捕获 quota error,按 updatedAt 升序丢最老的会话,分批重试;已经被丢掉的
 * key 缓存到模块级 Set,后续调用直接过滤,避免反复做无效 trim。警告日志
 * 节流到 60s 一次避免刷屏。
 */
const droppedSessionKeys: Set<string> = new Set();
let lastDropWarningAt = 0;
const DROP_WARN_THROTTLE_MS = 60_000;
const TRIM_BATCH_RATIO = 0.2; // 一次丢 20% 的最老会话

function isQuotaError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as { name?: string; code?: number };
  if (err.name === 'QuotaExceededError') return true;
  if (err.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true; // Firefox
  if (err.code === 22 || err.code === 1014) return true; // legacy code
  return false;
}

/**
 * 按 updatedAt 升序排序,丢掉前 batch 大的 key。
 * 返回新对象(不修改入参),以及实际丢掉的 key 数量。
 */
function dropOldestSessions(
  sessions: Record<string, ChatSession>,
  batch: number,
): { kept: Record<string, ChatSession>; droppedCount: number } {
  const keys = Object.keys(sessions);
  if (keys.length === 0) return { kept: sessions, droppedCount: 0 };
  const sorted = keys
    .map((k) => ({ k, t: sessions[k]?.updatedAt ?? '' }))
    .sort((a, b) => a.t.localeCompare(b.t));
  const dropKeys = new Set(sorted.slice(0, batch).map((s) => s.k));
  const kept: Record<string, ChatSession> = {};
  for (const k of keys) {
    if (!dropKeys.has(k)) kept[k] = sessions[k];
  }
  return { kept, droppedCount: dropKeys.size };
}

export function readPersistedChatSessionState(): Record<string, ChatSession> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CHAT_SESSION_PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const sessions: Record<string, ChatSession> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key !== 'string' || !value) continue;
      const s = value as Record<string, unknown>;
      if (typeof s.id !== 'string' || !Array.isArray(s.messages)) continue;
      // 2026-07-25 — bug 020 follow-up: SPLIT legacy steps out of
      // `meta.execSteps` into a sibling `meta.legacyExecSteps` array.
      // The previous attempt injected a synthetic `messageId` so
      // ChatBubble's strict per-message filter would still match
      // them, but `agent message.id` is a fresh `crypto.randomUUID()`
      // and never equals the synthetic `legacy:<sessionKey>` — so
      // the filter dropped them anyway. Storing legacy steps in their
      // own array keeps the canonical `execSteps` schema clean (every
      // entry has a real `messageId`) and lets ChatBubble render the
      // legacy group as a session-level summary, not bound to any one
      // message. Migration is one-shot on read — subsequent writes
      // only touch `execSteps`.
      if (s.meta && typeof s.meta === 'object') {
        const meta = s.meta as Record<string, unknown>;
        if (Array.isArray(meta.execSteps)) {
          const steps = meta.execSteps as Array<Record<string, unknown>>;
          const current: Array<Record<string, unknown>> = [];
          const legacy: Array<Record<string, unknown>> = [];
          for (const step of steps) {
            if (!step || typeof step !== 'object') continue;
            if (typeof step.messageId === 'string' && step.messageId) {
              current.push(step);  // has messageId — keep canonical
            } else {
              legacy.push(step);  // no messageId — move to legacy bucket
            }
          }
          meta.execSteps = current;
          if (legacy.length > 0) {
            meta.legacyExecSteps = legacy;
          }
        }
      }
      sessions[key] = s as unknown as ChatSession;
    }
    return Object.keys(sessions).length > 0 ? sessions : null;
  } catch {
    return null;
  }
}

/**
 * Build initial state from localStorage so the user sees the same sessions
 * they had before reloading. Falls back to empty state when nothing is
 * persisted.

/** 截断长文本，并留一条**可见**的尾注（沉默截断会被当成数据丢失）。 */
function truncateForPersist(value: string, max: number, mark: string): string {
  if (value.length <= max) return value;
  return value.slice(0, max) + mark;
}

/**
 * 单条 ExecStep 的持久化投影。引用不变时**原样返回**（不复制），
 * 这样未超限的步骤仍然能走后续的 JSON 缓存。
 */
function slimExecStepForPersist(step: import('../../services/chat/types').ExecStep) {
  const output = typeof step.output === 'string' ? step.output : undefined;
  const argsPreview = typeof step.argsPreview === 'string' ? step.argsPreview : undefined;
  const outputOver = output !== undefined && output.length > PERSIST_MAX_STEP_OUTPUT_CHARS;
  const argsOver = argsPreview !== undefined && argsPreview.length > PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS;
  if (!outputOver && !argsOver) return step;
  const next = { ...step };
  if (outputOver) {
    next.output = truncateForPersist(output as string, PERSIST_MAX_STEP_OUTPUT_CHARS, PERSIST_OUTPUT_TRUNCATION_MARK);
  }
  if (argsOver) {
    next.argsPreview = truncateForPersist(argsPreview as string, PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS, '…');
  }
  return next;
}

/**
 * v1.0.33 / fix-35 —— localStorage 写入前的**投影**（纯函数，可测）。
 *
 * 规则（按优先级）：
 *   1. 全局 step 预算 400 条，按 `updatedAt` **从新到旧**分配 ⇒ 最近在用的
 *      会话拿到完整步骤，几百年前的会话只留桩，不挤占配额；
 *   2. 每会话 canonical steps ≤ 200 条（保留尾部 = 最新），legacy ≤ 100 条；
 *   3. 单条 output ≤ 1 KB / argsPreview ≤ 400 字（超长截断并留标记）。
 *
 * `messages` / `meta.compactions` / `labels` 等一律原样保留 —— 它们本来就小，
 * 且是重载后立刻要显示的东西。
 */
export function buildPersistableSessions(
  state: ChatSessionStateData,
): Record<string, ChatSession> {
  const entries = Object.entries(state.sessions).filter(([k]) => !droppedSessionKeys.has(k));
  // 从新到旧：全局预算优先给最近动过的会话。
  entries.sort((a, b) => (b[1].updatedAt ?? '').localeCompare(a[1].updatedAt ?? ''));

  const out: Record<string, ChatSession> = {};
  let budget = PERSIST_MAX_EXEC_STEPS_TOTAL;

  for (const [key, session] of entries) {
    const meta = session.meta;
    const steps = meta?.execSteps ?? [];
    const legacy = meta?.legacyExecSteps ?? [];
    const canonicalCap = Math.min(PERSIST_MAX_EXEC_STEPS_PER_SESSION, Math.max(0, budget));
    const keptSteps = steps.length > canonicalCap ? steps.slice(steps.length - canonicalCap) : steps;
    budget -= keptSteps.length;
    const keptLegacy = legacy.length > PERSIST_MAX_LEGACY_STEPS_PER_SESSION
      ? legacy.slice(legacy.length - PERSIST_MAX_LEGACY_STEPS_PER_SESSION)
      : legacy;

    const slimSteps = keptSteps.map(slimExecStepForPersist);
    const slimLegacy = keptLegacy.map(slimExecStepForPersist);
    const stepsChanged = slimSteps.length !== steps.length || slimSteps.some((s, i) => s !== keptSteps[i]);
    const legacyChanged = slimLegacy.length !== legacy.length || slimLegacy.some((s, i) => s !== keptLegacy[i]);

    if (!stepsChanged && !legacyChanged) {
      out[key] = session;
      continue;
    }
    out[key] = {
      ...session,
      meta: {
        ...meta,
        execSteps: slimSteps,
        ...(meta?.legacyExecSteps ? { legacyExecSteps: slimLegacy } : {}),
      },
    };
  }

  return out;
}

/**
 * 把会话表拼成 JSON 字符串，并**复用已序列化的单个会话**。
 *
 * 为什么：配额重试过去每丢一批就 `JSON.stringify(整包)` 一次
 * （1.8 MB × 最多 5 次），这条重试链本身就是一个卡顿源。现在每个会话
 * 只 stringify 一次，重试只是字符串拼接。
 */
function serializeSessions(
  sessions: Record<string, ChatSession>,
  cache: Map<string, string>,
): string {
  const parts: string[] = [];
  for (const [key, session] of Object.entries(sessions)) {
    let json = cache.get(key);
    if (json === undefined) {
      json = JSON.stringify(session);
      cache.set(key, json);
    }
    parts.push(`${JSON.stringify(key)}:${json}`);
  }
  return `{${parts.join(',')}}`;
}

/**
 * Persist sessions to localStorage. Best-effort — quota errors and
 * disabled storage are silently swallowed.
 *
 * Quota-safe (2026-08-29): on `QuotaExceededError`, drop oldest sessions
 * (by `updatedAt`) in 20% batches and retry. Dropped keys are tracked
 * at module scope so subsequent calls don't re-attempt to persist them.
 *
 * v1.0.33 / fix-35 —— 两条卡顿修复：
 *   ① 写入前先走 `buildPersistableSessions` 的体积投影（现场 1.8 MB → ~0.3 MB）；
 *   ② 每个会话只 `JSON.stringify` 一次，配额重试只做字符串拼接。
 *   ⚠️ 真正避免「每次 dispatch 都写」的是 `store/chatSessionPersistence.ts`
 *   的脏检查 + 防抖 —— 这里只保证**真要写的时候**别把主线程占满。
 */
export function persistChatSession(state: ChatSessionStateData): void {
  if (typeof localStorage === 'undefined') return;

  // 体积投影 + 过滤掉配额恢复时已经丢掉的会话。
  const sessionsToPersist = buildPersistableSessions(state);
  const serialized = new Map<string, string>();

  // First try — happy path.
  try {
    localStorage.setItem(CHAT_SESSION_PERSIST_KEY, serializeSessions(sessionsToPersist, serialized));
    return;
  } catch (e) {
    if (!isQuotaError(e)) {
      console.warn('[chatSession] Failed to persist sessions:', e);
      return;
    }
  }

  // Quota exceeded — drop oldest sessions in batches until it fits.
  let working = sessionsToPersist;
  let totalDropped = droppedSessionKeys.size;
  while (Object.keys(working).length > 0) {
    const batch = Math.max(1, Math.ceil(Object.keys(working).length * TRIM_BATCH_RATIO));
    const { kept, droppedCount } = dropOldestSessions(working, batch);
    if (droppedCount === 0) break; // safety: nothing to drop
    // Mark these keys as dropped so future calls skip them.
    for (const k of Object.keys(working)) {
      if (!(k in kept)) droppedSessionKeys.add(k);
    }
    totalDropped = droppedSessionKeys.size;
    working = kept;

    try {
      localStorage.setItem(CHAT_SESSION_PERSIST_KEY, serializeSessions(working, serialized));
      const now = Date.now();
      if (now - lastDropWarningAt > DROP_WARN_THROTTLE_MS) {
        console.warn(
          `[chatSession] Quota exceeded; dropped ${totalDropped} oldest session(s) to fit localStorage.`,
        );
        lastDropWarningAt = now;
      }
      return;
    } catch (e2) {
      if (!isQuotaError(e2)) {
        console.warn('[chatSession] Failed to persist sessions after trim:', e2);
        return;
      }
      // Still over quota — loop continues, drop more.
    }
  }

  // Single-session case or all trim retries exhausted: give up gracefully.
  console.warn(
    `[chatSession] Quota exhausted; could not persist ${Object.keys(state.sessions).length} session(s).`,
  );
}

/** v1.0.28+ test/CLI hook — used by the test suite to inspect quota-recovery state. */
export function _peekDroppedSessionKeys(): readonly string[] {
  return [...droppedSessionKeys];
}

/** v1.0.28+ test/CLI hook — reset the dropped-set (used between tests). */
export function _resetDroppedSessionKeys(): void {
  droppedSessionKeys.clear();
  lastDropWarningAt = 0;
}

/**
 * v1.0.33 / fix-35 —— 启动时的一次性压缩。
 *
 * 历史版本可能已经往 localStorage 里写了 1.8 MB / 1,016 条步骤的大包；
 * 只要用户不再触发一次 chatSession 变更，它就永远躺在那儿占着 ~5 MB 配额
 * （同一 origin 的 audit log / projects / 草稿都会跟着写失败）。
 * ⇒ 启动后异步检查一次：超过阈值就用当前内存态重写一份投影后的缓存。
 *
 * 返回 `{ before, after }` 便于测试/日志；不满足条件返回 null。
 */
export function compactPersistedChatSessionStorage(
  state: ChatSessionStateData,
  threshold = CHAT_SESSION_COMPACT_THRESHOLD,
): { before: number; after: number } | null {
  if (typeof localStorage === 'undefined') return null;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(CHAT_SESSION_PERSIST_KEY);
  } catch {
    return null;
  }
  if (!raw || raw.length < threshold) return null;
  const before = raw.length;
  persistChatSession(state);
  let after = before;
  try {
    after = localStorage.getItem(CHAT_SESSION_PERSIST_KEY)?.length ?? 0;
  } catch {
    /* ignore */
  }
  return { before, after };
}
