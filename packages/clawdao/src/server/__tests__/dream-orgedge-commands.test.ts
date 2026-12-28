/**
 * plan 076 W3 —— **梦境族**（dream_*）与**组织关系族**（org_edge_*）的守卫。
 *
 * ⭐ 两个容易做错的点：
 * 1. `dream_run_latest`（**含** skipped）与 `dream_run_latest_executed`
 *    （**排除** skipped）是**两条不同的语义** ⇒ 不能合并。
 * 2. `org_edge_*` 的字段是 **camelCase**，而 `dream_*` 是 **snake_case**
 *    （Rust 侧 record 的 serde 属性不同）⇒ 同批迁的族，命名风格却不一样。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  dreamInsertRecallEvent,
  dreamRecallStats,
  dreamRunInsert,
  dreamRunUpdate,
  dreamRunGet,
  dreamRunLatest,
  dreamRunLatestExecuted,
} from '../commands/dream';
import {
  orgEdgeCreate,
  orgEdgeList,
  orgEdgeGet,
  orgEdgeUpdate,
  orgEdgeDelete,
} from '../commands/org-edge';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-dream-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('dream 族 —— recall 事件', () => {
  test('insert 返回自增 id', () => {
    const id1 = dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h1',
      queryText: 'q1',
      score: 0.9,
      source: 'im',
      now: '2026-01-01',
    });
    const id2 = dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h1',
      queryText: 'q1',
      score: 0.5,
      source: 'chat',
      now: '2026-01-02',
    });
    expect(id2).toBeGreaterThan(id1);
  });

  test('⭐ recall_stats：计数 / 去重 / im 计数 / 时间窗', () => {
    dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h1',
      queryText: 'q',
      score: 1,
      source: 'im',
      now: '2026-01-01',
    });
    dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h1',
      queryText: 'q',
      score: 1,
      source: 'im',
      now: '2026-01-02',
    });
    dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h2',
      queryText: 'q2',
      score: 1,
      source: 'chat',
      now: '2026-01-03',
    });
    dreamInsertRecallEvent({
      memoryId: 'm2',
      queryHash: 'h3',
      queryText: 'q3',
      score: 1,
      source: 'chat',
      now: '2026-01-04',
    });

    const all = dreamRecallStats({});
    expect(all.length).toBe(2);
    const m1 = all.find((s) => s.memory_id === 'm1')!;
    expect(m1.recall_count).toBe(3);
    expect(m1.unique_query_count).toBe(2); // h1 / h2
    expect(m1.im_recall_count).toBe(2);
    expect(m1.last_recalled_at).toBe('2026-01-03');

    // ⭐ since 是**严格大于** ⇒ 恰好等于 01-02 的那条**不算**在内
    const windowed = dreamRecallStats({ since: '2026-01-02' });
    const w1 = windowed.find((s) => s.memory_id === 'm1')!;
    expect(w1.recall_count).toBe(1); // 只有 01-03
  });

  test('⭐ 字段名是 snake_case', () => {
    dreamInsertRecallEvent({
      memoryId: 'm1',
      queryHash: 'h1',
      queryText: 'q',
      score: 1,
      source: 'im',
      now: '2026-01-01',
    });
    const s = dreamRecallStats({})[0];
    expect(s).toHaveProperty('memory_id');
    expect(s).toHaveProperty('recall_count');
    expect(s).toHaveProperty('unique_query_count');
    expect(s).toHaveProperty('im_recall_count');
    expect(s).not.toHaveProperty('memoryId');
  });
});

describe('dream 族 —— dream_runs', () => {
  const run = (over: Record<string, unknown> = {}) => ({
    id: 'r1',
    started_at: '2026-01-01',
    finished_at: null,
    phase: 'light',
    status: 'running',
    signals_json: '{}',
    preimage_json: null,
    error: null,
    ...over,
  });

  test('insert → get → update', () => {
    dreamRunInsert({ run: run() });
    const got = dreamRunGet({ id: 'r1' })!;
    expect(got.phase).toBe('light');
    expect(got.status).toBe('running');
    expect(got.finished_at).toBeNull();

    dreamRunUpdate({
      run: run({ status: 'success', phase: 'rem', finished_at: '2026-01-02', signals_json: '{"a":1}' }),
    });
    const updated = dreamRunGet({ id: 'r1' })!;
    expect(updated.status).toBe('success');
    expect(updated.phase).toBe('rem');
    expect(updated.signals_json).toBe('{"a":1}');
    // started_at **不变**（update 不动它）
    expect(updated.started_at).toBe('2026-01-01');
  });

  test('⭐ latest（含 skipped）与 latest_executed（排除 skipped）是两条语义', () => {
    dreamRunInsert({ run: run({ id: 'r-skipped', status: 'skipped', started_at: '2026-01-05' }) });
    dreamRunInsert({ run: run({ id: 'r-ran', status: 'success', started_at: '2026-01-01' }) });

    // latest：最近的一条（哪怕是 skipped）
    expect(dreamRunLatest()!.id).toBe('r-skipped');
    // latest_executed：最近一条**真正执行过**的
    expect(dreamRunLatestExecuted()!.id).toBe('r-ran');
  });

  test('get 不存在的 ⇒ null', () => {
    expect(dreamRunGet({ id: 'nope' })).toBeNull();
  });
});

describe('org_edge 族 —— ⭐ camelCase + metadata 是 JSON 值', () => {
  test('create → list → get → update → delete', () => {
    const created = orgEdgeCreate({
      input: {
        orgId: 'org1',
        sourceEmployeeId: 'e1',
        targetEmployeeId: 'e2',
        edgeType: 'reports_to',
        label: '汇报线',
        metadata: { weight: 1 },
      },
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    // ⭐ camelCase（权威来源：packages/shared-types/src/v2/org.types.ts）
    expect(created).toHaveProperty('orgId');
    expect(created).toHaveProperty('sourceEmployeeId');
    expect(created).toHaveProperty('targetEmployeeId');
    expect(created).toHaveProperty('edgeType');
    expect(created).toHaveProperty('createdAt');
    expect(created).not.toHaveProperty('org_id');
    expect(created).not.toHaveProperty('edge_type');
    expect(created).not.toHaveProperty('created_at');
    // ⭐ metadata 在接口上是 JSON 值
    expect(created.metadata).toEqual({ weight: 1 });

    expect(orgEdgeList({ orgId: 'org1' }).length).toBe(1);
    expect(orgEdgeGet({ id: created.id }).label).toBe('汇报线');

    const updated = orgEdgeUpdate({
      input: { id: created.id, edgeType: 'peers', label: '平级' },
    });
    expect(updated.edgeType).toBe('peers');
    // ⭐ 没给的字段保留旧值
    expect(updated.label).toBe('平级');
    expect(updated.metadata).toEqual({ weight: 1 });
    expect(updated.createdAt).toBe(created.createdAt);

    orgEdgeDelete({ id: created.id });
    expect(orgEdgeList({ orgId: 'org1' }).length).toBe(0);
  });

  test('get / update 不存在的 ⇒ 报错（OrgEdge not found）', () => {
    expect(() => orgEdgeGet({ id: 'nope' })).toThrow('OrgEdge not found');
    expect(() => orgEdgeUpdate({ input: { id: 'nope' } })).toThrow('OrgEdge not found');
  });

  test('⭐ metadata 为空串 ⇒ 接口上是 null', () => {
    const created = orgEdgeCreate({
      input: {
        orgId: 'org1',
        source_employee_id: 'e1',
        target_employee_id: 'e2',
        edgeType: 'x',
        metadata: null,
      },
    });
    expect(created.metadata).toBeNull();
  });
});
