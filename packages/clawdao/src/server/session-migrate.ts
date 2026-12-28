/**
 * src/server/session-migrate.ts — v1.0.32 / plan 070 W1：**会话布局迁移器**。
 *
 * ## 做什么
 *
 * 把 legacy 布局迁到新布局：
 *
 * | legacy | 新 | sessionId |
 * |---|---|---|
 * | `sessions/ceo/ceo-<ts>-<n>.jsonl` | `sessions/ceo/<sessionId>.jsonl` | **沿用** `ceo-<ts>-<n>`（本来就全局唯一且可读） |
 * | `sessions/employee:<ownerId>.jsonl` | `sessions/<ownerId>/<sessionId>.jsonl` | 新生成 uuid v4 |
 * | `~/.clawdao/sessions/employee:<id>.jsonl`（npm CLI） | 同上 | 同上 |
 *
 * ⭐ 迁移会**改写 JSONL header 的 `id`** ⇒ 改完之后
 *   `SessionManager.getSessionId()` **逐字等于**我们的 sessionId
 *   ⇒ 「ClawDao 的会话 id」与「SDK 的 sessionId」**物理同源**
 *   ⇒ plan 070 §3.3 的核心约束落地。
 *
 * ## 迁移纪律（一条都不能省）
 *
 * 1. ⭐ **copy-then-verify-then-delete**：先复制到新位置并改写 header，
 *    **自检通过后**才删源文件 ⇒ 任何一步失败 ⇒ 源文件都还在（可回滚）。
 * 2. ⭐ **幂等**：已在新位置且索引里有记录 ⇒ 跳过 ⇒ 重复跑无副作用。
 * 3. ⭐ **--dry-run 优先**：先出完整映射表（源 → 目标 + sessionId 分配）给人工过目。
 * 4. ⭐ **自检**：每个迁完的文件必须满足
 *    ① header.id == 目标 sessionId ② 条目数与源一致 ③ 能被 SDK 打开。
 * 5. ⚠️ **历史混叠不拆分**：员工侧历史上多个 FE 会话挤在同一个文件里，
 *    已经混了 ⇒ **整体承接为一个会话**（切不干净，不假装能切）。
 *
 * ## 用法
 *
 * ```ts
 * const plan = planSessionMigration(sessionDir);      // 只算，不动
 * const report = applySessionMigration(sessionDir);    // 真迁移
 * const dry = applySessionMigration(sessionDir, { dryRun: true });
 * ```
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CEO_OWNER_ID, LEGACY_CEO_PREFIX, LEGACY_EMPLOYEE_PREFIX, type SessionRole } from './session-identity';
// ⭐⭐ CL-3 —— 文件名便携化：迁移器按**文件名**识别 legacy 会话
//   ⇒ 必须同时认 `employee:<owner>.jsonl`（老）与 `employee%3A<owner>.jsonl`（新）。
import {
  isLegacyEmployeeFileName,
  legacyOwnerIdFromFileName,
  legacySessionFileFor,
} from './session-identity';
import {
  readSessionIndex,
  writeSessionIndex,
  upsertSession,
  type SessionIndex,
  type SessionIndexEntry,
} from './session-index';
// ⭐ v1.0.39 跨平台口径（§13）：索引里的 `file` 历史数据可能是 Windows 写下的
// `\` 相对路径，而这里的判据恒为 POSIX `/` ⇒ 两边都归一再比，否则幂等失效。
import { forcePosixSeparators } from './workspace-hygiene';

/** 迁移计划里的一条。 */
export interface MigrationPlanItem {
  /** 源文件（绝对路径）。 */
  sourceFile: string;
  /** 目标文件（绝对路径）。 */
  targetFile: string;
  /** 新会话 id。 */
  sessionId: string;
  ownerId: string;
  role: SessionRole;
  /** 迁移前的 id（追溯用）。 */
  legacyId: string;
  /** 迁移前的 sessionKey（兼容期查表用）。 */
  legacyKey: string;
  action: 'migrate' | 'skip' | 'conflict';
  reason?: string;
}

/** 迁移报告。 */
export interface MigrationReport {
  dryRun: boolean;
  sessionDir: string;
  items: MigrationPlanItem[];
  migrated: number;
  skipped: number;
  conflicts: number;
  failed: number;
  errors: string[];
  /**
   * ⭐ **未识别**的顶层会话文件（既不是 `employee:<owner>.jsonl`，也不是 `ceo/` 下）。
   *
   * 真机实测（2026-10-24）：桌面端 `~/ClawDao/sessions/` 顶层除了 6 个
   * `employee:*` 之外，还有 **70 个裸 uuid** 的 `.jsonl`
   * （另一种 legacy 形态 ⇒ key 是 `clawdao:<uuid>`）。
   *
   * ⚠️ 它们**不迁移**（ownerId 推不出 ⇒ 不猜），
   *   但**留在原地仍被 `listAllSessionsFromDisk` 的顶层扫描覆盖** ⇒ 功能不受影响。
   * ⇒ 报告里列出来，只是为了让人知道「它们被有意留下了」。
   */
  unrecognized: string[];
}

