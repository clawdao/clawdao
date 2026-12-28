/**
 * plan 076 W3 —— **db 族**的守卫（8 张表 / 33 条命令）。
 *
 * ⭐ 它守的是三件「看起来像小事、错了就静默」的事：
 *
 * 1. ⭐⭐ **同一族里字段命名混用**：
 *    agents / instances / logs / memories / telemetry / real_avatar_models
 *    是 **snake_case**，而 voice_entries / tts_history 是 **camelCase**
 *    （Rust 侧带 `rename_all = "camelCase"`）。
 * 2. ⭐ **INTEGER(0/1) ⇒ bool**（`success` / `cross_lingual`）——
 *    Rust 的 `bool` 序列化出来是 `true/false`，不是 `0/1`。
 * 3. ⭐ `db_save_instance` 会**先占一个 agent**（外键约束）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  dbSaveAgent,
  dbListAgents,
  dbDeleteAgent,
  dbSaveInstance,
  dbListInstances,
  dbClearInstances,
  dbAddLog,
  dbGetLogs,
  dbListAllLogs,
  dbClearLogs,
  dbAddMemory,
  dbSearchMemories,
  dbListAllMemories,
  dbClearMemories,
  dbListAllTelemetry,
  dbClearTelemetry,
  dbSaveRealAvatarModel,
  dbListRealAvatarModels,
  dbGetRealAvatarModel,
  dbDeleteRealAvatarModel,
  dbSaveVoiceEntry,
  dbUpdateVoiceEntry,
  dbGetVoiceEntry,
  dbListVoiceEntries,
  dbDeleteVoiceEntry,
  dbSearchVoiceEntries,
  dbListVoiceEntriesBySource,
  dbSaveTtsHistory,
  dbUpdateTtsHistory,
  dbGetTtsHistory,
  dbListTtsHistory,
  dbDeleteTtsHistory,
  dbSearchTtsHistory,
} from '../commands/db';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-db-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('agents / instances', () => {
  test('agent CRUD', () => {
    dbSaveAgent({
      agent: {
        id: 'a1',
        agent_type: 'runtime',
        name: 'n',
        display_name: 'd',
        description: 'x',
        version: '1',
        author: 'me',
        tags: '[]',
        installed_at: '2026-01-01',
      },
    });
    expect(dbListAgents().length).toBe(1);
    dbDeleteAgent({ id: 'a1' });
    expect(dbListAgents().length).toBe(0);
  });

  test('⭐ agent 字段是 snake_case', () => {
    dbSaveAgent({
      agent: {
        id: 'a1',
        agent_type: 'runtime',
        name: 'n',
        display_name: 'd',
        description: 'x',
        version: '1',
        author: 'me',
        tags: '[]',
        installed_at: '2026-01-01',
      },
    });
    const a = dbListAgents()[0];
    expect(a).toHaveProperty('agent_type');
    expect(a).toHaveProperty('display_name');
    expect(a).toHaveProperty('installed_at');
    expect(a).not.toHaveProperty('agentType');
  });

  test('⭐ save_instance 会先占一个 agent（外键约束）', () => {
    dbSaveInstance({
      instance: {
        id: 'i1',
        agent_id: 'ghost-agent',
        status: 'running',
        pid: 123,
        port: 8080,
        started_at: '2026-01-01',
        stopped_at: null,
        config_json: '{}',
      },
    });
    expect(dbListInstances().length).toBe(1);
    // 占位 agent 也在（Rust 侧同样的行为）
    expect(dbListAgents().map((a) => a.id)).toContain('ghost-agent');
    expect(dbListInstances()[0].pid).toBe(123);
    expect(dbListInstances()[0].stopped_at).toBeNull();

    dbClearInstances();
    expect(dbListInstances().length).toBe(0);
  });
});

describe('logs / memories / telemetry', () => {
  test('log：add → get(按实例, 倒序, limit) → list_all → clear', () => {
    // ⭐ `logs.instance_id` 有外键 ⇒ 必须先有 instance（Rust 侧同样如此）。
    dbSaveInstance({
      instance: {
        id: 'i1',
        agent_id: 'a1',
        status: 'running',
        pid: 1,
        port: 1,
        started_at: '2026-01-01',
        stopped_at: null,
        config_json: '{}',
      },
    });
    // 第二个 instance（给 i2 的日志用）
    dbSaveInstance({
      instance: {
        id: 'i2',
        agent_id: 'a1',
        status: 'stopped',
        pid: 2,
        port: 2,
        started_at: '2026-01-01',
        stopped_at: '2026-01-02',
        config_json: '{}',
      },
    });
    dbAddLog({
      log: { id: 'l1', instance_id: 'i1', log_type: 'info', content: 'c1', created_at: '2026-01-01' },
    });
    dbAddLog({
      log: { id: 'l2', instance_id: 'i1', log_type: 'warn', content: 'c2', created_at: '2026-01-02' },
    });
    dbAddLog({
      log: { id: 'l3', instance_id: 'i2', log_type: 'info', content: 'c3', created_at: '2026-01-03' },
    });

    const forI1 = dbGetLogs({ instanceId: 'i1', limit: 10 });
    expect(forI1.length).toBe(2);
    expect(forI1[0].id).toBe('l2'); // created_at DESC
    expect(dbGetLogs({ instanceId: 'i1', limit: 1 }).length).toBe(1);

    expect(dbListAllLogs().length).toBe(3);
    expect(dbListAllLogs()[0].id).toBe('l1'); // list_all 是 ASC

    dbClearLogs();
    expect(dbListAllLogs().length).toBe(0);
  });

  test('memory：add → search → list_all → clear', () => {
    dbAddMemory({
      memory: {
        id: 'm1',
        content: 'ClawDao 赚钱系统',
        embedding_json: null,
        metadata_json: '{}',
        created_at: '2026-01-01',
      },
    });
    dbAddMemory({
      memory: {
        id: 'm2',
        content: '别的内容',
        embedding_json: '[1,2]',
        metadata_json: '{}',
        created_at: '2026-01-02',
      },
    });
    expect(dbSearchMemories({ query: '赚钱', limit: 10 }).map((m) => m.id)).toEqual(['m1']);
    expect(dbListAllMemories().length).toBe(2);
    // ⭐ NOT NULL 列 + 显式 NULL + `INSERT OR REPLACE` ⇒ **不报错，用默认值 '[]'**。
    //   （裸 `INSERT` 才会报 NOT NULL 约束错 —— 实测两边一致：
    //   Rust `insert_memory(None)` ⇒ 无错、库里存 "[]"。）
    expect(dbListAllMemories()[0].embedding_json).toBe('[]');
    dbClearMemories();
    expect(dbListAllMemories().length).toBe(0);
  });

  test('telemetry：list_all + clear，且 success 是 **boolean**', () => {
    getMainDb()
      .prepare(
        `INSERT INTO telemetry (id, event_type, entity_id, entity_type, success, duration_ms, error, metadata_json, created_at)
         VALUES ('t1', 'e', 'x', 'y', 1, 12, NULL, '{}', '2026-01-01')`,
      )
      .run();
    const t = dbListAllTelemetry()[0];
    expect(t.success).toBe(true); // ⭐ 不是 1
    expect(typeof t.success).toBe('boolean');
    expect(t.duration_ms).toBe(12);

    dbClearTelemetry();
    expect(dbListAllTelemetry().length).toBe(0);
  });
});

describe('real_avatar_models', () => {
  test('CRUD 全链路 + snake_case 字段', () => {
    dbSaveRealAvatarModel({
      model: {
        id: 'rm1',
        name: '形象',
        source_type: 'photo',
        source_file_path: '/a.png',
        thumbnail_path: '/t.png',
        duix_model_id: 'duix-1',
        voice_id: null,
        created_at: '2026-01-01',
        updated_at: '2026-01-01',
      },
    });
    const list = dbListRealAvatarModels();
    expect(list.length).toBe(1);
    expect(list[0]).toHaveProperty('source_file_path');
    expect(list[0]).toHaveProperty('duix_model_id');
    expect(list[0]).not.toHaveProperty('sourceFilePath');

    expect(dbGetRealAvatarModel({ modelId: 'rm1' })!.name).toBe('形象');
    expect(dbGetRealAvatarModel({ modelId: 'nope' })).toBeNull();
    dbDeleteRealAvatarModel({ modelId: 'rm1' });
    expect(dbListRealAvatarModels().length).toBe(0);
  });
});

describe('voice_entries —— ⭐ camelCase 族', () => {
  const voice = (over: Record<string, unknown> = {}) => ({
    id: 'v1',
    name: '声音',
    source: 'clone',
    filePath: '/v.wav',
    fileSize: 1024,
    duration: 1.5,
    sampleRate: 24000,
    format: 'wav',
    modelName: 'm',
    seed: 7,
    crossLingual: true,
    referenceText: 'r',
    associatedText: 'a',
    gender: 'female',
    language: 'zh',
    style: 'warm',
    tags: '[]',
    parentId: null,
    version: 1,
    usageCount: 2,
    lastUsedAt: '2026-01-02',
    notes: 'n',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    ...over,
  });

  test('save → get → list → update → delete', () => {
    dbSaveVoiceEntry({ record: voice() });
    const got = dbGetVoiceEntry({ id: 'v1' })!;
    expect(got.filePath).toBe('/v.wav');
    expect(got.sampleRate).toBe(24000);
    expect(got.crossLingual).toBe(true); // ⭐ boolean，不是 1
    expect(got.lastUsedAt).toBe('2026-01-02');
    expect(got.parentId).toBeNull();

    expect(dbListVoiceEntries().length).toBe(1);

    dbUpdateVoiceEntry({ record: voice({ name: '新名字', usageCount: 9 }) });
    const updated = dbGetVoiceEntry({ id: 'v1' })!;
    expect(updated.name).toBe('新名字');
    expect(updated.usageCount).toBe(9);

    dbDeleteVoiceEntry({ id: 'v1' });
    expect(dbListVoiceEntries().length).toBe(0);
  });

  test('⭐ 字段名是 camelCase（不是 snake_case）', () => {
    dbSaveVoiceEntry({ record: voice() });
    const v = dbListVoiceEntries()[0];
    expect(v).toHaveProperty('filePath');
    expect(v).toHaveProperty('sampleRate');
    expect(v).toHaveProperty('crossLingual');
    expect(v).toHaveProperty('createdAt');
    expect(v).not.toHaveProperty('file_path');
    expect(v).not.toHaveProperty('sample_rate');
  });

  test('search（多字段 LIKE）与按 source 过滤', () => {
    dbSaveVoiceEntry({ record: voice({ id: 'v1', name: '温柔女声' }) });
    dbSaveVoiceEntry({ record: voice({ id: 'v2', name: '低沉男声', source: 'preset' }) });
    expect(dbSearchVoiceEntries({ query: '女声' }).length).toBe(1);
    expect(dbListVoiceEntriesBySource({ source: 'preset' }).map((v) => v.id)).toEqual(['v2']);
  });
});

describe('tts_history —— ⭐ camelCase 族', () => {
  const tts = (over: Record<string, unknown> = {}) => ({
    id: 't1',
    text: '你好',
    mode: 'clone',
    modelName: 'm',
    speaker: null,
    speed: 1,
    seed: null,
    crossLingual: false,
    filePath: '/t.wav',
    fileSize: 10,
    duration: 0.5,
    sampleRate: 16000,
    format: 'wav',
    status: 'done',
    error: null,
    tags: null,
    notes: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    ...over,
  });

  test('save → get → list(limit/offset) → update → delete → search', () => {
    dbSaveTtsHistory({ record: tts() });
    dbSaveTtsHistory({ record: tts({ id: 't2', createdAt: '2026-01-02' }) });

    const got = dbGetTtsHistory({ id: 't1' })!;
    expect(got.modelName).toBe('m');
    expect(got.crossLingual).toBe(false);
    expect(got.filePath).toBe('/t.wav');

    // list：created_at DESC + LIMIT/OFFSET
    expect(dbListTtsHistory({ limit: 1, offset: 0 }).map((t) => t.id)).toEqual(['t2']);
    expect(dbListTtsHistory({ limit: 10, offset: 0 }).length).toBe(2);

    dbUpdateTtsHistory({ record: tts({ status: 'failed', error: 'boom' }) });
    expect(dbGetTtsHistory({ id: 't1' })!.error).toBe('boom');

    expect(dbSearchTtsHistory({ query: '你好' }).length).toBe(2); // 两条的 text 都是「你好」

    dbDeleteTtsHistory({ id: 't1' });
    expect(dbListTtsHistory({ limit: 10, offset: 0 }).length).toBe(1);
  });

  test('⭐ 字段名是 camelCase', () => {
    dbSaveTtsHistory({ record: tts() });
    const t = dbGetTtsHistory({ id: 't1' })!;
    expect(t).toHaveProperty('modelName');
    expect(t).toHaveProperty('crossLingual');
    expect(t).toHaveProperty('createdAt');
    expect(t).not.toHaveProperty('model_name');
    expect(t).not.toHaveProperty('cross_lingual');
  });
});
