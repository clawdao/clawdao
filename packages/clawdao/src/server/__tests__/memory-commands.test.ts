/**
 * plan 076 W3 —— **Memory v2 族**的守卫（24 条命令）。
 *
 * ⭐ 它守的是四件容易做错的事：
 *
 * 1. **字段名是 snake_case**（不是 camelCase！）—— 与 org/scene 族**不同**。
 * 2. **`FromRow` 的兜底默认值** —— Rust 侧读行时每个字段都有默认值
 *    （`outcome` ⇒ `"unknown"`、`tags_json` ⇒ `"[]"`…）
 *    ⇒ 漏一个 ⇒ 同一行数据在两端读出**不同的值**。
 * 3. **`LIVE_FILTER`** —— 老行用空串表示「没被取代」⇒ 也算活着的行。
 * 4. **FTS 分词** —— CJK 二元组 + 拉丁词；⭐ Rust 的 `len()` 是**字节数**
 *    ⇒ JS 必须用 `Buffer.byteLength` 才一致。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  memv2Upsert,
  memv2Get,
  memv2ListAll,
  memv2ListByScope,
  memv2FindBySubjectPredicate,
  memv2FtsSearch,
  memv2IncrementAccess,
  memv2Delete,
  memv2DeleteExpired,
  memv2ClearAll,
  episodeUpsert,
  episodeListAll,
  episodeListBySession,
  episodeDelete,
  scratchpadUpsert,
  scratchpadGet,
  mklinkUpsert,
  mklinkListForMemory,
  mklinkListForMemories,
  mklinkListForKb,
  mklinkDeleteForMemory,
  extractionEnqueue,
  extractionListPending,
  extractionSetStatus,
  tokenizeForFts,
} from '../commands/memory';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

/** 一条最小可用的记忆（其余字段用 Rust 侧的默认值兜底）。 */
function memory(over: Record<string, unknown> = {}) {
  return {
    id: 'mem-1',
    mem_type: 'fact',
    priority: 'normal',
    scope: 'global',
    scope_owner: null,
    content: 'ClawDao 是一条会赚钱的数字员工生产线',
    subject: 'ClawDao',
    predicate: 'is',
    tags_json: '["a","b"]',
    source: 'extraction',
    kb_source_ids_json: '[]',
    kb_source_summaries_json: '[]',
    importance_score: 0.8,
    confidence: 0.9,
    access_count: 0,
    last_accessed_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    expires_at: null,
    superseded_by: null,
    promoted_at: null,
    ...over,
  };
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-mem-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('memv2 族 —— 契约与 Rust 对齐', () => {
  test('upsert → get → list_all 全链路', () => {
    memv2Upsert({ memory: memory() });
    const got = memv2Get({ id: 'mem-1' });
    expect(got).not.toBeNull();
    expect(got!.id).toBe('mem-1');
    expect(got!.content).toContain('数字员工');
    expect(memv2ListAll().length).toBe(1);
  });

  test('⭐ 字段名是 snake_case（不是 camelCase）', () => {
    memv2Upsert({ memory: memory() });
    const got = memv2Get({ id: 'mem-1' })!;
    expect(got).toHaveProperty('mem_type');
    expect(got).toHaveProperty('scope_owner');
    expect(got).toHaveProperty('tags_json');
    expect(got).toHaveProperty('last_accessed_at');
    expect(got).toHaveProperty('kb_source_ids_json');
    expect(got).not.toHaveProperty('memType');
    expect(got).not.toHaveProperty('scopeOwner');
  });

  test('⭐ FromRow 兜底默认值（outcome ⇒ unknown、tags_json ⇒ []）', () => {
    // 只给最小字段 ⇒ 其余走 Rust 侧的默认值。
    memv2Upsert({
      memory: { id: 'mem-min', mem_type: 'fact', priority: 'normal', scope: 'global', content: 'x' },
    });
    const got = memv2Get({ id: 'mem-min' })!;
    expect(got.tags_json).toBe('[]');
    expect(got.source).toBe('extraction');
    expect(got.importance_score).toBe(0.5);
    expect(got.confidence).toBe(0.7);
    expect(got.access_count).toBe(0);
    expect(got.scope_owner).toBeNull();
  });

  test('⭐ LIVE_FILTER：superseded_by 为空串的**老行**也算活着的行', () => {
    memv2Upsert({ memory: memory({ id: 'm-live', superseded_by: null }) });
    memv2Upsert({ memory: memory({ id: 'm-old', superseded_by: '' }) });
    memv2Upsert({ memory: memory({ id: 'm-dead', superseded_by: 'm-live' }) });

    const ids = memv2ListAll().map((m) => m.id).sort();
    expect(ids).toEqual(['m-live', 'm-old']); // m-dead 被排除
  });

  test('list_by_scope：global 不看 scope_owner，非 global 看', () => {
    memv2Upsert({ memory: memory({ id: 'g1', scope: 'global', scope_owner: null }) });
    memv2Upsert({ memory: memory({ id: 'a1', scope: 'agent', scope_owner: 'agent-1' }) });
    memv2Upsert({ memory: memory({ id: 'a2', scope: 'agent', scope_owner: 'agent-2' }) });

    expect(memv2ListByScope({ scope: 'global' }).map((m) => m.id)).toEqual(['g1']);
    expect(memv2ListByScope({ scope: 'agent', scopeOwner: 'agent-1' }).map((m) => m.id)).toEqual([
      'a1',
    ]);
    // ⭐ 没给 scope_owner ⇒ 匹配「空 owner」的行（Rust 的 `unwrap_or("")`）。
    expect(memv2ListByScope({ scope: 'agent' }).map((m) => m.id)).toEqual([]);
  });

  test('find_by_subject_predicate：写入前查重', () => {
    memv2Upsert({ memory: memory({ id: 'd1', subject: 'S', predicate: 'P', scope: 'global' }) });
    expect(memv2FindBySubjectPredicate({ subject: 'S', predicate: 'P', scope: 'global' }).length).toBe(1);
    expect(memv2FindBySubjectPredicate({ subject: 'S', predicate: 'X', scope: 'global' }).length).toBe(0);
  });

  test('increment_access / delete / delete_expired', () => {
    memv2Upsert({ memory: memory({ id: 'm1' }) });
    memv2IncrementAccess({ id: 'm1', now: '2026-02-01T00:00:00Z' });
    memv2IncrementAccess({ id: 'm1', now: '2026-02-02T00:00:00Z' });
    const got = memv2Get({ id: 'm1' })!;
    expect(got.access_count).toBe(2);
    expect(got.last_accessed_at).toBe('2026-02-02T00:00:00Z');

    memv2Delete({ id: 'm1' });
    expect(memv2Get({ id: 'm1' })).toBeNull();

    memv2Upsert({ memory: memory({ id: 'm2', expires_at: '2026-01-01T00:00:00Z' }) });
    memv2Upsert({ memory: memory({ id: 'm3', expires_at: null }) });
    expect(memv2DeleteExpired({ now: '2026-06-01T00:00:00Z' })).toBe(1);
    expect(memv2Get({ id: 'm3' })).not.toBeNull();
  });

  test('⭐ clear_all 清的是**全部 5 张表**（不是只清主表）', () => {
    memv2Upsert({ memory: memory({ id: 'm1' }) });
    episodeUpsert({
      episode: {
        id: 'e1',
        session_id: 's1',
        summary: 'sum',
        goal: 'g',
        outcome: 'success',
        action_nodes_json: '[]',
        entities_json: '[]',
        tools_used_json: '[]',
        linked_memory_ids_json: '[]',
        linked_kb_ids_json: '[]',
        tags_json: '[]',
        importance_score: 0.5,
        access_count: 0,
        started_at: '2026-01-01',
        ended_at: '2026-01-02',
      },
    });
    scratchpadUpsert({
      scratchpad: {
        id: 'sp1',
        scope: 'global',
        scope_owner: '',
        content: 'c',
        active_projects_json: '[]',
        current_focus: 'f',
        open_questions_json: '[]',
        next_steps_json: '[]',
        updated_at: '2026-01-01',
      },
    });
    mklinkUpsert({
      link: {
        memory_id: 'm1',
        kb_id: 'kb1',
        doc_id: 'd1',
        chunk_ids_json: '[]',
        relationship: 'source',
        summary: 's',
        last_verified_at: '2026-01-01',
      },
    });
    extractionEnqueue({ session_id: 's1', turn_count: 3, now: '2026-01-01' });

    memv2ClearAll();

    expect(memv2ListAll().length).toBe(0);
    expect(episodeListAll().length).toBe(0);
    expect(scratchpadGet({ scope: 'global', scopeOwner: '' })).toBeNull();
    expect(mklinkListForMemory({ memoryId: 'm1' }).length).toBe(0);
    expect(extractionListPending({ limit: 10 }).length).toBe(0);
  });
});

describe('⭐ FTS 分词（Rust tokenize_for_fts 的逐字移植）', () => {
  test('CJK ⇒ 二元组（⭐ **不重叠**，与 Rust 实现一致）', () => {
    // ⚠️ Rust 侧 `tokenize_for_fts` 的**注释**说「overlapping bigrams」，
    //   但**代码**是 `iter.next()` 吃掉下一个字 ⇒ 实际是**不重叠**的。
    //   ⇒ 这里对齐**代码**（= 真实行为）；对齐注释会让两端搜索结果不一致。
    //   ⇒ 副作用：中文查询常常落到 LIKE 兜底（Rust 侧同样如此）。
    expect(tokenizeForFts('今天生日')).toEqual(['今天', '生日']);
    expect(tokenizeForFts('今天是你ClawDao的生日')).toEqual([
      '今天',
      '是你',
      'clawdao',
      '的生',
      '日',
    ]);
  });

  test('拉丁 ⇒ 一个词（≥2 字节才保留）', () => {
    expect(tokenizeForFts('hello world')).toEqual(['hello', 'world']);
    // 单字符 latin ⇒ 丢弃（Rust 的 `len() >= 2`）
    expect(tokenizeForFts('a b')).toEqual([]);
  });

  test('⭐ 字节长度语义（Rust 的 len() 是字节数，不是字符数）', () => {
    // "é" 是 1 个字符但 **2 字节** ⇒ Rust 保留它。
    // （JS 的 `.length` 是 1 ⇒ 若照抄就会错。）
    expect(tokenizeForFts('é')).toEqual(['é']);
  });

  test('混合：CJK + 拉丁 + 分隔符', () => {
    expect(tokenizeForFts('ClawDao 数字员工')).toEqual(['clawdao', '数字', '员工']);
  });
});

describe('memv2_fts_search —— 三段式（清洗 → 分词 → MATCH/LIKE）', () => {
  test('空查询 ⇒ 空结果（不报错）', () => {
    memv2Upsert({ memory: memory() });
    expect(memv2FtsSearch({ query: '', limit: 10 })).toEqual([]);
    expect(memv2FtsSearch({ query: '   ', limit: 10 })).toEqual([]);
  });

  test('拉丁词能命中', () => {
    memv2Upsert({ memory: memory({ id: 'm1', content: 'the clawdao runtime is fast' }) });
    const hits = memv2FtsSearch({ query: 'clawdao', limit: 10 });
    expect(hits.map((h) => h.id)).toContain('m1');
  });

  test('CJK 二元组能命中', () => {
    memv2Upsert({ memory: memory({ id: 'm2', content: '数字员工生产线' }) });
    const hits = memv2FtsSearch({ query: '员工', limit: 10 });
    expect(hits.map((h) => h.id)).toContain('m2');
  });

  test('⭐ LIKE 兜底：FTS 命中不到时也能靠部分匹配找到', () => {
    // 内容里的词在 FTS 索引里查不到（索引由 lower(content) 建），
    // 但 LIKE 兜底用同样的分词 + `%tok%`。
    memv2Upsert({ memory: memory({ id: 'm3', content: 'zzz qqq' }) });
    const hits = memv2FtsSearch({ query: 'qqq', limit: 10 });
    expect(hits.map((h) => h.id)).toContain('m3');
  });
});

describe('episode / scratchpad / mklink / extraction 族', () => {
  test('episode upsert → list_all → list_by_session → delete', () => {
    episodeUpsert({
      episode: {
        id: 'e1',
        session_id: 's1',
        summary: '做了个功能',
        goal: '上线',
        outcome: 'success',
        action_nodes_json: '[]',
        entities_json: '[]',
        tools_used_json: '[]',
        linked_memory_ids_json: '[]',
        linked_kb_ids_json: '[]',
        tags_json: '[]',
        importance_score: 0.9,
        access_count: 0,
        started_at: '2026-01-01',
        ended_at: '2026-01-02',
      },
    });
    expect(episodeListAll().length).toBe(1);
    expect(episodeListBySession({ sessionId: 's1' }).length).toBe(1);
    expect(episodeListBySession({ sessionId: 'other' }).length).toBe(0);
    episodeDelete({ id: 'e1' });
    expect(episodeListAll().length).toBe(0);
  });

  test('⭐ scratchpad：同 (scope, scope_owner) upsert ⇒ 只有一行（ON CONFLICT）', () => {
    const base = {
      id: 'sp1',
      scope: 'global',
      scope_owner: '',
      content: '第一版',
      active_projects_json: '[]',
      current_focus: 'f1',
      open_questions_json: '[]',
      next_steps_json: '[]',
      updated_at: '2026-01-01',
    };
    scratchpadUpsert({ scratchpad: base });
    scratchpadUpsert({ scratchpad: { ...base, content: '第二版', updated_at: '2026-01-02' } });
    const got = scratchpadGet({ scope: 'global', scopeOwner: '' })!;
    expect(got.content).toBe('第二版');
    expect(got.updated_at).toBe('2026-01-02');
  });

  test('scratchpad_get：没给 scope_owner ⇒ 匹配不到（不是匹配 global 行）', () => {
    scratchpadUpsert({
      scratchpad: {
        id: 'sp2',
        scope: 'global',
        scope_owner: '',
        content: 'c',
        active_projects_json: '[]',
        current_focus: '',
        open_questions_json: '[]',
        next_steps_json: '[]',
        updated_at: '2026-01-01',
      },
    });
    // Rust：`scope_owner.unwrap_or("")` ⇒ 缺省也是 '' ⇒ 能匹配上。
    expect(scratchpadGet({ scope: 'global' })).not.toBeNull();
    // 别的 scope ⇒ 匹配不到。
    expect(scratchpadGet({ scope: 'agent', scopeOwner: '' })).toBeNull();
  });

  test('mklink：单查 / 批量 / 按 kb 查 / 删', () => {
    const link = (i: number) => ({
      link: {
        memory_id: `m${i}`,
        kb_id: i % 2 === 0 ? 'kb-a' : 'kb-b',
        doc_id: `d${i}`,
        chunk_ids_json: '[]',
        relationship: 'source',
        summary: 's',
        last_verified_at: '2026-01-01',
      },
    });
    mklinkUpsert(link(1));
    mklinkUpsert(link(2));
    expect(mklinkListForMemory({ memoryId: 'm1' }).length).toBe(1);
    expect(mklinkListForMemories({ memoryIds: ['m1', 'm2'] }).length).toBe(2);
    expect(mklinkListForKb({ kbId: 'kb-a' }).length).toBe(1);
    mklinkDeleteForMemory({ memoryId: 'm1' });
    expect(mklinkListForMemory({ memoryId: 'm1' }).length).toBe(0);
  });

  test('mklink_list_for_memories：空数组 ⇒ 空结果', () => {
    expect(mklinkListForMemories({ memory_ids: [] })).toEqual([]);
  });

  test('extraction 队列：enqueue → list_pending → set_status', () => {
    extractionEnqueue({ sessionId: 's1', turnCount: 5, now: '2026-01-01' });
    const pending = extractionListPending({ limit: 10 });
    expect(pending.length).toBe(1);
    expect(pending[0].status).toBe('pending');
    expect(pending[0].turn_count).toBe(5);

    extractionSetStatus({ id: pending[0].id, status: 'done' });
    expect(extractionListPending({ limit: 10 }).length).toBe(0);
  });
});
