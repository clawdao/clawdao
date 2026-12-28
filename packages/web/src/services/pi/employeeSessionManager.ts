/**
 * EmployeeSessionManager — Plan 053 §3.2
 *
 * Per-employee long-lived Pi sessions, with an LRU cap of 50 entries.
 * Mirrors the singleton pattern of `ceoSessionManager` (above) so that
 * dispatch paths and the multi-employee board (W3.5) share one source
 * of truth about which sessions are live.
 *
 * ## Design (Plan 053 §3.2 关键决策)
 *
 *  - **Reuse Pi SDK HTTP gateway transport.** No new transport — the
 *    session handle is the same `AgentServerSession` that
 *    `createEmployeeSessionViaAgentServer` already returns.
 *  - **LRU = Map + on-write eviction.** No background task. Each
 *    `getOrCreate` call refreshes `lastUsedAt`; overflow evicts the
 *    entry with the oldest `lastUsedAt`. Cap = 50.
 *  - **No persistence.** Sessions are in-memory only. The sidecar
 *    already persists JSONL per session, so a restart reloads from
 *    disk on first `getOrCreate` for that key.
 *  - **System prompt + tools are resolved at session creation time**
 *    via an injected `resolveSession` factory. This keeps the
 *    manager decoupled from the Redux store / EmployeeRegistry (it
 *    works in tests with a stub resolver).
 *
 * ## Session key format
 *
 *   `clawdao:employee:<employeeId>:<sessionId>`
 *
 * `sessionId` defaults to `'default'` (the historical single-session
 * case). Callers that need parallel sessions for the same employee
 * (e.g. a long-running background agent alongside a foreground chat)
 * pass a custom sessionId. The CEO's own session
 * (`clawdao:employee:ceo`) is managed separately by `ceoSessionManager`
 * — this manager is for non-CEO Employees.
 */
import type { ToolDefinition } from '@clawdao/shared-types';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一来源。
import { LEGACY_EMPLOYEE_PREFIX } from '../session/sessionIdentity';
import {
  createEmployeeSessionViaAgentServer,
  type AgentServerSession,
  type CreateAgentServerSessionOptions,
} from '../adapters/agent-server';

/** LRU cap. 50 sessions × ~200KB JSONL ≈ 10MB resident. */
export const MAX_EMPLOYEE_SESSIONS = 50;

/** Default sessionId when callers don't specify one. */
export const DEFAULT_EMPLOYEE_SESSION_ID = 'default';

/**
 * Per-session metadata surfaced to UI (Plan 053 §3.5 multi-employee
 * board) and to the audit log. The session handle itself stays in
 * the cache — only the lightweight info shape is exported via `list()`.
 */
export interface EmployeeSessionInfo {
  employeeId: string;
  sessionId: string;
  /** Full session key: `clawdao:employee:<employeeId>:<sessionId>`. */
  sessionKey: string;
  createdAt: string;
  lastUsedAt: string;
  /** Number of `getOrCreate` calls since this entry was created. */
  taskCount: number;
}

/** Deps the manager needs to open a new session. */
export interface EmployeeSessionDeps {
  /** Resolve the system prompt + tools + cwd for `employeeId`. */
  resolveSession: (
    employeeId: string,
  ) => Promise<Pick<CreateAgentServerSessionOptions, 'systemPrompt' | 'tools' | 'cwd'>>;
  /** Override the LRU cap (tests). */
  maxSessions?: number;
  /** Wall clock for tests. */
  now?: () => number;
}

/** Internal cache entry: info + memoized session promise. */
interface SessionEntry {
  info: EmployeeSessionInfo;
  /** Memoized open promise — concurrent `getOrCreate` calls share it. */
  sessionPromise: Promise<AgentServerSession>;
  /** Marks an evicted entry so concurrent `getOrCreate` rejects. */
  aborted: boolean;
}

