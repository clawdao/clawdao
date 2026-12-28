/**
 * 审计存储（`audit-store.ts`）的测试 —— v1.0.33 plan 061 W1 / plan 051 A-5。
 *
 * ⭐ 守三件事：
 *   ① **A-5 达成**：轮转（单文件上限）+ 保留期（清理）真的生效
 *      ⇒ 否则「加高频行为事件」= `~/.clawdao/audit/*.jsonl` 无界增长。
 *   ② **分段不丢**：轮转出来的 `<date>.<n>.jsonl` **必须仍能被读到**
 *      （改造前的读侧正则只认 `YYYY-MM-DD` ⇒ 不放宽就会静默丢事件）。
 *   ③ **与 Rust panic hook 同格式**：两边写进同一个文件 ⇒ 行格式必须一致。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_RETENTION_DAYS,
  _resetAuditPruneClockForTests,
  auditAppend,
  auditDir,
  auditRead,
  pruneExpired,
  rfc3339UtcNow,
} from '../audit-store';

let tmpHome: string;
let savedConfigHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-audit-store-'));
  savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
  // 清理是节流的（60s 一次）⇒ 每个用例都要把节流状态清掉，
  // 否则「追加时自动清理」这条判据只有第一个用例能验。
  _resetAuditPruneClockForTests();
});

afterEach(() => {
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

function event(kind: string, target = 'x') {
  return {
    ts: rfc3339UtcNow(),
    actor: 'webview',
    kind,
    target,
    status: 'ok',
    payload: { n: 1 },
  };
}

describe('audit-store —— 基本读写', () => {
  test('追加一条 ⇒ 当天文件里有一行，且能读回来', () => {
    auditAppend(event('page_view', 'boss.app'));
    const dir = auditDir();
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}\.jsonl$/);

    const events = auditRead(30, 500);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('page_view');
    expect(events[0].target).toBe('boss.app');
  });

  test('⭐ ts 是 9 位纳秒 + `+00:00`（不是 `…Z`）—— 与 Rust chrono 同形', () => {
    const ts = rfc3339UtcNow();
    expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}\+00:00$/);
  });

  test('⭐ 与 Rust panic hook 的行格式一致（同一条流能混排）', () => {
    // Rust 侧 panic_hook.rs 写的就是这个形状 ⇒ 这里逐字模拟一行。
    const ts = rfc3339UtcNow();
    const rustLine =
      `{"ts":"${ts}","actor":"rust","kind":"rust_panic","target":"boom",` +
      `"status":"crashed","payload":{"panic":"boom","location":"a.rs:1:1","thread":"main"}}`;
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${ts.slice(0, 10)}.jsonl`), `${rustLine}\n`, 'utf-8');

    const events = auditRead(30, 500);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('rust_panic');
    expect(events[0].actor).toBe('rust');
    expect(events[0].status).toBe('crashed');
  });

  test('坏行跳过、整体不失败', () => {
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    const ts = rfc3339UtcNow();
    writeFileSync(
      join(dir, `${ts.slice(0, 10)}.jsonl`),
      'not json\n{"ts":"2026-01-01T00:00:00.000000000+00:00","actor":"x","kind":"k","target":"t","status":"ok","payload":null}\n',
      'utf-8',
    );
    const events = auditRead(30, 500);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('k');
  });

  test('按 ts 字符串倒序', () => {
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    const day = rfc3339UtcNow().slice(0, 10);
    writeFileSync(
      join(dir, `${day}.jsonl`),
      [
        '{"ts":"2026-10-23T00:00:00.000000000+00:00","actor":"x","kind":"a","target":"","status":"ok","payload":null}',
        '{"ts":"2026-10-23T00:00:01.000000000+00:00","actor":"x","kind":"b","target":"","status":"ok","payload":null}',
        '',
      ].join('\n'),
      'utf-8',
    );
    const events = auditRead(30, 500);
    expect(events.map((e) => e.kind)).toEqual(['b', 'a']);
  });
});

describe('audit-store —— A-5：轮转与保留期', () => {
  test('⭐ 超过单文件上限 ⇒ 当前文件滚成分段，且**分段仍能被读出来**', () => {
    // 上限很小 ⇒ 写几行就会滚。
    const cap = 200;
    for (let i = 0; i < 10; i += 1) {
      auditAppend(event('page_view', `p${i}`), { maxFileBytes: cap, retentionDays: 30 });
    }
    const dir = auditDir();
    const files = readdirSync(dir).sort();
    expect(files.length).toBeGreaterThan(1);
    // 分段命名：<date>.<n>.jsonl
    expect(files.some((f) => /^\d{4}-\d{2}-\d{2}\.\d+\.jsonl$/.test(f))).toBe(true);
    // ⭐ 关键：滚动出来的分段**不能丢**（改造前的读侧正则会跳过分段）。
    const events = auditRead(30, 500);
    expect(events.length).toBe(10);
    expect(new Set(events.map((e) => e.target)).size).toBe(10);
  });

  test('⭐ 保留期：超过 N 天的文件被删', () => {
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    const old = '2020-01-01.jsonl';
    const recent = `${rfc3339UtcNow().slice(0, 10)}.jsonl`;
    writeFileSync(join(dir, old), '{}\n', 'utf-8');
    writeFileSync(join(dir, recent), '{}\n', 'utf-8');

    const removed = pruneExpired(dir, DEFAULT_RETENTION_DAYS);
    expect(removed).toBe(1);
    expect(existsSync(join(dir, old))).toBe(false);
    expect(existsSync(join(dir, recent))).toBe(true);
  });

  test('⭐ 保留期清理也在追加时自动跑（不是只靠手动调用）', () => {
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2020-01-01.jsonl'), '{}\n', 'utf-8');
    auditAppend(event('page_view'), { retentionDays: 1, maxFileBytes: DEFAULT_MAX_FILE_BYTES });
    expect(existsSync(join(dir, '2020-01-01.jsonl'))).toBe(false);
  });

  test('非日期文件不动（可能有别的用途）', () => {
    const dir = auditDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notes.jsonl'), '{}\n', 'utf-8');
    pruneExpired(dir, 1);
    expect(existsSync(join(dir, 'notes.jsonl'))).toBe(true);
  });
});
