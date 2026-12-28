/**
 * services/memory/storage/converters.ts — domain ↔ wire-format mapping.
 *
 * The Rust SQLite layer speaks snake_case Records with JSON-encoded array
 * fields; the rest of the renderer speaks camelCase TypeScript types.
 * Every conversion direction lives here so domain types stay clean.
 *
 * Review fix #23 split: extracted from storage.ts.
 */

import type {
  SemanticMemory,
  Episode,
  Scratchpad,
  MemoryKBLink,
  MemoryKBRelationship,
  MemoryType,
  MemoryPriority,
  MemoryScope,
  MemorySource,
  ActionNode,
} from '../types';
import {
  DEFAULT_IMPORTANCE_SCORE,
  DEFAULT_CONFIDENCE,
  normalizeScopeOwner,
} from '../types';
import {
  parseJsonArray,
  stringifyJsonArray,
  type MemoryV2Record,
  type EpisodeRecord,
  type ScratchpadRecord,
  type MemoryKbLinkRecord,
} from './wire';

// Review fix #18: scratchpad_v2 has UNIQUE(scope, scope_owner) — but SQLite
// treats NULL as distinct. The storage layer translates global scope writes
// to a non-NULL sentinel so the uniqueness constraint actually constrains.
export const GLOBAL_SCOPE_OWNER_SENTINEL = '__global__';

// ── SemanticMemory ─────────────────────────────────────────────────────────

export function fromMemoryRecord(r: MemoryV2Record): SemanticMemory {
  const scope = r.scope as MemoryScope;
  const scopeOwner = r.scope_owner;
  return {
    id: r.id,
    type: r.mem_type as MemoryType,
    priority: r.priority as MemoryPriority,
    scope,
    scopeOwner,
    content: r.content,
    subject: r.subject ?? undefined,
    predicate: r.predicate ?? undefined,
    tags: parseJsonArray<string>(r.tags_json),
    source: (r.source as MemorySource) ?? 'extraction',
    kbSourceIds: parseJsonArray<string>(r.kb_source_ids_json),
    kbSourceSummaries: parseJsonArray<string>(r.kb_source_summaries_json),
    importanceScore: r.importance_score ?? DEFAULT_IMPORTANCE_SCORE,
    confidence: r.confidence ?? DEFAULT_CONFIDENCE,
    accessCount: r.access_count ?? 0,
    lastAccessedAt: r.last_accessed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    expiresAt: r.expires_at,
    supersededBy: r.superseded_by,
    promotedAt: r.promoted_at ?? null,
    // legacy mirrors
    agentId: scope === 'agent' ? scopeOwner ?? undefined : undefined,
    sessionId: scope === 'session' ? scopeOwner ?? undefined : undefined,
  };
}

export function toMemoryRecord(m: SemanticMemory): MemoryV2Record {
  const scopeOwner = normalizeScopeOwner(m);
  return {
    id: m.id,
    mem_type: m.type,
    priority: m.priority,
    scope: m.scope,
    scope_owner: scopeOwner,
    content: m.content,
    subject: m.subject ?? null,
    predicate: m.predicate ?? null,
    tags_json: stringifyJsonArray(m.tags),
    source: m.source ?? 'extraction',
    kb_source_ids_json: stringifyJsonArray(m.kbSourceIds),
    kb_source_summaries_json: stringifyJsonArray(m.kbSourceSummaries),
    importance_score: m.importanceScore ?? DEFAULT_IMPORTANCE_SCORE,
    confidence: m.confidence ?? DEFAULT_CONFIDENCE,
    access_count: m.accessCount ?? 0,
    last_accessed_at: m.lastAccessedAt,
    created_at: m.createdAt,
    updated_at: m.updatedAt,
    expires_at: m.expiresAt,
    superseded_by: m.supersededBy,
    promoted_at: m.promotedAt ?? null,
  };
}

// ── Episode ────────────────────────────────────────────────────────────────