export class EmployeeSessionManager {
  private readonly cache = new Map<string, SessionEntry>();
  private readonly resolveSession: EmployeeSessionDeps['resolveSession'];
  private readonly maxSessions: number;
  // ponytail: mutable so tests can swap the clock between calls
  // without re-instantiating the manager. The default is the real
  // `Date.now`; tests assign a `vi.fn()` to drive deterministic
  // LRU ordering.
  private now: () => number;

  constructor(deps: EmployeeSessionDeps) {
    this.resolveSession = deps.resolveSession;
    this.maxSessions = deps.maxSessions ?? MAX_EMPLOYEE_SESSIONS;
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Get the session for `<employeeId>:<sessionId>`, creating it on
   * first call. Updates LRU order + taskCount on every call. If the
   * cache is at capacity, the LRU entry is evicted first.
   *
   * Concurrent calls for the same key share the same session promise
   * — `createEmployeeSessionViaAgentServer` runs exactly once per
   * cold key.
   */
  async getOrCreate(
    employeeId: string,
    sessionId: string = DEFAULT_EMPLOYEE_SESSION_ID,
  ): Promise<AgentServerSession> {
    if (!employeeId) {
      throw new Error('EmployeeSessionManager.getOrCreate: employeeId is required');
    }
    const key = makeSessionKey(employeeId, sessionId);
    let entry = this.cache.get(key);
    if (!entry) {
      // Evict the LRU entry if we're at capacity. We evict before
      // opening so the new entry never has to wait on a teardown.
      if (this.cache.size >= this.maxSessions) {
        this.evictLru();
      }
      entry = this.createEntry(employeeId, sessionId, key);
      this.cache.set(key, entry);
    }
    if (entry.aborted) {
      // Should never happen — eviction removes the entry — but be
      // defensive: the prior `getOrCreate` may have failed and the
      // caller retries after we removed the entry.
      this.cache.delete(key);
      return this.getOrCreate(employeeId, sessionId);
    }
    entry.info.lastUsedAt = new Date(this.now()).toISOString();
    entry.info.taskCount += 1;
    return await entry.sessionPromise;
  }

  /**
   * Snapshot of every live session. Returned in cache insertion order
   * (which, after LRU eviction, approximates "least recently used
   * first" — convenient for the multi-employee board's column sort).
   */
  list(): EmployeeSessionInfo[] {
    return Array.from(this.cache.values()).map((entry) => ({ ...entry.info }));
  }

  /**
   * Evict one employee (all of its sessions, in case it has multiple
   * sessionIds). Best-effort: `session.abort()` failures are swallowed
   * (the sidecar may already have torn the session down).
   */
  async evict(employeeId: string): Promise<void> {
    const toEvict: SessionEntry[] = [];
    for (const [key, entry] of this.cache) {
      if (entry.info.employeeId === employeeId) {
        toEvict.push(entry);
        this.cache.delete(key);
      }
    }
    await Promise.all(
      toEvict.map(async (entry) => {
        entry.aborted = true;
        try {
          const session = await entry.sessionPromise;
          await session.abort();
          session.dispose();
        } catch {
          // best-effort
        }
      }),
    );
  }

  /** Test seam: how many entries are live right now. */
  _getCacheSizeForTest(): number {
    return this.cache.size;
  }

  /** Test seam: clear without touching the sidecar (use only in tests). */
  _clearForTest(): void {
    this.cache.clear();
  }

  /** Test seam: swap the wall clock. Production never calls this. */
  _setNowForTest(now: () => number): void {
    this.now = now;
  }

  // ── internals ────────────────────────────────────────────────────

  private createEntry(employeeId: string, sessionId: string, key: string): SessionEntry {
    const nowIso = new Date(this.now()).toISOString();
    const info: EmployeeSessionInfo = {
      employeeId,
      sessionId,
      sessionKey: key,
      createdAt: nowIso,
      lastUsedAt: nowIso,
      taskCount: 0,
    };
    const sessionPromise = this.openSession(employeeId);
    return { info, sessionPromise, aborted: false };
  }

  private async openSession(employeeId: string): Promise<AgentServerSession> {
    const { systemPrompt, tools, cwd } = await this.resolveSession(employeeId);
    return createEmployeeSessionViaAgentServer({
      employeeId,
      systemPrompt,
      tools,
      cwd,
    });
  }

  private evictLru(): void {
    let oldestKey: string | undefined;
    let oldestTime = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.cache) {
      const t = new Date(entry.info.lastUsedAt).getTime();
      if (t < oldestTime) {
        oldestTime = t;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    const entry = this.cache.get(oldestKey);
    if (!entry) return;
    this.cache.delete(oldestKey);
    entry.aborted = true;
    // Best-effort teardown — don't block the new session on it.
    entry.sessionPromise
      .then((session) => {
        session.abort().catch(() => undefined);
        session.dispose();
      })
      .catch(() => undefined);
  }
}

/** Build the session key from an employeeId + sessionId. */
export function makeSessionKey(employeeId: string, sessionId: string): string {
  // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一来源）。
  return `${LEGACY_EMPLOYEE_PREFIX}${employeeId}:${sessionId}`;
}

/** Parse a session key back into `{ employeeId, sessionId }`. */
export function parseSessionKey(key: string): { employeeId: string; sessionId: string } | null {
  // ⭐ v1.0.32 / plan 070 W3 —— 常量收拢到 sessionIdentity（前端唯一来源）。
  const prefix = LEGACY_EMPLOYEE_PREFIX;
  if (!key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  // The legacy 'clawdao:employee:<id>' form (no trailing :sessionId) is
  // treated as the default sessionId. This keeps backward-compat for
  // callers that still use `buildEmployeeSessionKey` (no sessionId).
  const idx = rest.indexOf(':');
  if (idx === -1) {
    return { employeeId: rest, sessionId: DEFAULT_EMPLOYEE_SESSION_ID };
  }
  return {
    employeeId: rest.slice(0, idx),
    sessionId: rest.slice(idx + 1),
  };
}

// ── Default singleton ──────────────────────────────────────────────
//
// The default manager is wired up lazily (on first `getOrCreate`) so
// tests can install a custom resolver before the singleton touches
// the Redux store. This matches the `ceoSessionManager` pattern
// (also lazily resolved in `piRuntimeManager.ts`).

let _default: EmployeeSessionManager | null = null;

function buildDefaultResolver(): EmployeeSessionDeps['resolveSession'] {
  // Lazy import — keep this module free of Redux at construction time
  // so unit tests can `import` it without a store.
  return async (employeeId) => {
    const [{ store }, { buildEmployeeSystemPrompt }, { getAllSkillToolDefinitions }] =
      await Promise.all([
        import('../../store'),
        import('../adapters/employeeAdapter'),
        import('../skillRegistry'),
      ]);
    const employee = store
      .getState()
      .employee.items.find((e: { id: string }) => e.id === employeeId);
    const systemPrompt = employee
      ? buildEmployeeSystemPrompt(employee, getAllSkillToolDefinitions())
      : `你是 ClawDao 数字员工 ${employeeId}。`;
    return {
      systemPrompt,
      tools: getAllSkillToolDefinitions(),
    };
  };
}

/**
 * Get the default singleton. Idempotent. The first call wires the
 * manager to the production resolver; subsequent calls return the
 * same instance.
 */
export function getEmployeeSessionManager(): EmployeeSessionManager {
  if (_default) return _default;
  _default = new EmployeeSessionManager({ resolveSession: buildDefaultResolver() });
  return _default;
}

/** Test seam: reset the singleton (e.g. between vitest files). */
export function _resetEmployeeSessionManagerForTest(): void {
  _default = null;
}

// Re-export `ToolDefinition` so callers don't need a separate import
// when typing their own resolver.
export type { ToolDefinition };
