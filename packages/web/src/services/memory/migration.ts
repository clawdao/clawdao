/**
 * services/memory/migration.ts — Phase 0 M0.3
 *
 * Idempotent one-time migration of legacy memory data into the new v2 SQLite
 * tables (see storage.ts). Triggered on first use of memoryManager — or
 * manually from the UI.
 *
 * ## Sources
 *
 * 1. **Tauri Store (`store.bin`)** — the old `services/memories.ts`
 *    MemoryStore wrote three keys:
 *      - `semantic_memories` → SemanticMemory[]
 *      - `episodes` → Episode[]
 *      - `scratchpad` → Scratchpad (single object)
 *    These shapes are the **pre-redesign** form (no scopeOwner / source /
 *    kbSourceIds). We map them to the new SemanticMemory by:
 *      - scope='global' (best guess — old store had no notion of scope owner)
 *      - source='user_manual' (we don't know how they got in)
 *      - kbSourceIds=[]
 *
 * 2. **Legacy `memories` SQLite table** — written by `services/memory.ts`
 *    (compactSession + saveMemory). These are different shape:
 *    `{ id, content, embedding_json, metadata: { type, sessionId, importance } }`.
 *    We migrate the subset whose metadata.type is in {'fact','preference'}:
 *      - scope='global'
 *      - source='extraction'
 *      - importanceScore = metadata.importance
 *
 * ## Idempotency
 *
 * Migration state is recorded under `memory_v2_migration_done` in the same
 * Tauri Store. We:
 *   - Use deterministic IDs derived from the source (`legacy-store:<id>`,
 *     `legacy-sqlite:<id>`) so a re-run upserts onto the same row.
 *   - Set the migration flag at the end. If it's already set, this is a no-op.
 *   - A user can manually re-run with `force=true` to import again
 *     (will overwrite — equivalent to upsert).
 *
 * ## Safety
 *
 * - Old data is NOT deleted by migration. Cleanup is a separate Phase 5 step
 *   only when the new system is verified.
 * - Failures on individual records are logged and skipped, not aborted.
 */

import { invoke } from '../tauri';
import { localStore } from '../store';
import { memoryStorage } from './storage';
import { cryptoId } from './utils/id';
import type {
  SemanticMemory,
  Episode,
  Scratchpad,
} from './types';
import {
  DEFAULT_IMPORTANCE_SCORE,
  DEFAULT_CONFIDENCE,
} from './types';

const MIGRATION_FLAG_KEY = 'memory_v2_migration_done';
const LEGACY_MEMORIES_KEY = 'semantic_memories';
const LEGACY_EPISODES_KEY = 'episodes';
const LEGACY_SCRATCHPAD_KEY = 'scratchpad';

/** Counts for the migration report. */
export interface MigrationReport {
  storeMemories: number;
  storeEpisodes: number;
  storeScratchpad: number;
  sqliteMemories: number;
  skipped: number;
  errors: string[];
  alreadyDone: boolean;
}

/** Wire-level legacy SQLite memory record. Mirrors src-tauri MemoryRecord. */
interface LegacyMemorySqlRecord {
  id: string;
  content: string;
  embedding_json: string | null;
  metadata_json: string;
  created_at: string;
}

interface LegacyMemoryMetadata {
  type?: string;
  sessionId?: string;
  source?: string;
  importance?: number;
}

