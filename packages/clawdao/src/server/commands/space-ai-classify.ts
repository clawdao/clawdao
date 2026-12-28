/**
 * `space_ai_l2_*` / `space_ai_classify_*` —— **L2 轻量分类层**（plan 166 W2-3 / D12）。
 *
 * ## 它是什么
 *
 * D12 四层闸门里「**最便宜的那一档**」：只对**还没分类、或内容已经变了**的非成稿文件
 * 做一次性「分类 + 一句话摘要」，结果**缓存**进 `kb_ai_summaries`。
 *
 * | 层 | 做什么 | 模型成本 | 默认 |
 * |---|---|---|---|
 * | L1 规则层 | 空文件 / 重复 / 临时产物 / 孤立草稿 / 标了无用 | 零 | ✅ 开 |
 * | **L2（本模块）** | 候选集分类与摘要（结果缓存） | 小 | ❌ 关（用户开） |
 * | L3 深度整理 | 主题归并 / 结构建议（复用 L4 的表，仅手动） | 大 | ❌ 仅手动 |
 * | L4 AI 整理 | 周期或手动的 LLM 整理，产出提案 | 中 | ⏱ 每周 / 每月 |
 *
 * ## ⭐ 五条硬约束
 *
 * 1. **默认关**：`l2_enabled` 默认 0；用户没开 ⇒ cron 一律不跑（`spaceAiClassifyStatus`
 *    是渲染侧唯一的「该不该跑」判据）。
 * 2. **只碰候选集**：候选 = 未分类或内容已变的**非成稿**文件；L1 已经能零成本判掉的
 *    （空文件 / 临时产物 / 用户标了无用）**不进候选** —— 送进模型纯烧 token。
 * 3. **成稿不分类**（成稿只读）。
 * 4. **缓存按 `content_hash` 判新鲜**：`kb_ai_summaries.content_hash` 与索引不一致
 *    ⇒ 当作没分类（`readCachedSummary` 是**唯一读点**，L4 也走它）。
 * 5. **入库前逐条校验**：路径必须在**本次候选快照**里、当前索引哈希必须没变、
 *    分类必须在白名单、摘要非空且不超长；被丢的**如实回报 `dropped[]`**。
 *
 * ## ⚠️ 与 plan 原文的两处偏离（都写进 plan §4.22）
 *
 * · plan 写「候选集 = L1 标出的可疑项 + 本轮新增/变更文件」。本实现收敛为
 *   「**未分类或内容已变的非成稿文件**」—— 已分类且内容没变的 L1 可疑项不再重复烧 token，
 *   而 L1 能零成本判掉的项直接排除。
 * · plan Q6 / §9.1 A2 写「L2 用最便宜档模型」。仓库**没有档位目录**
 *   ⇒ 与 L4 同款：用用户当前激活的模型，并**如实记录 `model`**（不声称档位）。
 *
 * @module server/commands/space-ai-classify
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { resolveSpaceRoot } from './space';
import { loadSpaceIndexRows, type SpaceIndexRow } from './space-links';
import { deriveSpaceMaturity } from './space-rating';
import { isTempArtifact } from './space-organize';
import { SPACE_AI_DEFAULT_FREQUENCY } from './space-ai-settings';
import { deriveSpaceFileTitle, readSpaceFileExcerpt } from './space-ai-text';

/* ───────────────────────────── 常量 ───────────────────────────── */

/** 分类白名单（不在表里的一律丢弃）。 */
export const SPACE_AI_CLASSIFY_CATEGORIES = [
  'note',
  'reference',
  'draft',
  'meeting',
  'project',
  'other',
] as const;
export type SpaceAiClassifyCategory = (typeof SPACE_AI_CLASSIFY_CATEGORIES)[number];

export const SPACE_AI_CLASSIFY_TRIGGERS = ['manual', 'auto'] as const;
export type SpaceAiClassifyTrigger = (typeof SPACE_AI_CLASSIFY_TRIGGERS)[number];

