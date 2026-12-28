/**
 * plan 076 W3 —— `audit_list` 的守卫。
 *
 * ⭐ 盯的是三处语义：
 * 1. **按文件名的日期过滤**（文件名头解析不出来 ⇒ 跳过整个文件；早于 cutoff ⇒ 跳过）。
 * 2. ⭐ **坏行跳过、整体不失败**。
 * 3. ⭐ **按 `ts` 字符串倒序**（不是按时间解析后排序 ⇒ 与 Rust 一致）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { auditList, auditDir, auditRecordCspViolation } from '../commands/audit';

const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;

/** 今天（本地时区）的 YYYY-MM-DD。 */
function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function daysAgo(n: number): string {
  const d = new Date(Date.now() - n * 24 * 3600 * 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function event(ts: string, actor = 'user') {
  return JSON.stringify({ ts, actor, kind: 'ToolboxCall', target: 'x', status: 'Success', payload: {} });
}

beforeEach(() => {
  process.env.CLAWDAO_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'clawdao-audit-'));
  mkdirSync(auditDir(), { recursive: true });
});

afterEach(() => {
  rmSync(process.env.CLAWDAO_CONFIG_HOME!, { recursive: true, force: true });
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

describe('audit_list', () => {
  test('按 ts 倒序读出最近的事件', () => {
    writeFileSync(
      join(auditDir(), `${today()}.jsonl`),
      [event('2026-01-01T00:00:00Z'), event('2026-01-03T00:00:00Z'), event('2026-01-02T00:00:00Z')].join('\n'),
    );
    const list = auditList({});
    expect(list.length).toBe(3);
    expect(list[0].ts).toBe('2026-01-03T00:00:00Z');
    expect(list[2].ts).toBe('2026-01-01T00:00:00Z');
  });

  test('⭐ 坏行跳过、整体不失败', () => {
    writeFileSync(
      join(auditDir(), `${today()}.jsonl`),
      [event('2026-01-01T00:00:00Z'), '{ 这不是 JSON', '', event('2026-01-02T00:00:00Z')].join('\n'),
    );
    const list = auditList({});
    expect(list.length).toBe(2);
  });

  test('⭐ 文件名日期解析不出来 ⇒ 跳过整个文件', () => {
    writeFileSync(join(auditDir(), 'not-a-date.jsonl'), event('2026-01-01T00:00:00Z'));
    writeFileSync(join(auditDir(), `${today()}.jsonl`), event('2026-01-02T00:00:00Z'));
    const list = auditList({});
    expect(list.length).toBe(1);
    expect(list[0].ts).toBe('2026-01-02T00:00:00Z');
  });

  test('⭐ 超出时间窗的文件被跳过', () => {
    writeFileSync(join(auditDir(), `${daysAgo(40)}.jsonl`), event('2020-01-01T00:00:00Z'));
    writeFileSync(join(auditDir(), `${today()}.jsonl`), event('2026-01-02T00:00:00Z'));
    expect(auditList({ days: 30 }).length).toBe(1);
    expect(auditList({ days: 60 }).length).toBe(2);
  });

  test('limit 截断', () => {
    writeFileSync(
      join(auditDir(), `${today()}.jsonl`),
      [event('2026-01-01T00:00:00Z'), event('2026-01-02T00:00:00Z'), event('2026-01-03T00:00:00Z')].join('\n'),
    );
    expect(auditList({ limit: 2 }).length).toBe(2);
  });

  test('审计目录不存在 ⇒ 报错（Rust 侧同样是 read audit dir 失败）', () => {
    rmSync(auditDir(), { recursive: true, force: true });
    expect(() => auditList({})).toThrow(/read audit dir/);
  });
});

describe('audit_record_csp_violation —— 写路径', () => {
  test('写入的事件能被 audit_list 读出来（字段与 Rust 一致）', () => {
    auditRecordCspViolation({
      directive: 'connect-src',
      blockedUri: 'ws://127.0.0.1:5173',
      sourceFile: 'http://localhost/app.js',
      line: 12,
      column: 34,
    });

    const list = auditList({});
    const ev = list.find((e) => e.kind === 'csp_violation');
    expect(ev).toBeDefined();
    expect(ev!.actor).toBe('webview');
    // ⭐ 枚举值是 snake_case（Rust 的 `AuditKind` / `AuditStatus` 都带 rename_all）
    expect(ev!.kind).toBe('csp_violation');
    expect(ev!.status).toBe('blocked');
    expect(ev!.target).toBe('connect-src');
    // ⭐ payload 里的键是 snake_case（serde_json::json! 手工拼的 blob）
    expect(ev!.payload).toEqual({
      directive: 'connect-src',
      blocked_uri: 'ws://127.0.0.1:5173',
      source_file: 'http://localhost/app.js',
      line: 12,
      column: 34,
    });
    // ts 是 RFC3339（UTC）⇒ 可被 Date.parse 解析
    expect(Number.isNaN(Date.parse(ev!.ts))).toBe(false);
  });

  test('⭐ 写失败不抛（Rust 侧同样是「失败只记日志」）', () => {
    rmSync(auditDir(), { recursive: true, force: true });
    // 把审计目录**占成文件** ⇒ mkdir 必然失败
    writeFileSync(auditDir(), 'not a dir');
    expect(() =>
      auditRecordCspViolation({ directive: 'connect-src', blockedUri: 'x' }),
    ).not.toThrow();
  });
});
