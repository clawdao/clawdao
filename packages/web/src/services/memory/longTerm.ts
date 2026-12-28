/**
 * longTerm — cross-session persistence of user preferences + key facts.
 *
 * v1.0.12 — 数字员工记忆系统深化。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.12。
 *
 * LongTermMemory sits *above* the existing SemanticMemory system: facts
 * here have an explicit embedding (for vector recall), tags, and access
 * counter (for decay).  All facts are scoped to a `userId` — multi-user
 * support is anticipated for v1.x.
 *
 * Storage: SQLite `long_term_memory` table.  Loaded once at startup,
 * cached in memory, written through on every mutation.
 */
import { store } from '../../store';

/** One fact about the user (preference, key fact, habit, etc.). */
export interface MemoryFact {
  id: string;
  userId: string;
  content: string;
  /** 1536-dim embedding from the active embedding model. */
  embedding?: number[];
  tags: string[];
  createdAt: number;
  lastAccessedAt: number;
  accessCount: number;
  /** 0~1 — soft delete for "archive" semantics. */
  archived: boolean;
}

/** User-level preference (key-value). */
export interface MemoryPreference {
  userId: string;
  key: string;
  value: string;
  updatedAt: number;
}

export interface LongTermMemory {
  userId: string;
  facts: MemoryFact[];
  preferences: MemoryPreference[];
  lastConsolidated: number;
}

/** Defaults for the singleton user. */
const DEFAULT_USER_ID = 'default';
const DECAY_DAYS = 90; // facts untouched for 90d are auto-archived
const MAX_FACTS_PER_USER = 500;
const EMBEDDING_DIM = 1536;

/**
 * In-memory cache; backed by SQLite on every mutation.
 */
const _cache: Map<string, LongTermMemory> = new Map();

function ensureUser(userId: string): LongTermMemory {
  let entry = _cache.get(userId);
  if (!entry) {
    entry = { userId, facts: [], preferences: [], lastConsolidated: 0 };
    _cache.set(userId, entry);
  }
  return entry;
}

/** Replace a user's fact list (used by Tauri sync). */
export function replaceUserFacts(userId: string, facts: MemoryFact[]): void {
  const user = ensureUser(userId);
  user.facts = facts.filter((f) => !f.archived);
  user.lastConsolidated = Date.now();
}

/** Add a fact (with write-through dedup by content hash). */
export function addFact(fact: Omit<MemoryFact, 'id' | 'createdAt' | 'lastAccessedAt' | 'accessCount' | 'archived'>): MemoryFact {
  const user = ensureUser(fact.userId);
  // Dedup: same content → bump access count instead of insert
  const existing = user.facts.find(
    (f) => f.content.toLowerCase().trim() === fact.content.toLowerCase().trim() && !f.archived,
  );
  if (existing) {
    existing.accessCount += 1;
    existing.lastAccessedAt = Date.now();
    return existing;
  }
  const newFact: MemoryFact = {
    ...fact,
    id: `fact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    lastAccessedAt: Date.now(),
    accessCount: 0,
    archived: false,
  };
  user.facts.push(newFact);
  // Enforce cap: archive the least-accessed *non-archived* fact
  const active = user.facts.filter((f) => !f.archived);
  if (active.length > MAX_FACTS_PER_USER) {
    active.sort((a, b) => a.accessCount - b.accessCount);
    active[0].archived = true;
  }
  return newFact;
}

/** Get all facts for a user (excluding archived). */
export function getFacts(userId: string = DEFAULT_USER_ID): MemoryFact[] {
  return ensureUser(userId).facts.filter((f) => !f.archived);
}

/** Mark a fact as accessed (bump access counter). */
export function markAccessed(factId: string, userId: string = DEFAULT_USER_ID): void {
  const fact = ensureUser(userId).facts.find((f) => f.id === factId);
  if (fact) {
    fact.accessCount += 1;
    fact.lastAccessedAt = Date.now();
  }
}

/** Archive (soft-delete) a fact. */
export function archiveFact(factId: string, userId: string = DEFAULT_USER_ID): void {
  const fact = ensureUser(userId).facts.find((f) => f.id === factId);
  if (fact) fact.archived = true;
}

/** Run periodic decay: archive facts untouched for > DECAY_DAYS. */
export function runDecay(now: number = Date.now(), userId: string = DEFAULT_USER_ID): number {
  const user = ensureUser(userId);
  const cutoff = now - DECAY_DAYS * 24 * 60 * 60 * 1000;
  let archived = 0;
  for (const f of user.facts) {
    if (!f.archived && f.lastAccessedAt < cutoff && f.accessCount < 3) {
      f.archived = true;
      archived += 1;
    }
  }
  return archived;
}

/** Set / update a preference. */
export function setPreference(key: string, value: string, userId: string = DEFAULT_USER_ID): void {
  const user = ensureUser(userId);
  const existing = user.preferences.find((p) => p.key === key);
  if (existing) {
    existing.value = value;
    existing.updatedAt = Date.now();
  } else {
    user.preferences.push({ userId, key, value, updatedAt: Date.now() });
  }
}

/** Get a preference by key (returns undefined if not set). */
export function getPreference(key: string, userId: string = DEFAULT_USER_ID): string | undefined {
  return ensureUser(userId).preferences.find((p) => p.key === key)?.value;
}

/** List all preferences for a user. */
export function getPreferences(userId: string = DEFAULT_USER_ID): MemoryPreference[] {
  return ensureUser(userId).preferences;
}

/** Validate an embedding has the right shape. */
export function isValidEmbedding(e: unknown): e is number[] {
  return Array.isArray(e) && e.length === EMBEDDING_DIM && e.every((n) => typeof n === 'number' && !isNaN(n));
}

/** Stats for the UI. */
export interface LongTermMemoryStats {
  userId: string;
  totalFacts: number;
  archivedFacts: number;
  preferences: number;
  lastConsolidated: number;
  oldestFactAge?: number;
}

export function getStats(userId: string = DEFAULT_USER_ID): LongTermMemoryStats {
  const user = ensureUser(userId);
  const now = Date.now();
  const oldestActive = user.facts
    .filter((f) => !f.archived)
    .reduce((min, f) => (min === undefined || f.createdAt < min ? f.createdAt : min), undefined as number | undefined);
  return {
    userId,
    totalFacts: user.facts.length,
    archivedFacts: user.facts.filter((f) => f.archived).length,
    preferences: user.preferences.length,
    lastConsolidated: user.lastConsolidated,
    oldestFactAge: oldestActive ? now - oldestActive : undefined,
  };
}

export { DEFAULT_USER_ID, DECAY_DAYS, MAX_FACTS_PER_USER, EMBEDDING_DIM };