/** 单次送进模型的候选上限（超出 ⇒ 排队到下次，如实计入 `skippedCount`）。 */
export const SPACE_AI_CLASSIFY_MAX_FILES = 40;
/** 送进模型的摘录长度（**不灌全文**）。 */
export const SPACE_AI_CLASSIFY_EXCERPT_CHARS = 400;
/** 落库的一句话摘要长度上限。 */
export const SPACE_AI_CLASSIFY_SUMMARY_CHARS = 240;
/** 每文件送进模型的大纲 / 标签数上限（脚本也读 `budget`，不写死）。 */
export const SPACE_AI_CLASSIFY_MAX_HEADINGS = 8;
export const SPACE_AI_CLASSIFY_MAX_TAGS = 8;
/** 建议给模型的输出上限（token）。 */
export const SPACE_AI_CLASSIFY_MAX_OUTPUT_TOKENS = 2000;
/** `running` 超过这个时长就当**中断**（进程退出 / 超时），不再阻塞下一次。 */
export const SPACE_AI_CLASSIFY_RUNNING_STALE_MS = 60 * 60 * 1000;

/* ───────────────────────────── 类型 ───────────────────────────── */

export interface SpaceAiL2Settings {
  enabled: boolean;
  updatedAt: string | null;
}

export interface SpaceAiClassifyExcluded {
  /** 成稿（只读，永不进候选）。 */
  final: number;
  /** 空文件（L1 `empty` 已覆盖）。 */
  empty: number;
  /** 临时产物（L1 `temp-artifact` 已覆盖）。 */
  tempArtifact: number;
  /** 用户自己标了「无用」。 */
  ratedUseless: number;
  /** 索引里没有 `content_hash` ⇒ 无法判新鲜，**不**进候选（否则每小时重烧）。 */
  unhashable: number;
}

export interface SpaceAiClassifyInputFile {
  path: string;
  title: string;
  headings: string[];
  tags: string[];
  /** 开头一段（≤ `SPACE_AI_CLASSIFY_EXCERPT_CHARS`）；非纯文本文件为空串。 */
  excerpt: string;
}

export interface SpaceAiClassifyBeginResult {
  /** `null` = 没建运行（`reason` 说明为什么）。 */
  runId: string | null;
  reason?: string;
  rootPath: string;
  trigger: SpaceAiClassifyTrigger;
  input: { files: SpaceAiClassifyInputFile[] };
  stats: {
    fileCount: number;
    skippedCount: number;
    excluded: SpaceAiClassifyExcluded;
  };
  budget: {
    maxFiles: number;
    excerptChars: number;
    summaryChars: number;
    maxHeadings: number;
    maxTags: number;
    maxOutputTokens: number;
  };
}

export interface SpaceAiClassifyFinishResult {
  runId: string;
  status: 'done' | 'failed' | 'skipped';
  saved: number;
  dropped: Array<{ index: number; reason: string }>;
}

