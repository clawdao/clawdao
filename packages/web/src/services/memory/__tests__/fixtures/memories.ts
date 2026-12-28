/**
 * services/memory/__tests__/fixtures/memories.ts — shared test fixtures.
 *
 * Canonical SemanticMemory / Episode / Scratchpad samples + matching
 * snake_case Record samples for round-trip tests. Used by storage contract
 * tests (Layer 1) and business module tests (Layer 2).
 */

import type {
  SemanticMemory,
  Episode,
  Scratchpad,
  MemoryKBLink,
} from '../../types';
import type {
  MemoryV2Record,
  EpisodeRecord,
  ScratchpadRecord,
  MemoryKbLinkRecord,
} from '../../storage/wire';

// Frozen ISO timestamps so tests are deterministic regardless of when they run.
export const T0 = '2026-06-01T10:00:00.000Z';
export const T1 = '2026-06-02T10:00:00.000Z';
export const T2 = '2026-06-13T10:00:00.000Z';

// ── SemanticMemory ─────────────────────────────────────────────────────────

export const sampleMemory: SemanticMemory = {
  id: 'mem-001',
  type: 'fact',
  priority: 'long_term',
  scope: 'global',
  scopeOwner: null,
  content: '项目使用 React 18 + TypeScript',
  subject: 'project',
  predicate: 'uses-tool',
  tags: ['tooling', 'tech-stack'],
  source: 'extraction',
  kbSourceIds: [],
  kbSourceSummaries: [],
  importanceScore: 0.7,
  confidence: 0.85,
  accessCount: 3,
  lastAccessedAt: T1,
  createdAt: T0,
  updatedAt: T1,
  expiresAt: null,
  supersededBy: null,
  promotedAt: null,
};

export const sampleMemoryRecord: MemoryV2Record = {
  id: 'mem-001',
  mem_type: 'fact',
  priority: 'long_term',
  scope: 'global',
  scope_owner: null,
  content: '项目使用 React 18 + TypeScript',
  subject: 'project',
  predicate: 'uses-tool',
  tags_json: '["tooling","tech-stack"]',
  source: 'extraction',
  kb_source_ids_json: '[]',
  kb_source_summaries_json: '[]',
  importance_score: 0.7,
  confidence: 0.85,
  access_count: 3,
  last_accessed_at: T1,
  created_at: T0,
  updated_at: T1,
  expires_at: null,
  superseded_by: null,
  promoted_at: null,
};

export function makeMemory(overrides: Partial<SemanticMemory> = {}): SemanticMemory {
  return { ...sampleMemory, ...overrides };
}

// ── Episode ────────────────────────────────────────────────────────────────

export const sampleEpisode: Episode = {
  id: 'ep-001',
  sessionId: 'sess-001',
  summary: '讨论 v2 记忆系统设计',
  goal: '完成 Phase 0 schema',
  outcome: 'success',
  startedAt: T0,
  endedAt: T1,
  actionNodes: [],
  toolsUsed: ['memory_add', 'kb_search'],
  entities: ['project'],
  linkedMemoryIds: ['mem-001'],
  linkedKbIds: [],
  tags: ['session-summary'],
  importanceScore: 0.6,
  accessCount: 0,
};

export const sampleEpisodeRecord: EpisodeRecord = {
  id: 'ep-001',
  session_id: 'sess-001',
  summary: '讨论 v2 记忆系统设计',
  goal: '完成 Phase 0 schema',
  outcome: 'success',
  action_nodes_json: '[]',
  entities_json: '["project"]',
  tools_used_json: '["memory_add","kb_search"]',
  linked_memory_ids_json: '["mem-001"]',
  linked_kb_ids_json: '[]',
  tags_json: '["session-summary"]',
  importance_score: 0.6,
  access_count: 0,
  started_at: T0,
  ended_at: T1,
};

// ── Scratchpad ─────────────────────────────────────────────────────────────

export const sampleScratchpad: Scratchpad = {
  id: 'scratch-001',
  scope: 'global',
  scopeOwner: null,
  content: '当前在重构记忆系统',
  activeProjects: ['v2.16'],
  currentFocus: 'Phase 6 UI',
  openQuestions: ['命名是否要保留向后兼容？'],
  nextSteps: ['写测试', 'commit'],
  updatedAt: T2,
};

export const sampleScratchpadRecord: ScratchpadRecord = {
  id: 'scratch-001',
  scope: 'global',
  // The storage layer writes `__global__` for global scope; the raw record
  // we get back from SQLite carries that sentinel. Tests asserting on the
  // record shape can use this value.
  scope_owner: '__global__',
  content: '当前在重构记忆系统',
  active_projects_json: '["v2.16"]',
  current_focus: 'Phase 6 UI',
  open_questions_json: '["命名是否要保留向后兼容？"]',
  next_steps_json: '["写测试","commit"]',
  updated_at: T2,
};

// ── MemoryKBLink ───────────────────────────────────────────────────────────

export const sampleKbLink: MemoryKBLink = {
  memoryId: 'mem-001',
  kbId: 'kb-tech-stack',
  docId: 'react-overview.md',
  chunkIds: ['chunk-1', 'chunk-2'],
  relationship: 'reference',
  summary: 'React 18 文档章节',
  lastVerifiedAt: T2,
};

export const sampleKbLinkRecord: MemoryKbLinkRecord = {
  memory_id: 'mem-001',
  kb_id: 'kb-tech-stack',
  doc_id: 'react-overview.md',
  chunk_ids_json: '["chunk-1","chunk-2"]',
  relationship: 'reference',
  summary: 'React 18 文档章节',
  last_verified_at: T2,
};
