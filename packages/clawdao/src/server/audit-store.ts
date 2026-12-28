/**
 * 审计日志的**唯一存储实现** —— v1.0.33 plan 061 W1 / plan 051 A-5。
 *
 * ── 它解决什么 ──────────────────────────────────────────────────────────
 *   ① **A-5（硬前置）**：改造前审计日志「**只按天换文件，无 size cap、无 retention、
 *      无清理**」⇒ `~/.clawdao/audit/*.jsonl` **无界增长**。
 *      ⇒ plan 061 的 W1 要加 PageView / Interaction 这类**高频**行为事件
 *      ⇒ **不先补轮转就是无界增长** ⇒ 本模块是 061 W1 的**前置**，不是附属。
 *   ② **单一机制**：写路径只有这里一处（sidecar 命令层 + Rust panic hook 都走它）。
 *      ⚠️ Rust 侧（`apps/desktop/src-tauri/src/panic_hook.rs`）写的是**同样的
 *      文件名与行格式** ⇒ 「崩溃事件」与「行为事件」落在**同一条流**里。
 *
 * ── 文件布局 ────────────────────────────────────────────────────────────
 *   `<config home>/audit/YYYY-MM-DD.jsonl`         —— 当天的当前文件
 *   `<config home>/audit/YYYY-MM-DD.<n>.jsonl`     —— 当天超过上限后滚动出来的分段
 *
 *   ⭐ 为什么分段要带序号：`audit_list` 之前**只认** `YYYY-MM-DD` 这一个形状
 *   （解析不出来 ⇒ **跳过整个文件**）⇒ 分段必须沿用同一个日期前缀才能被读到。
 *   ⇒ 读侧的正则放宽成 `^(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?$`。
 *
 * ── 三条策略（都有默认值，且都**可测**）─────────────────────────────────
 *   | 策略 | 默认 | 作用 |
 *   |---|---|---|
 *   | 保留期 | 30 天 | 超过就删文件（与 061 的 crash dump 保留期一致） |
 *   | 单文件上限 | 10 MB | 超过就把当前文件滚成分段 ⇒ **单文件不会无限长** |
 *   | 轮转 | 追加前检查 | 保证「写完就落盘」，不会因为超限而丢事件 |
 *
 * ── 格式（**逐字**兼容改造前，也兼容 Rust panic hook）───────────────────
 *   一行一个 JSON：`{"ts","actor","kind","target","status","payload"}`
 *   `ts` = `2026-10-23T12:34:56.123456789+00:00`（**9 位纳秒 + `+00:00`**）
 *   ⚠️ 不用 `toISOString()`（那是 `…Z` + 毫秒）⇒ 与按 `ts` **字符串**倒序的读法不一致。
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome } from './paths';

/** Rust `AuditEvent` 的字段（该 struct 没有 rename_all ⇒ 本身就是 snake_case）。 */
export interface AuditEvent {
  ts: string;
  actor: string;
  kind: string;
  target: string;
  status: string;
  payload: unknown;
}

/** 保留期（天）—— 超过这个天数的审计文件会被删。 */
export const DEFAULT_RETENTION_DAYS = 30;

/** 单文件上限（字节）—— 当前文件超过就把它滚成分段。 */
export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;

/** 审计目录（`<config home>/audit`）。 */
export function auditDir(): string {
  return join(getClawdaoConfigHome(), 'audit');
}

/**
 * ⭐ `ts` 的形状 —— 与 Rust `chrono::Utc::now().to_rfc3339()` **同形**。
 *
 * `toISOString()` 是 `…Z` + 毫秒精度 ⇒ 与本函数写的行**字符串排序**不一致
 * （`audit_list` 按 `ts` 字符串倒序，`'Z'(0x5A) > '+'(0x2B)` ⇒ 同一秒内的两类行会错位）。
 */
export function rfc3339UtcNow(): string {
  const iso = new Date().toISOString(); // 2026-10-22T01:41:12.123Z
  const [datePart, timePart] = iso.split('T');
  const dot = timePart.indexOf('.');
  const millis = timePart.slice(0, dot);
  const frac = timePart.slice(dot + 1, dot + 4).padEnd(9, '0');
  return `${datePart}T${millis}.${frac}+00:00`;
}

/* --------------------------------------------------------------- 写路径 */

/** 上次清理（retention）的时间戳 —— 避免每次追加都 readdir。 */
let lastPruneAt = 0;

/**
 * ⭐ 测试专用：重置「上次清理时间」。
 *
 * 为什么需要：清理是**节流**的（最多每 60s 一次）⇒ 同一个进程里第二次追加
 * 不会立刻清理 ⇒ 测试必须能把这个节流状态清掉，否则
 * 「追加时自动清理」这条判据**测不了**（第一次跑会过、第二次起恒失败）。
 *
 * 与仓里既有的 `__resetMcpServersForTests` / `_resetAgentDbForTests` 同款范式。
 */