export interface SpaceAiClassifyRunRow {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  tokensUsed: number | null;
  fileCount: number;
  skippedCount: number;
  savedCount: number;
  droppedCount: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SpaceAiClassifyStatus {
  enabled: boolean;
  /** 索引里的文件总数。 */
  total: number;
  /** 已有**新鲜**缓存摘要的文件数。 */
  classified: number;
  /** 候选数（未分类或内容已变；**未截断**）。 */
  pending: number;
  excluded: SpaceAiClassifyExcluded;
  lastRun: SpaceAiClassifyRunRow | null;
}

export interface SpaceAiClassifyRunsListResult {
  runs: SpaceAiClassifyRunRow[];
}

/* ───────────────────────────── 缓存摘要（唯一读点） ───────────────────────────── */

interface CachedSummaryRow {
  content_hash: string | null;
  summary: string | null;
}

/**
 * 缓存摘要**是否新鲜** —— 唯一判据（单行读与批量读共用，避免两套口径）。
 *
 * `indexHash` 为空 ⇒ 永远不新鲜（无法判新鲜就不许把旧摘要当真）。
 */
function summaryIsFresh(row: CachedSummaryRow | undefined, indexHash: string | null): boolean {
  if (!row || !indexHash) return false;
  if (row.content_hash !== indexHash) return false;
  return typeof row.summary === 'string' && row.summary.trim().length > 0;
}

/**
 * 读一个文件的**新鲜**缓存摘要；不新鲜 / 没有 ⇒ `null`。
 *
 * ⭐ L4 的 `readSummary()` 也只能调它（缓存摘要的**唯一读点**）。
 */
export function readCachedSummary(
  root: string,
  filePath: string,
  contentHash: string | null,
): string | null {
  if (!contentHash) return null;
  const row = getMainDb()
    .prepare('SELECT content_hash, summary FROM kb_ai_summaries WHERE root_path = ? AND file_path = ?')
    .get(root, filePath) as CachedSummaryRow | undefined;
  return summaryIsFresh(row, contentHash) ? row!.summary!.trim() : null;
}

function loadCachedSummaryMap(root: string): Map<string, CachedSummaryRow> {
  const rows = getMainDb()
    .prepare('SELECT file_path, content_hash, summary FROM kb_ai_summaries WHERE root_path = ?')
    .all(root) as Array<{ file_path: string; content_hash: string | null; summary: string | null }>;
  const map = new Map<string, CachedSummaryRow>();
  for (const r of rows) {
    map.set(r.file_path, { content_hash: r.content_hash, summary: r.summary });
  }
  return map;
}

/* ───────────────────────────── 候选集 ───────────────────────────── */

interface Candidate {
  path: string;
  contentHash: string;
  mtimeMs: number;
}

interface Selection {
  candidates: Candidate[];
  excluded: SpaceAiClassifyExcluded;
  total: number;
  classified: number;
}

function emptyExcluded(): SpaceAiClassifyExcluded {
  return { final: 0, empty: 0, tempArtifact: 0, ratedUseless: 0, unhashable: 0 };
}

/**
 * 候选集 —— **未分类或内容已变的非成稿文件**（见模块头硬约束 2 / 3）。
 *
 * 排序：`mtimeMs` 降序（新改的优先），同刻按路径（稳定可复现）。
 */
function selectCandidates(root: string, rows: SpaceIndexRow[]): Selection {
  const cached = loadCachedSummaryMap(root);
  const excluded = emptyExcluded();
  const candidates: Candidate[] = [];
  let classified = 0;

  for (const row of rows) {
    if (deriveSpaceMaturity(row.rating, row.frontmatterStatus) === 'final') {
      excluded.final++;
      continue;
    }
    if (row.size === 0) {
      excluded.empty++;
      continue;
    }
    if (isTempArtifact(row.filePath)) {
      excluded.tempArtifact++;
      continue;
    }
    if (row.rating === 'useless') {
      excluded.ratedUseless++;
      continue;
    }
    if (!row.contentHash) {
      excluded.unhashable++;
      continue;
    }
    if (summaryIsFresh(cached.get(row.filePath), row.contentHash)) {
      classified++;
      continue;
    }
    candidates.push({ path: row.filePath, contentHash: row.contentHash, mtimeMs: row.mtimeMs });
  }

  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.path.localeCompare(b.path));
  return { candidates, excluded, total: rows.length, classified };
}

/* ───────────────────────────── 开关 ───────────────────────────── */

export function spaceAiL2Get(): SpaceAiL2Settings {
  const row = getMainDb()
    .prepare('SELECT l2_enabled, updated_at FROM space_ai_settings WHERE id = 1')
    .get() as { l2_enabled: number; updated_at: string } | undefined;
  if (!row) return { enabled: false, updatedAt: null };
  return { enabled: row.l2_enabled === 1, updatedAt: row.updated_at ?? null };
}

export function spaceAiL2Set(args: Record<string, unknown>): SpaceAiL2Settings {
  const raw = args.enabled;
  if (typeof raw !== 'boolean') {
    throw new Error(`space_ai_l2_set: enabled 必须是 boolean，收到 ${String(raw)}`);
  }
  const updatedAt = nowRfc3339();
  getMainDb()
    .prepare(
      `INSERT INTO space_ai_settings (id, frequency, l2_enabled, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET l2_enabled = excluded.l2_enabled, updated_at = excluded.updated_at`,
    )
    .run(SPACE_AI_DEFAULT_FREQUENCY, raw ? 1 : 0, updatedAt);
  return { enabled: raw, updatedAt };
}

/* ───────────────────────────── 运行记录 ───────────────────────────── */

