/**
 * plan 076 W3 —— **遥测 + 数据导出/导入** 5 条命令的守卫。
 *
 * 迁自 Rust `apps/desktop/src-tauri/src/commands/system.rs`：
 * `record_telemetry` / `get_telemetry` / `get_telemetry_stats` /
 * `export_data` / `import_data`。
 *
 * ## 它守什么
 *
 * 1. ⭐ **字段名 = Rust 的 serde 名（snake_case）** ——
 *    `TelemetryRecord` 与 `ClawDaoDataExport` 在 Rust 侧**没有**
 *    `#[serde(rename_all = "camelCase")]` ⇒ 线上就是 snake_case。
 *    这条一旦漂移 ⇒ 前端读不到字段 ⇒ **静默**空值（无任何报错）。
 * 2. ⭐ **导入的严格性照搬 serde** —— 缺必填字段 ⇒ `missing field`
 *    ⇒ 且**一行都不写**（serde 是「先整体反序列化、再执行命令体」）。
 * 3. ⭐ **Rust 的两处「反直觉」行为照搬**（不是笔误）：
 *    - `agents` 的 INSERT **不含** `installed_at` ⇒ 导入后该列取 DB 默认值；
 *    - `logs` / `telemetry` 用**普通 INSERT** ⇒ 同 id 已在库里会撞 UNIQUE 约束。
 *
 * 测试用**临时目录**当 app data dir ⇒ 不碰用户真实数据 ✓
 * （`CLAWDAO_APP_DATA_DIR` 是 sidecar 专用的测试隔离开关）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  recordTelemetry,
  getTelemetry,
  getTelemetryStats,
  exportData,
  importData,
} from '../commands/telemetry-data';
import {
  dbSaveAgent,
  dbSaveInstance,
  dbAddLog,
  dbAddMemory,
  dbClearTelemetry,
  dbClearLogs,
  dbClearInstances,
  dbClearMemories,
  dbDeleteAgent,
} from '../commands/db';
import {
  memv2Upsert,
  memv2ClearAll,
  episodeUpsert,
  scratchpadUpsert,
  mklinkUpsert,
} from '../commands/memory';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-telemetry-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  // ⭐ 只删 `mkdtemp` 出来的**临时目录**（`os.tmpdir()` 下），不碰仓库里任何文件。
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/** Rust `TelemetryRecord` 的**线上**形状（snake_case）。 */
function wireRecord(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'tel-1',
    event_type: 'agent:execute',
    entity_id: 'emp-1',
    entity_type: 'employee',
    success: true,
    duration_ms: 120,
    error: null,
    metadata_json: '{}',
    created_at: new Date().toISOString(),
    ...over,
  };
}

/** 一条 agent（Rust `AgentRecord` 的线上形状）。 */
function agentRecord(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'agent-1',
    agent_type: 'employee',
    name: 'alice',
    display_name: 'Alice',
    description: '测试员工',
    version: '1.0.0',
    author: 'tester',
    tags: '[]',
    installed_at: '2026-01-01 00:00:00',
    ...over,
  };
}

/* ------------------------------------------------------------ 遥测 3 条 */

