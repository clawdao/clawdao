/**
 * telemetry/tailer.ts —— 审计 JSONL 的增量读取（plan 099 / Phase 1）
 *
 * ⭐ 为什么 tail 文件而不是「写的时候顺手入队」：
 *   Rust panic hook 在**独立进程**里同步写盘，sidecar 可能已经死了；
 *   只有下次启动 tail 文件才能把这条 panic 补上。
 *
 * ⭐ 首次运行游标置于**最新文件末尾** ⇒ 不补传历史（隐私默认）。
 * ⭐ 读与提交分离：上传成功后才 `commit(nextCursor)`，失败会重读同一段。
 *
 * @module server/telemetry/tailer
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';

import { auditDir } from '../audit-store';
import { getClawdaoConfigHome } from '../paths';
import type { AuditLine } from './map';

export interface AuditCursor {
  file: string;
  offset: number;
}

export interface TailResult {
  lines: AuditLine[];
  nextCursor: AuditCursor;
}

const FILE_RE = /^\d{4}-\d{2}-\d{2}(?:\.\d+)?\.jsonl$/;

export function cursorPath(): string {
  return join(getClawdaoConfigHome(), 'telemetry', 'audit.cursor');
}

export function listAuditFiles(dir = auditDir()): string[] {
  try {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter(name => FILE_RE.test(name))
      .sort((a, b) => {
        // ⚠️ 不能直接字符串排序：`2026-11-07.1.jsonl` 会排在 `2026-11-07.jsonl` 前面。
        //   语义顺序 = 先当前文件（段 0），再 .1 / .2 …
        const pa = a.match(/^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/);
        const pb = b.match(/^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/);
        if (!pa || !pb) return a.localeCompare(b);
        if (pa[1] !== pb[1]) return pa[1].localeCompare(pb[1]);
        return (Number(pa[2] || 0) - Number(pb[2] || 0));
      })
      .map(name => join(dir, name));
  } catch {
    return [];
  }
}

function readCursor(): AuditCursor | null {
  try {
    const file = cursorPath();
    if (!existsSync(file)) return null;
    const rec = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    return {
      file: String(rec.file || ''),
      offset: Math.max(0, Number(rec.offset) || 0),
    };
  } catch {
    return null;
  }
}

export function writeCursor(cursor: AuditCursor): void {
  mkdirSync(join(getClawdaoConfigHome(), 'telemetry'), { recursive: true });
  writeFileSync(cursorPath(), JSON.stringify(cursor), { mode: 0o600 });
}

/** 首次运行：游标放到最新文件末尾（不补传历史）。 */
function initialCursor(files: string[]): AuditCursor {
  if (files.length === 0) return { file: '', offset: 0 };
  const last = files[files.length - 1];
  try {
    return { file: last, offset: statSync(last).size };
  } catch {
    return { file: last, offset: 0 };
  }
}

export class AuditTailer {
  private cursor: AuditCursor;

  constructor(cursor?: AuditCursor) {
    this.cursor = cursor || readCursor() || initialCursor(listAuditFiles());
    if (!cursor && !readCursor()) writeCursor(this.cursor);
  }

  /** 读最多 maxLines 条；不推进游标（调用方 commit 后才推进）。 */
  readNewLines(maxLines = 200): TailResult {
    const files = listAuditFiles();
    const lines: AuditLine[] = [];
    let cursor = { ...this.cursor };
    let startIndex = files.findIndex(file => file === cursor.file);
    if (startIndex < 0) {
      startIndex = 0;
      cursor = { file: files[0] || '', offset: 0 };
    }

    for (let i = startIndex; i < files.length; i += 1) {
      const file = files[i];
      let offset = file === cursor.file ? cursor.offset : 0;
      let buffer: Buffer;
      try {
        buffer = readFileSync(file);
      } catch {
        continue;
      }
      if (offset > buffer.length) offset = buffer.length;

      while (lines.length < maxLines && offset < buffer.length) {
        const newline = buffer.indexOf(0x0a, offset);
        const end = newline === -1 ? buffer.length : newline;
        const raw = buffer.subarray(offset, end).toString('utf8').trim();
        const bytes = end - offset + (newline === -1 ? 0 : 1);
        offset += bytes;
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as AuditLine;
          if (parsed && typeof parsed === 'object') lines.push(parsed);
        } catch {
          // 坏行跳过，但游标照常前进
        }
      }

      if (lines.length >= maxLines) {
        return { lines, nextCursor: { file, offset } };
      }
      // 当前文件读完 ⇒ 切到下面一个文件
      cursor = { file, offset };
      if (i + 1 < files.length) cursor = { file: files[i + 1], offset: 0 };
    }

    // 没有新行：游标停在最后文件末尾
    if (files.length > 0) {
      const last = files[files.length - 1];
      if (!cursor.file) cursor = { file: last, offset: 0 };
    }
    return { lines, nextCursor: cursor };
  }

  /** 上传成功后推进游标。 */
  commit(next: AuditCursor): void {
    this.cursor = { ...next };
    writeCursor(this.cursor);
  }

  current(): AuditCursor {
    return { ...this.cursor };
  }
}
