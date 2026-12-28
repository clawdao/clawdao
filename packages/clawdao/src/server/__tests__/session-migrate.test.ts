/**
 * src/server/__tests__/session-migrate.test.ts
 *
 * v1.0.32 / plan 070 W1 —— **会话布局迁移器**的守卫。
 *
 * ## 覆盖的守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-S2 | 迁移后 JSONL header 的 `id` **必须等于**索引里的 sessionId（⇒ 与 SDK sessionId 同源） |
 * | G-S3 | 新布局下只允许 `<ownerId>/<sessionId>.jsonl`（+ `index.json`） |
 * | G-S7 | 迁移**幂等**：跑两次 ⇒ 第二次 0 变更 |
 * | G-S8 | 同一 owner 下不同会话**各自独立文件**（不混叠） |
 * | 安全 | 中途失败 ⇒ **源文件保留**（copy-then-verify-then-delete） |
 * | 索引 | 损坏的索引必须**响亮报错**（静默当空表 = 所有会话“凭空消失”） |
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applySessionMigration,
  planSessionMigration,
  rewriteHeaderSessionId,
  rollbackSessionMigration,
} from '../session-migrate';
import { readSessionIndex, writeSessionIndex, SESSION_INDEX_FILE } from '../session-index';

let dir = '';

/** 造一个 legacy 布局的会话目录。 */
function seedLegacyLayout(): void {
  // CEO：sessions/ceo/ceo-<ts>-<n>.jsonl（header.id 是 SDK 的 UUID）
  mkdirSync(join(dir, 'ceo'), { recursive: true });
  writeFileSync(
    join(dir, 'ceo', 'ceo-1792840261794-1.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: '01a16d9c-2fc1-735d-b676-1bdb943ebf82',
        timestamp: '2026-10-24T11:11:54.817Z',
        cwd: '/tmp',
      }),
      JSON.stringify({ type: 'user', id: 'm1', text: 'hello' }),
      JSON.stringify({ type: 'assistant', id: 'm2', text: 'hi' }),
      '',
    ].join('\n'),
    'utf8',
  );

  // 员工：sessions/employee:<ownerId>.jsonl
  writeFileSync(
    join(dir, 'employee:alex.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'aaaaaaaa-1111-2222-3333-444444444444',
        timestamp: '2026-10-24T10:00:00.000Z',
        cwd: '/tmp',
      }),
      JSON.stringify({ type: 'user', id: 'm1', text: 'yo' }),
      '',
    ].join('\n'),
    'utf8',
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-migrate-'));
  seedLegacyLayout();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('G-S2 / G-S3 / G-S8 — 迁移后的布局与身份', () => {
  test('⭐ 迁移后 header.id 必须等于索引里的 sessionId（⇒ 与 SDK sessionId 同源）', () => {
    const report = applySessionMigration(dir);
    expect(report.failed).toBe(0);
    expect(report.migrated).toBe(2);

    const index = readSessionIndex(dir);
    expect(Object.keys(index).length).toBe(2);

    for (const entry of Object.values(index)) {
      const file = join(dir, entry.file);
      expect(existsSync(file), `目标文件缺失：${file}`).toBe(true);
      const header = JSON.parse(readFileSync(file, 'utf8').split('\n')[0]) as { id: string };
      expect(
        header.id,
        `header.id（${header.id}）必须等于索引里的 sessionId（${entry.sessionId}）` +
          `⇒ 否则「ClawDao 的会话 id」与「SDK 的 sessionId」会是两个东西（fix-27 同族事故）`,
      ).toBe(entry.sessionId);
    }
  });

  test('⭐ 新布局下只允许 <ownerId>/<sessionId>.jsonl（旧的扁平文件必须消失）', () => {
    applySessionMigration(dir);
    const index = readSessionIndex(dir);

    // ① 旧的扁平文件没了
    expect(existsSync(join(dir, 'employee:alex.jsonl'))).toBe(false);
    // ② CEO 目录里只剩新命名的文件
    const ceoFiles = Array.from(
      new Bun.Glob('ceo/*.jsonl').scanSync({ cwd: dir, absolute: false }),
    ).sort();
    const ceoEntry = Object.values(index).find((e) => e.role === 'ceo');
    expect(ceoFiles).toEqual([`ceo/${ceoEntry!.sessionId}.jsonl`]);
    // ③ 索引在位
    expect(existsSync(join(dir, SESSION_INDEX_FILE))).toBe(true);
  });

  test('⭐ sessionId 一律 uuid v4（旧 stem 记进 legacyId 供追溯）', () => {
    applySessionMigration(dir);
    const index = readSessionIndex(dir);
    const ceo = Object.values(index).find((e) => e.role === 'ceo')!;
    const emp = Object.values(index).find((e) => e.role === 'employee')!;

    // ⭐ 一律 uuid ⇒ 迁移永远是「搬到新路径」⇒ copy-then-verify-then-delete 成立。
    expect(ceo.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(ceo.ownerId).toBe('ceo');
    expect(ceo.legacyId).toBe('ceo-1792840261794-1');
    expect(ceo.legacyKey).toBe('clawdao:ceo:ceo-1792840261794-1');

    expect(emp.ownerId).toBe('alex');
    expect(emp.sessionId).not.toBe('alex');
    expect(emp.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(emp.legacyKey).toBe('clawdao:employee:alex');
  });

  test('⭐ 同一 owner 下不同会话各自独立文件（数据不混叠）', () => {
    // 再塞一个 CEO 会话 ⇒ 迁移后必须是两个独立文件
    writeFileSync(
      join(dir, 'ceo', 'ceo-1792840261794-2.jsonl'),
      [
        JSON.stringify({ type: 'session', version: 3, id: 'bbbbbbbb-1111-2222-3333-444444444444' }),
        JSON.stringify({ type: 'user', id: 'm1', text: 'second' }),
        '',
      ].join('\n'),
      'utf8',
    );
    applySessionMigration(dir);
    const index = readSessionIndex(dir);
    const ceoEntries = Object.values(index).filter((e) => e.role === 'ceo');
    expect(ceoEntries.length).toBe(2);
    const files = ceoEntries.map((e) => e.file);
    expect(new Set(files).size).toBe(2);
    // 两个文件内容互不相同（没有把历史混进同一个文件）
    const contents = ceoEntries.map((e) => readFileSync(join(dir, e.file), 'utf8'));
    expect(contents[0]).not.toBe(contents[1]);
  });

  test('⭐ 历史内容必须一条不少地搬过去（条目数一致）', () => {
    const before = readFileSync(join(dir, 'ceo', 'ceo-1792840261794-1.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.trim()).length;
    applySessionMigration(dir);
    const index = readSessionIndex(dir);
    const entry = Object.values(index).find((e) => e.role === 'ceo')!;
    const after = readFileSync(join(dir, entry.file), 'utf8')
      .split('\n')
      .filter((l) => l.trim()).length;
    expect(after).toBe(before);
  });
});

describe('G-S7 — 迁移必须幂等', () => {
  test('⭐ 跑两次 ⇒ 第二次 0 变更', () => {
    const first = applySessionMigration(dir);
    expect(first.migrated).toBe(2);

    // ⭐ 第二次：源文件已在第一次被删（copy-verify-delete 的最后一步）⇒
    //   **连候选都不是了** ⇒ 0 迁移 / 0 冲突 / 0 失败。
    const second = applySessionMigration(dir);
    expect(second.migrated).toBe(0);
    expect(second.conflicts).toBe(0);
    expect(second.failed).toBe(0);
    expect(second.items.length, '第二次不应再有候选').toBe(0);
  });

  test('⭐ 幂等后索引与文件都不再变', () => {
    applySessionMigration(dir);
    const indexBefore = readFileSync(join(dir, SESSION_INDEX_FILE), 'utf8');
    applySessionMigration(dir);
    expect(readFileSync(join(dir, SESSION_INDEX_FILE), 'utf8')).toBe(indexBefore);
  });

  test('⭐ plan（只算不动）在迁移后不再有待迁项', () => {
    applySessionMigration(dir);
    const plan = planSessionMigration(dir);
    expect(plan.length).toBe(0);
  });
});

describe('安全 — copy-then-verify-then-delete', () => {
  test('⭐ dry-run 不碰任何文件', () => {
    const before = readdirSafe(dir);
    const report = applySessionMigration(dir, { dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.migrated).toBe(0);
    expect(readdirSafe(dir)).toEqual(before);
    // 索引也不该被写出来
    expect(existsSync(join(dir, SESSION_INDEX_FILE))).toBe(false);
  });

  test('⭐ 自检不过 ⇒ 源文件保留（不删）', () => {
    // 造一个「改写 header 会失败」的文件：首行不是合法 JSON
    writeFileSync(
      join(dir, 'employee:broken.jsonl'),
      ['not json at all', JSON.stringify({ type: 'user', id: 'x' }), ''].join('\n'),
      'utf8',
    );
    const report = applySessionMigration(dir);
    expect(report.failed).toBe(1);
    expect(report.errors[0]).toContain('源文件保留');
    // ⭐ 源文件还在
    expect(existsSync(join(dir, 'employee:broken.jsonl'))).toBe(true);
    // ⭐ 半成品不在目标位置
    const index = readSessionIndex(dir);
    for (const entry of Object.values(index)) {
      if (entry.ownerId === 'broken') {
        expect(existsSync(join(dir, entry.file))).toBe(false);
      }
    }
  });

  test('⭐ 回滚能把会话搬回 legacy 布局', () => {
    applySessionMigration(dir);
    const rollback = rollbackSessionMigration(dir);
    expect(rollback.migrated).toBe(2);
    // ⭐⭐ CL-3 —— 回滚目标同样走便携化映射（`:` → `%3A`，Windows 才能落盘）。
    //   老名字仍在磁盘上时由 `legacySessionFileCandidates()` 双读兜住。
    expect(existsSync(join(dir, 'employee%3Aalex.jsonl'))).toBe(true);
    expect(existsSync(join(dir, 'ceo', 'ceo-1792840261794-1.jsonl'))).toBe(true);
  });
});

describe('索引 — 损坏必须响亮报错', () => {
  test('⭐ 索引是半截 JSON ⇒ 抛错（静默当空表 = 所有会话凭空消失）', () => {
    writeFileSync(join(dir, SESSION_INDEX_FILE), '{ "abc": ', 'utf8');
    expect(() => readSessionIndex(dir)).toThrow(/索引损坏/);
  });

  test('⭐ 索引不存在 ⇒ 返回空表（首次启动不算错）', () => {
    expect(readSessionIndex(dir)).toEqual({});
  });

  test('⭐ 索引写入是原子的（不留半截文件）', () => {
    writeSessionIndex(dir, {
      s1: {
        sessionId: 's1',
        ownerId: 'ceo',
        role: 'ceo',
        file: 'ceo/s1.jsonl',
      },
    });
    expect(readSessionIndex(dir).s1.ownerId).toBe('ceo');
    // 不留临时文件
    const leftovers = readdirSafe(dir).filter((f) => f.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });
});

describe('header 改写', () => {
  test('⭐ 只改第一行的 id，条目 id 一律不动', () => {
    const file = join(dir, 'ceo', 'ceo-1792840261794-1.jsonl');
    rewriteHeaderSessionId(file, 'new-session-id');
    const lines = readFileSync(file, 'utf8').split('\n');
    const header = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(header.id).toBe('new-session-id');
    expect(header.type).toBe('session');
    expect(header.timestamp).toBe('2026-10-24T11:11:54.817Z');
    // 条目原样
    expect(JSON.parse(lines[1]).id).toBe('m1');
    expect(JSON.parse(lines[2]).id).toBe('m2');
  });
});

/** 安全列目录（目录可能不存在）。 */
function readdirSafe(dirPath: string): string[] {
  try {
    return Array.from(new Bun.Glob('*').scanSync({ cwd: dirPath, absolute: false })).sort();
  } catch {
    return [];
  }
}