describe('遥测 3 条 —— 契约与 Rust 对齐', () => {
  test('record → get 往返（**线上是 snake_case**）', () => {
    recordTelemetry({ record: wireRecord() });

    const rows = getTelemetry({ eventType: null, limit: 10 });
    expect(rows.length).toBe(1);
    // ⭐ 字段名是 Rust 的 serde 名（snake_case），不是 camelCase。
    expect(rows[0].event_type).toBe('agent:execute');
    expect(rows[0].entity_id).toBe('emp-1');
    expect(rows[0].entity_type).toBe('employee');
    expect(rows[0].success).toBe(true);
    expect(rows[0].duration_ms).toBe(120);
    expect(rows[0].error).toBeNull();
    expect(rows[0].metadata_json).toBe('{}');
    expect(Object.keys(rows[0]).sort()).toEqual(
      [
        'created_at',
        'duration_ms',
        'entity_id',
        'entity_type',
        'error',
        'event_type',
        'id',
        'metadata_json',
        'success',
      ].sort(),
    );
  });

  test('eventType 过滤 + limit + created_at DESC 排序', () => {
    recordTelemetry({ record: wireRecord({ id: 'a', created_at: '2026-01-01T00:00:00.000Z' }) });
    recordTelemetry({ record: wireRecord({ id: 'b', created_at: '2026-02-01T00:00:00.000Z' }) });
    recordTelemetry({ record: wireRecord({ id: 'c', event_type: 'other' }) });

    expect(getTelemetry({ eventType: null, limit: 10 }).map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(getTelemetry({ eventType: 'agent:execute', limit: 10 }).map((r) => r.id)).toEqual(['b', 'a']);
    expect(getTelemetry({ eventType: 'agent:execute', limit: 1 }).map((r) => r.id)).toEqual(['b']);
    expect(getTelemetry({ eventType: 'nope', limit: 10 }).length).toBe(0);
  });

  test('stats：总数 / 成功数 / 平均耗时（窗口外的不算）', () => {
    const now = new Date().toISOString();
    recordTelemetry({ record: wireRecord({ id: 's1', duration_ms: 100, success: true, created_at: now }) });
    recordTelemetry({ record: wireRecord({ id: 's2', duration_ms: 300, success: false, created_at: now }) });
    // 窗口外（一年前）
    recordTelemetry({
      record: wireRecord({ id: 'old', duration_ms: 999, success: true, created_at: '2020-01-01T00:00:00.000Z' }),
    });

    const [total, successCount, avg] = getTelemetryStats({
      eventType: 'agent:execute',
      windowHours: 24,
    });
    expect(total).toBe(2);
    expect(successCount).toBe(1);
    expect(avg).toBe(200);
  });

  test('stats：窗口内一行都没有 ⇒ [0, 0, null]（Rust 是解码失败 ⇒ 前端兜底成 0）', () => {
    const [total, successCount, avg] = getTelemetryStats({
      eventType: 'agent:execute',
      windowHours: 24,
    });
    expect(total).toBe(0);
    expect(successCount).toBe(0);
    expect(avg).toBeNull();
  });

  test('重复 id ⇒ 撞 UNIQUE 约束（Rust 用的是**普通 INSERT**，不是 OR REPLACE）', () => {
    recordTelemetry({ record: wireRecord({ id: 'dup' }) });
    expect(() => recordTelemetry({ record: wireRecord({ id: 'dup' }) })).toThrow();
  });

  test('camelCase 的字段名会被拒（serde 报 missing field ⇒ 线上只能是 snake_case）', () => {
    expect(() =>
      recordTelemetry({
        record: {
          id: 'x',
          eventType: 'agent:execute', // ❌ camelCase
          entityId: 'e',
          entityType: 'employee',
          success: true,
          durationMs: 1,
          error: null,
          metadataJson: '{}',
          createdAt: new Date().toISOString(),
        },
      }),
    ).toThrow('missing field `event_type`');
  });
});

/* -------------------------------------------------------- 导出 / 导入 */

describe('export / import —— 快照往返', () => {
  /** 铺一份覆盖 9 张表的数据。 */
  function seedAll(): void {
    dbSaveAgent({ agent: agentRecord() });
    dbSaveInstance({
      instance: {
        id: 'inst-1',
        agent_id: 'agent-1',
        status: 'running',
        pid: 123,
        port: 8080,
        started_at: '2026-01-01 00:00:00',
        stopped_at: null,
        config_json: '{}',
      },
    });
    dbAddLog({
      log: {
        id: 'log-1',
        instance_id: 'inst-1',
        log_type: 'stdout',
        content: 'hello',
        created_at: '2026-01-01 00:00:01',
      },
    });
    dbAddMemory({
      memory: {
        id: 'mem-1',
        content: '旧记忆',
        embedding_json: null,
        metadata_json: '{}',
        created_at: '2026-01-01 00:00:02',
      },
    });
    memv2Upsert({
      memory: {
        id: 'm2-1',
        mem_type: 'fact',
        priority: 'medium',
        scope: 'global',
        scope_owner: null,
        content: '语义记忆',
        subject: 's',
        predicate: 'p',
        tags_json: '[]',
        source: 'extraction',
        kb_source_ids_json: '[]',
        kb_source_summaries_json: '[]',
        importance_score: 0.5,
        confidence: 0.7,
        access_count: 0,
        last_accessed_at: null,
        created_at: '2026-01-01 00:00:03',
        updated_at: '2026-01-01 00:00:03',
        expires_at: null,
        superseded_by: null,
        promoted_at: null,
      },
    });
    episodeUpsert({
      episode: {
        id: 'ep-1',
        session_id: 'sess-1',
        summary: '摘要',
        goal: '目标',
        outcome: 'success',
        action_nodes_json: '[]',
        entities_json: '[]',
        tools_used_json: '[]',
        linked_memory_ids_json: '[]',
        linked_kb_ids_json: '[]',
        tags_json: '[]',
        importance_score: 0.5,
        access_count: 0,
        started_at: '2026-01-01 00:00:04',
        ended_at: '2026-01-01 00:05:00',
      },
    });
    scratchpadUpsert({
      scratchpad: {
        id: 'sp-1',
        scope: 'global',
        scope_owner: null,
        content: '草稿',
        active_projects_json: '[]',
        current_focus: '',
        open_questions_json: '[]',
        next_steps_json: '[]',
        updated_at: '2026-01-01 00:00:05',
      },
    });
    mklinkUpsert({
      link: {
        memory_id: 'm2-1',
        kb_id: 'kb-1',
        doc_id: 'doc-1',
        chunk_ids_json: '[]',
        relationship: 'source',
        summary: '',
        last_verified_at: '2026-01-01 00:00:06',
      },
    });
    recordTelemetry({ record: wireRecord() });
  }

  /**
   * 清空 agent 及其下游（外键顺序：logs ⇒ instances ⇒ agents）。
   *
   * ⭐ Rust 的 `insert_log` / `insert_telemetry` 用的是**普通 INSERT**
   *   ⇒ 导入**不是幂等**的 ⇒ 同一份快照导两次会撞 UNIQUE 约束
   *   （Rust 的注释「import stays append-only and idempotent」只对 v2 集合成立）。
   * ⇒ 往返测试必须先清空。
   */
  function clearAll(): void {
    dbClearLogs();
    dbClearInstances();
    dbDeleteAgent({ id: 'agent-1' });
    dbClearMemories();
    dbClearTelemetry();
    memv2ClearAll();
  }

  test('export_data：版本 / 时间戳 / 9 张表都在', () => {
    seedAll();
    const snap = exportData();

    expect(snap.version).toBe('1.1');
    // ⭐ chrono `to_rfc3339()` 的形状：9 位纳秒 + `+00:00`。
    expect(snap.exported_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}\+00:00$/);
    expect(Object.keys(snap).sort()).toEqual(
      [
        'agents',
        'episodes_v2',
        'exported_at',
        'instances',
        'logs',
        'memories',
        'memories_v2',
        'memory_kb_links',
        'scratchpad_v2',
        'telemetry',
        'version',
      ].sort(),
    );
    expect(snap.agents.length).toBe(1);
    expect(snap.instances.length).toBe(1);
    expect(snap.logs.length).toBe(1);
    expect(snap.memories.length).toBe(1);
    expect(snap.telemetry.length).toBe(1);
    expect(snap.memories_v2.length).toBe(1);
    expect(snap.episodes_v2.length).toBe(1);
    expect(snap.scratchpad_v2.length).toBe(1);
    expect(snap.memory_kb_links.length).toBe(1);
  });

  test('export → 清空 → import → export：数据原样回来', () => {
    seedAll();
    const before = exportData();

    // 清空全部（外键顺序：logs ⇒ instances ⇒ agents）
    dbClearTelemetry();
    clearAll();
    expect(exportData().telemetry.length).toBe(0);

    importData({ data: before });

    const after = exportData();
    expect(after.telemetry).toEqual(before.telemetry);
    expect(after.logs).toEqual(before.logs);
    expect(after.memories).toEqual(before.memories);
    expect(after.memories_v2).toEqual(before.memories_v2);
    expect(after.episodes_v2).toEqual(before.episodes_v2);
    expect(after.scratchpad_v2).toEqual(before.scratchpad_v2);
    expect(after.memory_kb_links).toEqual(before.memory_kb_links);
    expect(after.agents.map((a) => a.id)).toEqual(['agent-1']);
    expect(after.instances.map((i) => i.id)).toEqual(['inst-1']);
  });

  test('⭐ Rust 的怪癖照搬：`agents.installed_at` **不恢复**（INSERT 里没这一列）', () => {
    seedAll();
    // 造一个**可辨认**的 installed_at（默认是 CURRENT_TIMESTAMP，不好断言）
    getMainDb()
      .prepare('UPDATE agents SET installed_at = ? WHERE id = ?')
      .run('2020-01-01 00:00:00', 'agent-1');

    const before = exportData();
    expect(before.agents[0].installed_at).toBe('2020-01-01 00:00:00');

    clearAll();
    importData({ data: before });
    // ⭐ Rust 的 `insert_agent` 不写 `installed_at` ⇒ 导入后取 DB 默认值。
    const after = exportData();
    expect(after.agents[0].id).toBe('agent-1');
    expect(after.agents[0].installed_at).not.toBe('2020-01-01 00:00:00');
  });

  test('缺必填字段 ⇒ `missing field` 且**一行都不写**（serde 先整体反序列化）', () => {
    seedAll();
    const before = exportData();
    const { version, ...withoutVersion } = before;

    expect(() => importData({ data: withoutVersion })).toThrow('missing field `version`');
    // 校验失败 ⇒ 什么都没写进去（遥测仍是原来那 1 条）
    expect(getTelemetry({ eventType: null, limit: 10 }).length).toBe(1);
  });

  test('`#[serde(default)]` 的 4 个 v2 集合缺失 ⇒ 按空数组处理（老备份仍可导）', () => {
    seedAll();
    const before = exportData();
    const { memories_v2, episodes_v2, scratchpad_v2, memory_kb_links, ...legacy } = before;

    clearAll();
    expect(() => importData({ data: legacy })).not.toThrow();

    const after = exportData();
    // ⭐ 快照里没有这 4 个集合 ⇒ 导入**不写**它们 ⇒ 库里仍然是空的。
    expect(after.memories_v2.length).toBe(0);
    expect(after.episodes_v2.length).toBe(0);
    expect(after.scratchpad_v2.length).toBe(0);
    expect(after.memory_kb_links.length).toBe(0);
    // 而 v1.0 快照里有的那几张表**照常导回**。
    expect(after.telemetry.length).toBe(1);
    expect(after.logs.length).toBe(1);
    expect(after.agents.length).toBe(1);
  });
});