export function _resetAuditPruneClockForTests(): void {
  lastPruneAt = 0;
}

/**
 * 追加一条审计事件（**唯一写入口**）。
 *
 * - 先做**轮转**（当前文件超上限 ⇒ 滚成分段）
 * - 再**追加**
 * - 顺带按保留期**清理**旧文件（节流：最多每 60s 一次）
 *
 * ⭐ **写失败只 warn 不抛** —— 记审计不该把调用方搞挂（与改造前语义一致）。
 */
export function auditAppend(event: AuditEvent, opts: AuditStoreOptions = {}): void {
  const retentionDays = opts.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  try {
    const dir = auditDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const date = event.ts.slice(0, 10);
    const line = `${JSON.stringify(event)}\n`;
    const current = join(dir, `${date}.jsonl`);

    // ① 轮转：当前文件 + 这一行超过上限 ⇒ 先把当前文件滚成分段。
    rotateIfNeeded(current, date, Buffer.byteLength(line, 'utf-8'), maxFileBytes, dir);

    // ② 追加。
    appendFileSync(current, line, 'utf-8');

    // ③ 保留期清理（节流）。
    const now = Date.now();
    if (now - lastPruneAt > 60_000) {
      lastPruneAt = now;
      pruneExpired(dir, retentionDays);
    }
  } catch (err) {
    console.warn(`[audit] write failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 轮转参数（测试用）。 */
export interface AuditStoreOptions {
  retentionDays?: number;
  maxFileBytes?: number;
}

/**
 * 当前文件放不下这一行 ⇒ 把当前文件滚成分段 `<date>.<n>.jsonl`。
 *
 * ⭐ 分段序号取**最小的未占用正整数** ⇒ 文件名短、且顺序稳定。
 * ⭐ 滚不动（改名失败）⇒ **不丢事件**：仍然往当前文件追加（宁可文件大一点，
 *   也不能因为「滚不动」把事件丢了）。
 */
function rotateIfNeeded(
  current: string,
  date: string,
  incomingBytes: number,
  maxFileBytes: number,
  dir: string,
): void {
  if (!existsSync(current)) return;
  let size: number;
  try {
    size = statSync(current).size;
  } catch {
    return; // 读不到大小 ⇒ 不滚（保守）
  }
  if (size + incomingBytes <= maxFileBytes) return;

  for (let seq = 1; seq < 1000; seq += 1) {
    const target = join(dir, `${date}.${seq}.jsonl`);
    if (existsSync(target)) continue;
    try {
      renameSync(current, target);
      return;
    } catch {
      return; // 滚不动 ⇒ 放弃轮转（不丢事件）
    }
  }
}

/** 删掉超过保留期的审计文件。 */
export function pruneExpired(dir: string, retentionDays: number): number {
  if (!existsSync(dir)) return 0;
  const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    // ⭐ 正则要对着**去掉后缀**的文件名匹配（`2026-10-23.jsonl` / `2026-10-23.1.jsonl`）
    //   —— 对着带后缀的名字匹配会**永远不命中** ⇒ 清理永远是 0 个。
    const stem = name.replace(/\.jsonl$/, '');
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?$/.exec(stem);
    if (!m) continue; // 不是日期文件 ⇒ 不动（可能有别的用途）
    const fileDate = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (fileDate >= cutoff) continue;
    try {
      unlinkSync(join(dir, name));
      removed += 1;
    } catch {
      // 删不掉就留着（下次再试）
    }
  }
  return removed;
}

/* --------------------------------------------------------------- 读路径 */

/**
 * 读最近的审计事件（**按 ts 字符串倒序** —— 与改造前一致）。
 *
 * ⭐ 只读**日期前缀**能解析出来的文件：`YYYY-MM-DD.jsonl` 与
 *   `YYYY-MM-DD.<n>.jsonl`（分段）⇒ 改造后滚动出来的分段**不会丢**。
 */
export function auditRead(days = 30, limit = 500): AuditEvent[] {
  const dir = auditDir();
  if (!existsSync(dir)) {
    throw new Error(`read audit dir: ${dir} 不存在`);
  }

  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  const events: AuditEvent[] = [];

  const paths = readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .map((f) => join(dir, f));

  for (const path of paths) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?$/.exec(name.replace(/\.jsonl$/, ''));
    if (!m) continue;
    const fileDate = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (fileDate < cutoff) continue;

    let body: string;
    try {
      body = readFileSync(path, 'utf-8');
    } catch {
      continue; // 读不动 ⇒ 跳过
    }
    for (const line of body.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const ev = JSON.parse(line) as AuditEvent;
        if (ev && typeof ev === 'object') events.push(ev);
      } catch {
        // 坏行跳过，**整体不失败**
      }
    }
  }

  events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return events.slice(0, limit);
}
