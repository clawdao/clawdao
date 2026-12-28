/**
 * services/memory/__tests__/storage-converters.test.ts — Layer 1.
 *
 * Locks the snake_case Record ↔ camelCase domain mapping. If any field
 * mapping silently changes, every storage caller breaks; this test should
 * fail loudly.
 *
 * Pure functions — no Tauri mock needed.
 */

import { describe, it, expect } from 'vitest';
import {
  fromMemoryRecord,
  toMemoryRecord,
  fromEpisodeRecord,
  toEpisodeRecord,
  fromScratchpadRecord,
  toScratchpadRecord,
  fromKbLinkRecord,
  toKbLinkRecord,
  GLOBAL_SCOPE_OWNER_SENTINEL,
} from '../storage/converters';
import {
  sampleMemory,
  sampleMemoryRecord,
  sampleEpisode,
  sampleEpisodeRecord,
  sampleScratchpad,
  sampleScratchpadRecord,
  sampleKbLink,
  sampleKbLinkRecord,
} from './fixtures/memories';

describe('storage/converters — Memory', () => {
  it('round-trips a global memory through record↔domain mapping', () => {
    const wire = toMemoryRecord(sampleMemory);
    const domain = fromMemoryRecord(wire);
    // Round-trip preserves every meaningful field. The legacy mirrors
    // (`agentId`/`sessionId`) are recomputed from scope+scopeOwner, so
    // we strip them when comparing back to the source.
    const { agentId: _a, sessionId: _s, ...domainCore } = domain;
    expect(domainCore).toEqual(sampleMemory);
  });

  it('preserves scope_owner for agent-scope memories', () => {
    const agentMem = { ...sampleMemory, scope: 'agent' as const, scopeOwner: 'alice' };
    const wire = toMemoryRecord(agentMem);
    expect(wire.scope_owner).toBe('alice');
    const domain = fromMemoryRecord(wire);
    expect(domain.scope).toBe('agent');
    expect(domain.scopeOwner).toBe('alice');
    expect(domain.agentId).toBe('alice'); // legacy mirror
  });

  it('preserves scope_owner for session-scope memories', () => {
    const sessMem = { ...sampleMemory, scope: 'session' as const, scopeOwner: 'sess-x' };
    const wire = toMemoryRecord(sessMem);
    expect(wire.scope_owner).toBe('sess-x');
    const domain = fromMemoryRecord(wire);
    expect(domain.scope).toBe('session');
    expect(domain.scopeOwner).toBe('sess-x');
    expect(domain.sessionId).toBe('sess-x'); // legacy mirror
  });

  it('maps mem_type/snake_case fields directly to camelCase', () => {
    expect(fromMemoryRecord(sampleMemoryRecord)).toEqual(
      expect.objectContaining({ type: 'fact', importanceScore: 0.7, lastAccessedAt: sampleMemoryRecord.last_accessed_at }),
    );
  });

  it('parses JSON-encoded array fields', () => {
    const r = { ...sampleMemoryRecord, tags_json: '["a","b","c"]' };
    expect(fromMemoryRecord(r).tags).toEqual(['a', 'b', 'c']);
  });

  it('falls back to empty array when tags_json is malformed', () => {
    const r = { ...sampleMemoryRecord, tags_json: 'not-json' };
    expect(fromMemoryRecord(r).tags).toEqual([]);
  });

  it('applies default importanceScore / confidence when wire fields are missing', () => {
    // Simulate a row written by an older schema (TS coerces NaN → defaults).
    const r = { ...sampleMemoryRecord };
    // @ts-expect-error: drop required field to simulate legacy
    delete r.importance_score;
    // @ts-expect-error: drop required field to simulate legacy
    delete r.confidence;
    const d = fromMemoryRecord(r as typeof sampleMemoryRecord);
    expect(d.importanceScore).toBe(0.5);
    expect(d.confidence).toBe(0.7);
  });

  it('stringifies array fields when writing to wire', () => {
    const m = { ...sampleMemory, tags: ['x', 'y'], kbSourceIds: ['kb-1'] };
    const w = toMemoryRecord(m);
    expect(w.tags_json).toBe('["x","y"]');
    expect(w.kb_source_ids_json).toBe('["kb-1"]');
  });
});

describe('storage/converters — Episode', () => {
  it('round-trips through record↔domain mapping', () => {
    const wire = toEpisodeRecord(sampleEpisode);
    const domain = fromEpisodeRecord(wire);
    expect(domain).toEqual(sampleEpisode);
  });

  it('serializes nested action_nodes as JSON', () => {
    const ep = {
      ...sampleEpisode,
      actionNodes: [
        {
          toolName: 'memory_add',
          keyParams: { type: 'fact' },
          resultSummary: 'ok',
          success: true,
          timestamp: '2026-06-13T10:00:00.000Z',
        },
      ],
    };
    const w = toEpisodeRecord(ep);
    expect(JSON.parse(w.action_nodes_json)[0].toolName).toBe('memory_add');
  });

  it('defaults outcome to unknown when wire is unrecognized', () => {
    const r = { ...sampleEpisodeRecord, outcome: '' };
    expect(fromEpisodeRecord(r).outcome).toBe('unknown');
  });
});

describe('storage/converters — Scratchpad (GLOBAL sentinel)', () => {
  it('writes global scope_owner as the sentinel constant', () => {
    const w = toScratchpadRecord(sampleScratchpad);
    expect(w.scope_owner).toBe(GLOBAL_SCOPE_OWNER_SENTINEL);
  });

  it('reads the sentinel back as null in the domain shape', () => {
    const d = fromScratchpadRecord(sampleScratchpadRecord);
    expect(d.scopeOwner).toBeNull();
  });

  it('preserves non-global scope_owner unchanged', () => {
    const agentSp = { ...sampleScratchpad, scope: 'agent' as const, scopeOwner: 'alice' };
    expect(toScratchpadRecord(agentSp).scope_owner).toBe('alice');
  });

  it('round-trips global scratchpad domain shape', () => {
    const round = fromScratchpadRecord(toScratchpadRecord(sampleScratchpad));
    expect(round).toEqual(sampleScratchpad);
  });
});

describe('storage/converters — MemoryKBLink', () => {
  it('round-trips through record↔domain mapping', () => {
    expect(fromKbLinkRecord(toKbLinkRecord(sampleKbLink))).toEqual(sampleKbLink);
  });

  it('matches the wire fixture exactly', () => {
    expect(toKbLinkRecord(sampleKbLink)).toEqual(sampleKbLinkRecord);
  });
});