interface ClassifyRunDbRow {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  tokens_used: number | null;
  file_count: number;
  skipped_count: number;
  saved_count: number;
  dropped_count: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

function toRunRow(r: ClassifyRunDbRow): SpaceAiClassifyRunRow {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    model: r.model,
    tokensUsed: r.tokens_used,
    fileCount: r.file_count,
    skippedCount: r.skipped_count,
    savedCount: r.saved_count,
    droppedCount: r.dropped_count,
    error: r.error,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

/** 把卡在 `running` 的陈旧运行标成失败（进程退出 / 超时），否则会永远挡住下一次。 */
export function failStaleClassifyRuns(nowMs: number): number {
  const cutoff = new Date(nowMs - SPACE_AI_CLASSIFY_RUNNING_STALE_MS).toISOString();
  const res = getMainDb()
    .prepare(
      `UPDATE kb_ai_classify_runs
          SET status = 'failed', error = '运行中断（进程退出或超时）', finished_at = ?
        WHERE status = 'running' AND started_at < ?`,
    )
    .run(new Date(nowMs).toISOString(), cutoff);
  return Number(res.changes ?? 0);
}

/** `space_ai_classify_runs_list` —— 运行记录（可回看）。 */
export function spaceAiClassifyRunsList(
  args?: Record<string, unknown>,
): SpaceAiClassifyRunsListResult {
  const rawLimit = args?.limit;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), 200)
      : 20;
  const rows = getMainDb()
    .prepare('SELECT * FROM kb_ai_classify_runs ORDER BY started_at DESC LIMIT ?')
    .all(limit) as ClassifyRunDbRow[];
  return { runs: rows.map(toRunRow) };
}

/* ───────────────────────────── begin ───────────────────────────── */

/**
 * `space_ai_classify_begin` —— 建一条 `running` 记录，并回**送给模型的输入**。
 *
 * **不接 `root`**（永远只对 `resolveSpaceRoot()` 生效，与索引同一条规矩）。
 * 没候选 / 已有运行在飞 ⇒ **不建记录**，回 `runId: null` + `reason`
 * （空跑会把「上一次运行」推后，也会堆垃圾行）。
 */
export function spaceAiClassifyBegin(args: Record<string, unknown>): SpaceAiClassifyBeginResult {
  const rawTrigger = args.trigger;
  if (
    typeof rawTrigger !== 'string' ||
    !(SPACE_AI_CLASSIFY_TRIGGERS as readonly string[]).includes(rawTrigger)
  ) {
    throw new Error(
      `space_ai_classify_begin: trigger 必须是 ${SPACE_AI_CLASSIFY_TRIGGERS.join(' / ')}，收到 ${String(rawTrigger)}`,
    );
  }
  const trigger = rawTrigger as SpaceAiClassifyTrigger;
  const root = resolveSpaceRoot();
  const db = getMainDb();
  const nowMs = Date.now();
  failStaleClassifyRuns(nowMs);

  const budget = {
    maxFiles: SPACE_AI_CLASSIFY_MAX_FILES,
    excerptChars: SPACE_AI_CLASSIFY_EXCERPT_CHARS,
    summaryChars: SPACE_AI_CLASSIFY_SUMMARY_CHARS,
    maxHeadings: SPACE_AI_CLASSIFY_MAX_HEADINGS,
    maxTags: SPACE_AI_CLASSIFY_MAX_TAGS,
    maxOutputTokens: SPACE_AI_CLASSIFY_MAX_OUTPUT_TOKENS,
  };
  const empty = (reason: string): SpaceAiClassifyBeginResult => ({
    runId: null,
    reason,
    rootPath: root,
    trigger,
    input: { files: [] },
    stats: { fileCount: 0, skippedCount: 0, excluded: emptyExcluded() },
    budget,
  });

  const running = db
    .prepare("SELECT id FROM kb_ai_classify_runs WHERE status = 'running' LIMIT 1")
    .get() as { id: string } | undefined;
  if (running) return empty('already-running');

  const rows = loadSpaceIndexRows(root);
  const sel = selectCandidates(root, rows);
  if (sel.candidates.length === 0) return empty('no-candidates');

  const picked = sel.candidates.slice(0, SPACE_AI_CLASSIFY_MAX_FILES);
  const skippedCount = sel.candidates.length - picked.length;
  const byPath = new Map(rows.map((r) => [r.filePath, r] as const));
  const files: SpaceAiClassifyInputFile[] = picked.map((c) => {
    const row = byPath.get(c.path)!;
    return {
      path: c.path,
      title: deriveSpaceFileTitle(row),
      headings: row.headings.slice(0, budget.maxHeadings).map((h) => h.text.slice(0, 80)),
      tags: row.tags.slice(0, budget.maxTags),
      excerpt: readSpaceFileExcerpt(root, c.path, SPACE_AI_CLASSIFY_EXCERPT_CHARS),
    };
  });

  const runId = randomUUID();
  const startedAt = new Date(nowMs).toISOString();
  db.prepare(
    `INSERT INTO kb_ai_classify_runs
       (id, root_path, trigger, status, file_count, skipped_count, candidates_json, started_at)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`,
  ).run(
    runId,
    root,
    trigger,
    files.length,
    skippedCount,
    JSON.stringify(picked.map((c) => ({ path: c.path, contentHash: c.contentHash }))),
    startedAt,
  );

  return {
    runId,
    rootPath: root,
    trigger,
    input: { files },
    stats: { fileCount: files.length, skippedCount, excluded: sel.excluded },
    budget,
  };
}