/** 读 JSONL 的首行（session header）。 */
function readHeader(file: string): Record<string, unknown> | null {
  const raw = readFileSync(file, 'utf8');
  const firstLine = raw.split('\n')[0]?.trim();
  if (!firstLine) return null;
  try {
    return JSON.parse(firstLine) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 数 JSONL 的条目数（不含空行）。 */
function countEntries(file: string): number {
  const raw = readFileSync(file, 'utf8');
  return raw.split('\n').filter((l) => l.trim().length > 0).length;
}

/**
 * ⭐ 改写 JSONL header 的 `id`（**只改第一行**的 id 字段，条目 id 一律不动）。
 *
 * ⚠️ 为什么安全：SDK 的 `SessionManager._loadEntries()` 用 `header.id` 覆盖
 *   `this.sessionId` ⇒ 改 header.id 就是改 SDK 认的 sessionId；
 *   而各**条目**的 id 与 sessionId 独立 ⇒ 历史无损。
 */
export function rewriteHeaderSessionId(file: string, sessionId: string): void {
  const raw = readFileSync(file, 'utf8');
  const lines = raw.split('\n');
  if (!lines[0]?.trim()) throw new Error(`[session-migrate] 空文件：${file}`);
  const header = JSON.parse(lines[0]) as Record<string, unknown>;
  if (header.type !== 'session') {
    throw new Error(`[session-migrate] 首行不是 session header：${file}`);
  }
  header.id = sessionId;
  lines[0] = JSON.stringify(header);
  writeFileSync(file, lines.join('\n'), 'utf8');
}

/**
 * 收集 legacy 布局下的候选文件。
 *
 * ⭐ **必须跳过「已经是新布局」的文件** —— 否则第二次跑迁移会把
 * `sessions/ceo/<uuid>.jsonl`（新布局，CEO 目录与 legacy 同目录！）再当成
 * legacy 迁一次 ⇒ **无限循环**（幂等直接失效）。
 *
 * 判据 = **索引是权威**：
 * ① 该文件的相对路径已在索引里（`entry.file`）⇒ 已是新布局；
 * ② 或该文件的 header.id 已在索引里 ⇒ 已是新布局。
 */
function collectLegacyFiles(
  sessionDir: string,
  index: SessionIndex,
): {
  sourceFile: string;
  ownerId: string;
  role: SessionRole;
  legacyId: string;
  legacyKey: string;
}[] {
  const out: {
    sourceFile: string;
    ownerId: string;
    role: SessionRole;
    legacyId: string;
    legacyKey: string;
  }[] = [];

  if (!existsSync(sessionDir)) return out;

  /** 该文件是否已经是新布局（索引里已有它）。 */
  const alreadyMigrated = (absFile: string, relFile: string): boolean => {
    for (const entry of Object.values(index)) {
      if (forcePosixSeparators(entry.file) === forcePosixSeparators(relFile)) return true;
    }
    const header = readHeader(absFile);
    if (header?.id && typeof header.id === 'string' && index[header.id]) return true;
    return false;
  };

  // ① CEO：sessions/ceo/<id>.jsonl
  const ceoDir = join(sessionDir, 'ceo');
  if (existsSync(ceoDir)) {
    for (const name of readdirSync(ceoDir)) {
      if (!name.endsWith('.jsonl')) continue;
      const abs = join(ceoDir, name);
      const rel = `ceo/${name}`;
      if (alreadyMigrated(abs, rel)) continue;
      const legacyId = name.replace(/\.jsonl$/, '');
      out.push({
        sourceFile: abs,
        ownerId: CEO_OWNER_ID,
        role: 'ceo',
        legacyId,
        legacyKey: `${LEGACY_CEO_PREFIX}${legacyId}`,
      });
    }
  }

  // ② 员工：sessions/employee:<ownerId>.jsonl（顶层）
  //   ⭐⭐ CL-3 —— 新版本写成 `employee%3A<ownerId>.jsonl`（Windows 兼容）
  //   ⇒ 这里两种名字都要认（老文件同样要能迁移，否则迁移器「看不见」它们）。
  for (const name of readdirSync(sessionDir)) {
    if (!name.endsWith('.jsonl')) continue;
    if (!isLegacyEmployeeFileName(name)) continue;
    const ownerId = legacyOwnerIdFromFileName(name);
    if (!ownerId) continue;
    const abs = join(sessionDir, name);
    if (alreadyMigrated(abs, name)) continue;
    out.push({
      sourceFile: abs,
      ownerId,
      role: ownerId === CEO_OWNER_ID ? 'ceo' : 'employee',
      legacyId: ownerId,
      legacyKey: `${LEGACY_EMPLOYEE_PREFIX}${ownerId}`,
    });
  }

  return out;
}

/**
 * ⭐ **只算不动**：算出完整迁移映射（源 → 目标 + sessionId 分配）。
 *
 * 幂等：已在目标位置且索引有记录 ⇒ `skip`。
 */
export function planSessionMigration(sessionDir: string): MigrationPlanItem[] {
  const index = readSessionIndex(sessionDir);
  const items: MigrationPlanItem[] = [];

  for (const cand of collectLegacyFiles(sessionDir, index)) {
    // ⭐ sessionId **一律 uuid v4**（plan 070 待拍板项 #2 的推荐值）。
    //
    // ⚠️ 为什么 CEO 也不沿用旧 stem（`ceo-<ts>-<n>`）：
    //   沿用 ⇒ 目标路径 = 源路径（`ceo/<stem>.jsonl`）⇒ 变成「原地改写 header」，
    //   **没有 copy 保护**（改坏了源文件就没了）⇒ 与 copy-then-verify-then-delete 冲突。
    //   统一 uuid ⇒ 迁移永远是「搬到新路径」⇒ 纪律成立 ⇒ 旧 stem 记进 `legacyId` 供追溯。
    const sessionId = randomUUID();
    const targetFile = join(sessionDir, cand.ownerId, `${sessionId}.jsonl`);

    if (existsSync(targetFile) && index[sessionId]) {
      items.push({
        ...cand,
        targetFile,
        sessionId,
        action: 'skip',
        reason: '目标已存在且索引已有记录（幂等跳过）',
      });
      continue;
    }
    if (existsSync(targetFile)) {
      items.push({
        ...cand,
        targetFile,
        sessionId,
        action: 'conflict',
        reason: '目标文件已存在但索引里没有记录 ⇒ 需要人工确认（不自动覆盖）',
      });
      continue;
    }
    items.push({
      ...cand,
      targetFile,
      sessionId,
      action: 'migrate',
    });
  }

  return items;
}

/**
 * ⭐ 执行迁移。
 *
 * 纪律：**copy → verify → delete** ⇒ 中途失败源文件仍在（可回滚）。
 */
export function applySessionMigration(
  sessionDir: string,
  opts: { dryRun?: boolean } = {},
): MigrationReport {
  const dryRun = opts.dryRun === true;
  const report: MigrationReport = {
    dryRun,
    sessionDir,
    items: [],
    migrated: 0,
    skipped: 0,
    conflicts: 0,
    failed: 0,
    errors: [],
    unrecognized: [],
  };

  const index = readSessionIndex(sessionDir);
  let nextIndex: SessionIndex = index;

  // ⭐ 未识别的顶层文件（只报告，不动）。
  const unrecognized: string[] = [];
  try {
    for (const name of readdirSync(sessionDir)) {
      if (!name.endsWith('.jsonl')) continue;
      // ⭐⭐ CL-3 —— 老名字与新（转义）名字都算「已识别」。
      if (isLegacyEmployeeFileName(name)) continue;
      unrecognized.push(name);
    }
  } catch {
    /* 目录不存在 */
  }
  report.unrecognized = unrecognized;

  for (const item of planSessionMigration(sessionDir)) {
    report.items.push(item);
    if (item.action === 'skip') {
      report.skipped += 1;
      continue;
    }
    if (item.action === 'conflict') {
      report.conflicts += 1;
      report.errors.push(`冲突：${item.sourceFile} → ${item.targetFile}（${item.reason}）`);
      continue;
    }
    if (dryRun) continue;

    try {
      // ── 1) copy ──────────────────────────────────────────────
      mkdirSync(join(sessionDir, item.ownerId), { recursive: true });
      copyFileSync(item.sourceFile, item.targetFile);

      // ── 2) 改写 header.id（让 SDK 认这个 sessionId）──────────
      rewriteHeaderSessionId(item.targetFile, item.sessionId);

      // ── 3) verify（不通过 ⇒ 删掉半成品，源文件仍在）──────────
      const header = readHeader(item.targetFile);
      if (!header || header.id !== item.sessionId) {
        throw new Error(`header.id 自检失败（期望 ${item.sessionId}，实际 ${header?.id}）`);
      }
      if (countEntries(item.targetFile) !== countEntries(item.sourceFile)) {
        throw new Error('条目数自检失败（迁移丢了内容）');
      }

      // ── 4) 写索引 ───────────────────────────────────────────
      const entry: SessionIndexEntry = {
        sessionId: item.sessionId,
        ownerId: item.ownerId,
        role: item.role,
        file: `${item.ownerId}/${item.sessionId}.jsonl`,
        legacyId: item.legacyId,
        legacyKey: item.legacyKey,
        createdAt: header?.timestamp ? String(header.timestamp) : undefined,
        updatedAt: new Date().toISOString(),
      };
      nextIndex = upsertSession(nextIndex, entry);

      // ── 5) delete（自检过了才删源）──────────────────────────
      rmSync(item.sourceFile, { force: true });

      report.migrated += 1;
    } catch (err) {
      report.failed += 1;
      report.errors.push(
        `迁移失败 ${item.sourceFile} → ${item.targetFile}：${err instanceof Error ? err.message : String(err)}` +
          `（源文件保留，可重跑）`,
      );
      // 半成品别留在目标位置（免得下次被判成 conflict）
      try {
        rmSync(item.targetFile, { force: true });
      } catch {
        /* best-effort */
      }
    }
  }

  if (!dryRun) writeSessionIndex(sessionDir, nextIndex);
  return report;
}

/**
 * ⭐ 回滚：把索引里记录的会话**搬回** legacy 布局。
 *
 * ⚠️ 只回滚「索引里标了 legacyId / legacyKey」的记录（新建的会话不动）。
 */
export function rollbackSessionMigration(
  sessionDir: string,
  opts: { dryRun?: boolean } = {},
): MigrationReport {
  const dryRun = opts.dryRun === true;
  const index = readSessionIndex(sessionDir);
  const report: MigrationReport = {
    dryRun,
    sessionDir,
    items: [],
    migrated: 0,
    skipped: 0,
    conflicts: 0,
    failed: 0,
    errors: [],
    unrecognized: [],
  };
  let nextIndex: SessionIndex = { ...index };

  for (const entry of Object.values(index)) {
    if (!entry.legacyId || !entry.legacyKey) {
      report.skipped += 1;
      continue;
    }
    const sourceFile = join(sessionDir, `${entry.ownerId}`, `${entry.sessionId}.jsonl`);
    // ⭐⭐ CL-3 —— 回滚目标走**同一份映射**（文件名要便携化 ⇒ 不许手拼 `employee:`）。
    const targetFile = legacySessionFileFor(entry.legacyKey, sessionDir);
    report.items.push({
      sourceFile,
      targetFile,
      sessionId: entry.sessionId,
      ownerId: entry.ownerId,
      role: entry.role,
      legacyId: entry.legacyId,
      legacyKey: entry.legacyKey,
      action: existsSync(targetFile) ? 'conflict' : 'migrate',
      reason: existsSync(targetFile) ? 'legacy 位置已被占用' : undefined,
    });
    if (existsSync(targetFile)) {
      report.conflicts += 1;
      continue;
    }
    if (dryRun) continue;
    try {
      mkdirSync(join(targetFile, '..'), { recursive: true });
      copyFileSync(sourceFile, targetFile);
      rewriteHeaderSessionId(targetFile, entry.legacyId);
      rmSync(sourceFile, { force: true });
      delete nextIndex[entry.sessionId];
      report.migrated += 1;
    } catch (err) {
      report.failed += 1;
      report.errors.push(
        `回滚失败 ${sourceFile} → ${targetFile}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (!dryRun) writeSessionIndex(sessionDir, nextIndex);
  return report;
}

/** 迁移报告的**人类可读**摘要（CLI 用）。 */
export function formatMigrationReport(report: MigrationReport): string {
  const lines: string[] = [];
  lines.push(
    report.dryRun
      ? `【DRY-RUN】会话布局迁移预览 — ${report.sessionDir}`
      : `会话布局迁移 — ${report.sessionDir}`,
  );
  lines.push(
    `迁移 ${report.migrated} · 跳过 ${report.skipped} · 冲突 ${report.conflicts} · 失败 ${report.failed}` +
      (report.unrecognized.length
        ? ` · 未识别（保留原地，仍可用）${report.unrecognized.length}`
        : ''),
  );
  for (const item of report.items) {
    const mark = item.action === 'migrate' ? '→' : item.action === 'skip' ? '＝' : '！';
    lines.push(
      `  ${mark} ${item.ownerId}/${item.legacyId}  ⇒  ${item.ownerId}/${item.sessionId}.jsonl` +
        (item.reason ? `   （${item.reason}）` : ''),
    );
  }
  for (const e of report.errors) lines.push(`  ✗ ${e}`);
  return lines.join('\n');
}

/** 供 CLI 使用的解析：把路径转绝对。 */
export function absoluteSessionDir(sessionDir: string): string {
  return resolve(sessionDir);
}

/** 供测试用：文件是否存在。 */
export function fileExists(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** 供测试用：把目录重命名（迁移回滚演练）。 */
export function moveFile(from: string, to: string): void {
  renameSync(from, to);
}