/** Migrate everything. Idempotent: no-op when already done unless `force`. */
export async function runMemoryMigration(opts: { force?: boolean } = {}): Promise<MigrationReport> {
  const report: MigrationReport = {
    storeMemories: 0,
    storeEpisodes: 0,
    storeScratchpad: 0,
    sqliteMemories: 0,
    skipped: 0,
    errors: [],
    alreadyDone: false,
  };

  if (!opts.force) {
    const done = await localStore.getItem<boolean>(MIGRATION_FLAG_KEY);
    if (done === true) {
      report.alreadyDone = true;
      return report;
    }
  }

  await migrateStoreMemories(report);
  await migrateStoreEpisodes(report);
  await migrateStoreScratchpad(report);
  await migrateLegacySqlMemories(report);

  // Review fix #7: only mark the migration done when every record made it
  // through. A partial-failure run that also set the flag would orphan the
  // unmigrated records permanently, with no way to retry short of clearing
  // the flag by hand. Now: any failure (recorded in `errors` or skipped
  // count) leaves the flag unset so the next boot retries.
  // `opts.force` lets the user push past a stubborn record after manually
  // resolving whatever was wrong.
  const ranClean = report.errors.length === 0 && report.skipped === 0;
  if (ranClean || opts.force === true) {
    await localStore.setItem(MIGRATION_FLAG_KEY, true);
  } else {
    console.warn(
      `[memoryManager] Migration left ${report.errors.length} errors and ${report.skipped} skipped records; ` +
      'flag not set — will retry on next boot. Use runMemoryMigration({force: true}) to override.',
    );
  }
  return report;
}

// ── individual migration steps ──────────────────────────────────────────────

async function migrateStoreMemories(report: MigrationReport): Promise<void> {
  const legacy = await localStore.getItem<SemanticMemory[]>(LEGACY_MEMORIES_KEY);
  if (!Array.isArray(legacy)) return;
  for (const m of legacy) {
    try {
      const normalized = normalizeLegacySemanticMemory(m);
      await memoryStorage.upsert(normalized);
      report.storeMemories++;
    } catch (err) {
      report.skipped++;
      report.errors.push(`store-memory ${m?.id}: ${stringifyError(err)}`);
    }
  }
}

async function migrateStoreEpisodes(report: MigrationReport): Promise<void> {
  const legacy = await localStore.getItem<Episode[]>(LEGACY_EPISODES_KEY);
  if (!Array.isArray(legacy)) return;
  for (const e of legacy) {
    try {
      const normalized = normalizeLegacyEpisode(e);
      await memoryStorage.upsertEpisode(normalized);
      report.storeEpisodes++;
    } catch (err) {
      report.skipped++;
      report.errors.push(`store-episode ${e?.id}: ${stringifyError(err)}`);
    }
  }
}

async function migrateStoreScratchpad(report: MigrationReport): Promise<void> {
  const legacy = await localStore.getItem<Scratchpad>(LEGACY_SCRATCHPAD_KEY);
  if (!legacy) return;
  try {
    const normalized = normalizeLegacyScratchpad(legacy);
    await memoryStorage.upsertScratchpad(normalized);
    report.storeScratchpad = 1;
  } catch (err) {
    report.skipped++;
    report.errors.push(`store-scratchpad: ${stringifyError(err)}`);
  }
}

async function migrateLegacySqlMemories(report: MigrationReport): Promise<void> {
  let records: LegacyMemorySqlRecord[];
  try {
    records = await invoke<LegacyMemorySqlRecord[]>('db_list_all_memories');
  } catch (err) {
    // Old table may not exist on fresh installs — that's fine.
    report.errors.push(`db_list_all_memories: ${stringifyError(err)}`);
    return;
  }

  for (const rec of records) {
    try {
      const meta: LegacyMemoryMetadata = safeJson(rec.metadata_json) ?? {};
      const type = mapLegacySqlType(meta.type);
      if (!type) {
        report.skipped++;
        continue;
      }
      const migrated: SemanticMemory = {
        id: `legacy-sqlite:${rec.id}`,
        type,
        priority: 'short_term',
        scope: 'global',
        scopeOwner: null,
        content: rec.content,
        subject: undefined,
        predicate: undefined,
        tags: meta.sessionId ? [`session:${meta.sessionId}`] : [],
        source: 'extraction',
        kbSourceIds: [],
        kbSourceSummaries: [],
        importanceScore: typeof meta.importance === 'number' ? meta.importance : DEFAULT_IMPORTANCE_SCORE,
        confidence: DEFAULT_CONFIDENCE,
        accessCount: 0,
        lastAccessedAt: null,
        createdAt: rec.created_at,
        updatedAt: rec.created_at,
        expiresAt: null,
        supersededBy: null,
      };
      await memoryStorage.upsert(migrated);
      report.sqliteMemories++;
    } catch (err) {
      report.skipped++;
      report.errors.push(`sqlite-memory ${rec.id}: ${stringifyError(err)}`);
    }
  }
}