/* ───────────────────────────── finish ───────────────────────────── */

interface ValidatedItem {
  path: string;
  category: SpaceAiClassifyCategory;
  summary: string;
  contentHash: string;
}

function parseCandidates(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return map;
    for (const item of v) {
      if (!item || typeof item !== 'object') continue;
      const p = (item as { path?: unknown }).path;
      const h = (item as { contentHash?: unknown }).contentHash;
      if (typeof p === 'string' && typeof h === 'string') map.set(p, h);
    }
  } catch {
    /* 坏 JSON ⇒ 空快照 ⇒ 全部条目都会被 `not-a-candidate` 丢掉（fail-closed） */
  }
  return map;
}

/**
 * `space_ai_classify_finish` —— 把模型回来的分类**逐条校验后**入库，并结束这次运行。
 *
 * `error` 非空 ⇒ 这次运行记为失败（**不留分类**）。
 */
export function spaceAiClassifyFinish(args: Record<string, unknown>): SpaceAiClassifyFinishResult {
  const runId = args.runId;
  if (typeof runId !== 'string' || !runId) {
    throw new Error('space_ai_classify_finish: runId 必须是非空字符串');
  }
  const db = getMainDb();
  const run = db
    .prepare('SELECT id, status, root_path, candidates_json FROM kb_ai_classify_runs WHERE id = ?')
    .get(runId) as
    | { id: string; status: string; root_path: string; candidates_json: string }
    | undefined;
  if (!run) throw new Error(`space_ai_classify_finish: 找不到运行 ${runId}`);
  if (run.status !== 'running') {
    throw new Error(`space_ai_classify_finish: 运行 ${runId} 已是 ${run.status}，不能重复结束`);
  }

  const finishedAt = new Date().toISOString();
  const errorText = typeof args.error === 'string' && args.error.trim() ? args.error.trim() : null;
  const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : null;
  // ⚠️ 上游没回报 usage ⇒ null，**不许写 0 冒充**
  const tokensUsed =
    typeof args.tokensUsed === 'number' && Number.isFinite(args.tokensUsed) && args.tokensUsed >= 0
      ? Math.round(args.tokensUsed)
      : null;

  if (args.status !== undefined && args.status !== 'skipped') {
    throw new Error(`space_ai_classify_finish: status 只允许 'skipped'，收到 ${String(args.status)}`);
  }
  if (args.status === 'skipped') {
    db.prepare(
      `UPDATE kb_ai_classify_runs SET status = 'skipped', error = ?, model = ?, tokens_used = ?,
              finished_at = ? WHERE id = ?`,
    ).run(errorText, model, tokensUsed, finishedAt, runId);
    return { runId, status: 'skipped', saved: 0, dropped: [] };
  }
  if (errorText) {
    db.prepare(
      `UPDATE kb_ai_classify_runs SET status = 'failed', error = ?, model = ?, tokens_used = ?,
              finished_at = ? WHERE id = ?`,
    ).run(errorText, model, tokensUsed, finishedAt, runId);
    return { runId, status: 'failed', saved: 0, dropped: [] };
  }

  const snapshot = parseCandidates(run.candidates_json);
  const rows = loadSpaceIndexRows(run.root_path);
  const currentHash = new Map(rows.map((r) => [r.filePath, r.contentHash] as const));
  const finals = new Set(
    rows
      .filter((r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) === 'final')
      .map((r) => r.filePath),
  );

  const rawItems = Array.isArray(args.items) ? args.items : [];
  const dropped: Array<{ index: number; reason: string }> = [];
  const accepted: ValidatedItem[] = [];
  const seen = new Set<string>();

  rawItems.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      dropped.push({ index, reason: 'not-an-object' });
      return;
    }
    const r = raw as Record<string, unknown>;
    const path = typeof r.path === 'string' ? r.path.trim() : '';
    if (!path) {
      dropped.push({ index, reason: 'missing-path' });
      return;
    }
    const categoryRaw = r.category;
    if (
      typeof categoryRaw !== 'string' ||
      !(SPACE_AI_CLASSIFY_CATEGORIES as readonly string[]).includes(categoryRaw)
    ) {
      dropped.push({ index, reason: `unknown-category:${String(categoryRaw)}` });
      return;
    }
    const summaryRaw = typeof r.summary === 'string' ? r.summary.replace(/\s+/g, ' ').trim() : '';
    if (!summaryRaw) {
      dropped.push({ index, reason: 'missing-summary' });
      return;
    }
    if (summaryRaw.length > SPACE_AI_CLASSIFY_SUMMARY_CHARS) {
      dropped.push({ index, reason: 'summary-too-long' });
      return;
    }
    // ⭐ 路径必须来自**本次候选快照**（模型回显的路径一律不采信）
    const snapshotHash = snapshot.get(path);
    if (snapshotHash === undefined) {
      dropped.push({ index, reason: 'not-a-candidate' });
      return;
    }
    if (!currentHash.has(path)) {
      dropped.push({ index, reason: 'unknown-file' });
      return;
    }
    // 分类期间文件被改 ⇒ 丢（否则缓存摘要会挂在一个已经不匹配的内容上）
    if (currentHash.get(path) !== snapshotHash) {
      dropped.push({ index, reason: 'stale-hash' });
      return;
    }
    // 期间被用户标成成稿 ⇒ 丢（成稿只读）
    if (finals.has(path)) {
      dropped.push({ index, reason: 'final-readonly' });
      return;
    }
    if (seen.has(path)) {
      dropped.push({ index, reason: 'duplicate' });
      return;
    }
    seen.add(path);
    accepted.push({
      path,
      category: categoryRaw as SpaceAiClassifyCategory,
      summary: summaryRaw,
      contentHash: snapshotHash,
    });
  });

  const now = nowRfc3339();
  db.exec('BEGIN');
  try {
    const ins = db.prepare(
      `INSERT INTO kb_ai_summaries
         (root_path, file_path, content_hash, category, summary, model, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(root_path, file_path) DO UPDATE SET
         content_hash = excluded.content_hash,
         category     = excluded.category,
         summary      = excluded.summary,
         model        = excluded.model,
         updated_at   = excluded.updated_at`,
    );
    for (const it of accepted) {
      ins.run(run.root_path, it.path, it.contentHash, it.category, it.summary, model, now);
    }
    db.prepare(
      `UPDATE kb_ai_classify_runs
          SET status = 'done', model = ?, tokens_used = ?, saved_count = ?, dropped_count = ?,
              finished_at = ?
        WHERE id = ?`,
    ).run(model, tokensUsed, accepted.length, dropped.length, finishedAt, runId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { runId, status: 'done', saved: accepted.length, dropped };
}

/* ───────────────────────────── status ───────────────────────────── */

/**
 * `space_ai_classify_status` —— 覆盖率 + 候选数 + 最近一次运行。
 *
 * ⭐ 渲染侧 cron 的**唯一**「该不该跑」判据：`enabled && pending > 0`。
 */
export function spaceAiClassifyStatus(): SpaceAiClassifyStatus {
  const root = resolveSpaceRoot();
  const rows = loadSpaceIndexRows(root);
  const sel = selectCandidates(root, rows);
  const last = getMainDb()
    .prepare('SELECT * FROM kb_ai_classify_runs ORDER BY started_at DESC LIMIT 1')
    .get() as ClassifyRunDbRow | undefined;
  return {
    enabled: spaceAiL2Get().enabled,
    total: sel.total,
    classified: sel.classified,
    pending: sel.candidates.length,
    excluded: sel.excluded,
    lastRun: last ? toRunRow(last) : null,
  };
}