export function fromEpisodeRecord(r: EpisodeRecord): Episode {
  // Whitelist outcome so an unrecognized or empty wire value falls back to
  // 'unknown' instead of leaking through to consumers. `??` alone would
  // only catch null/undefined; legacy rows with empty strings would slip by.
  const validOutcomes: Episode['outcome'][] = ['success', 'partial', 'failed', 'ongoing', 'unknown'];
  const outcome = (validOutcomes as string[]).includes(r.outcome)
    ? (r.outcome as Episode['outcome'])
    : 'unknown';
  return {
    id: r.id,
    sessionId: r.session_id,
    summary: r.summary,
    goal: r.goal,
    outcome,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    actionNodes: parseJsonArray<ActionNode>(r.action_nodes_json),
    toolsUsed: parseJsonArray<string>(r.tools_used_json),
    entities: parseJsonArray<string>(r.entities_json),
    linkedMemoryIds: parseJsonArray<string>(r.linked_memory_ids_json),
    linkedKbIds: parseJsonArray<string>(r.linked_kb_ids_json),
    tags: parseJsonArray<string>(r.tags_json),
    importanceScore: r.importance_score ?? DEFAULT_IMPORTANCE_SCORE,
    accessCount: r.access_count ?? 0,
  };
}

export function toEpisodeRecord(e: Episode): EpisodeRecord {
  return {
    id: e.id,
    session_id: e.sessionId,
    summary: e.summary,
    goal: e.goal,
    outcome: e.outcome,
    action_nodes_json: stringifyJsonArray(e.actionNodes),
    entities_json: stringifyJsonArray(e.entities),
    tools_used_json: stringifyJsonArray(e.toolsUsed),
    linked_memory_ids_json: stringifyJsonArray(e.linkedMemoryIds),
    linked_kb_ids_json: stringifyJsonArray(e.linkedKbIds),
    tags_json: stringifyJsonArray(e.tags),
    importance_score: e.importanceScore ?? DEFAULT_IMPORTANCE_SCORE,
    access_count: e.accessCount ?? 0,
    started_at: e.startedAt,
    ended_at: e.endedAt,
  };
}

// ── Scratchpad ─────────────────────────────────────────────────────────────

export function fromScratchpadRecord(r: ScratchpadRecord): Scratchpad {
  return {
    id: r.id,
    scope: r.scope as MemoryScope,
    scopeOwner: r.scope_owner === GLOBAL_SCOPE_OWNER_SENTINEL ? null : r.scope_owner,
    content: r.content,
    activeProjects: parseJsonArray<string>(r.active_projects_json),
    currentFocus: r.current_focus,
    openQuestions: parseJsonArray<string>(r.open_questions_json),
    nextSteps: parseJsonArray<string>(r.next_steps_json),
    updatedAt: r.updated_at,
  };
}

export function toScratchpadRecord(s: Scratchpad): ScratchpadRecord {
  return {
    id: s.id,
    scope: s.scope,
    scope_owner: s.scope === 'global' ? GLOBAL_SCOPE_OWNER_SENTINEL : s.scopeOwner,
    content: s.content,
    active_projects_json: stringifyJsonArray(s.activeProjects),
    current_focus: s.currentFocus,
    open_questions_json: stringifyJsonArray(s.openQuestions),
    next_steps_json: stringifyJsonArray(s.nextSteps),
    updated_at: s.updatedAt,
  };
}

// ── MemoryKBLink ───────────────────────────────────────────────────────────

export function fromKbLinkRecord(r: MemoryKbLinkRecord): MemoryKBLink {
  return {
    memoryId: r.memory_id,
    kbId: r.kb_id,
    docId: r.doc_id,
    chunkIds: parseJsonArray<string>(r.chunk_ids_json),
    relationship: r.relationship as MemoryKBRelationship,
    summary: r.summary,
    lastVerifiedAt: r.last_verified_at,
  };
}

export function toKbLinkRecord(l: MemoryKBLink): MemoryKbLinkRecord {
  return {
    memory_id: l.memoryId,
    kb_id: l.kbId,
    doc_id: l.docId,
    chunk_ids_json: stringifyJsonArray(l.chunkIds),
    relationship: l.relationship,
    summary: l.summary,
    last_verified_at: l.lastVerifiedAt,
  };
}