// ── normalizers ─────────────────────────────────────────────────────────────

function normalizeLegacySemanticMemory(m: SemanticMemory): SemanticMemory {
  const now = new Date().toISOString();
  return {
    id: m.id ?? `legacy-store:${cryptoId()}`,
    type: m.type ?? 'fact',
    priority: m.priority ?? 'short_term',
    scope: m.scope ?? 'global',
    scopeOwner: m.scopeOwner ?? m.agentId ?? m.sessionId ?? null,
    content: m.content ?? '',
    subject: m.subject,
    predicate: m.predicate,
    tags: Array.isArray(m.tags) ? m.tags : [],
    source: m.source ?? 'user_manual',
    kbSourceIds: m.kbSourceIds ?? [],
    kbSourceSummaries: m.kbSourceSummaries ?? [],
    importanceScore: m.importanceScore ?? DEFAULT_IMPORTANCE_SCORE,
    confidence: m.confidence ?? DEFAULT_CONFIDENCE,
    accessCount: m.accessCount ?? 0,
    lastAccessedAt: m.lastAccessedAt ?? null,
    createdAt: m.createdAt ?? now,
    updatedAt: m.updatedAt ?? now,
    expiresAt: m.expiresAt ?? null,
    supersededBy: m.supersededBy ?? null,
  };
}

function normalizeLegacyEpisode(e: Episode): Episode {
  const now = new Date().toISOString();
  return {
    id: e.id ?? `legacy-episode:${cryptoId()}`,
    sessionId: e.sessionId ?? 'unknown',
    summary: e.summary ?? '',
    goal: e.goal ?? '',
    outcome: e.outcome ?? 'unknown',
    startedAt: e.startedAt ?? now,
    endedAt: e.endedAt ?? now,
    actionNodes: Array.isArray(e.actionNodes) ? e.actionNodes : [],
    toolsUsed: Array.isArray(e.toolsUsed) ? e.toolsUsed : [],
    entities: Array.isArray(e.entities) ? e.entities : [],
    linkedMemoryIds: Array.isArray(e.linkedMemoryIds) ? e.linkedMemoryIds : [],
    linkedKbIds: Array.isArray(e.linkedKbIds) ? e.linkedKbIds : [],
    tags: Array.isArray(e.tags) ? e.tags : [],
    importanceScore: e.importanceScore ?? DEFAULT_IMPORTANCE_SCORE,
    accessCount: e.accessCount ?? 0,
  };
}

function normalizeLegacyScratchpad(s: Scratchpad): Scratchpad {
  const now = new Date().toISOString();
  return {
    id: s.id ?? 'legacy-scratchpad:global',
    scope: 'global',
    scopeOwner: null,
    content: s.content ?? '',
    activeProjects: Array.isArray(s.activeProjects) ? s.activeProjects : [],
    currentFocus: s.currentFocus ?? '',
    openQuestions: Array.isArray(s.openQuestions) ? s.openQuestions : [],
    nextSteps: Array.isArray(s.nextSteps) ? s.nextSteps : [],
    updatedAt: s.updatedAt ?? now,
  };
}

function mapLegacySqlType(t: string | undefined): SemanticMemory['type'] | null {
  switch (t) {
    case 'fact':
    case 'preference':
      return t;
    case 'task':
      return 'context';
    case 'conversation':
      return null; // skip — these are turn fragments, not durable memories
    default:
      return null;
  }
}

// ── tiny helpers ────────────────────────────────────────────────────────────

function safeJson<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

function stringifyError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
