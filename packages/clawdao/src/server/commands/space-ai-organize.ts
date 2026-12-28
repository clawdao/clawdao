/**
 * `space_ai_*` —— **L4 AI 整理**（plan 166 W2-6 / D12）。
 *
 * ## 它是什么
 *
 * D12 四层闸门里唯一**要调模型**的那一层：周期性（每周 / 每月）或手动跑一次，
 * 读**索引元数据 + 短摘要**，产出**提案**（不是动作）。
 *
 * | 层 | 做什么 | 模型成本 | 默认 |
 * |---|---|---|---|
 * | L1 规则层 | 空文件 / 重复 / 临时产物 / 孤立草稿 / 标了无用 | 零 | ✅ 开 |
 * | L2 轻量分类 | 候选集分类与摘要 | 小 | ❌ 关 |
 * | L3 深度整理 | 主题归并 / 结构建议 | 大 | ❌ 仅手动 |
 * | **L4（本模块）** | 周期或手动的 LLM 整理，产出提案 | 中（有预算上限） | ⏱ 每周 / 每月 |
 *
 * ## ⭐ 四条硬约束（缺一条就是「AI 自作主张改用户内容」）
 *
 * 1. **只出提案，不落盘。** 本模块**不写任何文件**；应用提案在
 *    `space-ai-apply.ts`（接受之后、逐条触发）。
 * 2. **成稿只读。** 成稿可以当**锚点**出现在输入里（`readOnly: true`），
 *    但任何**会改文件**的提案只要碰到成稿，就在入库前被丢掉（`final-readonly`）。
 *    判定复用 `deriveSpaceMaturity()`（唯一实现）。
 * 3. **输入不含全文。** 每个文件只给 `summary`（≤ `SPACE_AI_SUMMARY_CHARS`）+
 *    前几个标题 / 标签 / 链接。候选数有上限，超出的**如实计入 `skippedCount`**（排队到下次）。
 * 4. **提案入库前逐条校验**（kind 白名单 / 文件必须在索引里 / 载荷形状 / 去重 / 条数上限），
 *    被丢掉的**如实回报 `dropped[]`**（带原因），不悄悄吞。
 *
 * ## ⚠️ 三条容易踩的规矩
 *
 * 1. **`tokens_used` 可为 NULL**：上游 provider 不一定回报 usage ⇒ **不许写 0 冒充**。
 * 2. **`actionable` 是服务端真值**：哪些 kind 能一键应用由 `SPACE_AI_ACTIONABLE_KINDS` 决定，
 *    渲染侧不许自己判断（否则面板与工具层两套口径）。
 * 3. **周期只在应用开着时触发**：cron 只发 bus 事件，凭据在渲染侧 ⇒ 应用关闭时不跑。
 *    频率门（`space_ai_due`）在**服务端**算，渲染侧只负责「due 就跑」。
 *
 * @module server/commands/space-ai-organize
 */

import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { extname } from 'path';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { resolvePath } from './fs-path';
import { resolveSpaceRoot } from './space';
import { loadSpaceIndexRows, type SpaceIndexRow } from './space-links';
import { deriveSpaceMaturity } from './space-rating';
import { failStaleRunningRuns } from './space-ai-settings';
import { readCachedSummary } from './space-ai-classify';
import { deriveSpaceFileTitle, readSpaceFileExcerpt } from './space-ai-text';
// ⭐ v1.0.38 —— 候选排序（独立模块，见它的文件头）
import {
  sortByPriority,
  buildPriorityContext,
  takeWithinPromptBudget,
  tidyFileLine,
  type PriorityContext,
} from './space-ai-candidates';
// ⭐ v1.0.38 —— 触发方式 + 输入预算已抽到独立模块（800 行硬阈值）；
//   本文件继续**转出**这些名字，既有调用方 / 测试的 import 面不变。
export * from './space-ai-budget';
import {
  SPACE_AI_TRIGGERS,
  SPACE_AI_MAX_TAGS, // 单条提案的标签数上限（与输入预算共用同一个常量）
  budgetForTrigger,
  shallowBudget,
  type SpaceAiBudget,
  type SpaceAiTrigger,
} from './space-ai-budget';
import { isUnderTempDir } from './space-organize';

/* ───────────────────────────── 常量 ───────────────────────────── */

/** 提案种类（白名单）—— 不在表里的 kind 一律丢弃。 */
export const SPACE_AI_PROPOSAL_KINDS = [
  'add-tags', // 补标签（可一键应用）
  'create-topic-page', // 新建主题摘要页（可一键应用）
  'trash-files', // ⭐ v1.0.38：建议移入垃圾箱（可一键应用；30 天可还原）
  'fix-broken-link', // 断链修复（仅提示：目标有歧义，自动改写风险高）
  'merge-files', // 归并建议（仅提示：移动文件要用户自己确认）
  'flag-duplicate', // 与成稿重复（仅提示）
  'flag-orphan-topic', // 孤立主题（仅提示）
] as const;
export type SpaceAiProposalKind = (typeof SPACE_AI_PROPOSAL_KINDS)[number];

/** ⭐ 能一键应用的 kind（唯一真值；渲染侧读 `actionable` 列，不自己判断）。 */
export const SPACE_AI_ACTIONABLE_KINDS: readonly SpaceAiProposalKind[] = [
  'add-tags',
  'create-topic-page',
  'trash-files',
];

/** 单次运行最多留多少条提案（超出 ⇒ 丢弃并如实回报）。 */
export const SPACE_AI_MAX_PROPOSALS = 20;

export const SPACE_AI_TITLE_MAX_CHARS = 120;
export const SPACE_AI_REASON_MAX_CHARS = 500;
export const SPACE_AI_TAG_MAX_CHARS = 32;
export const SPACE_AI_BODY_MAX_CHARS = 4000;
export const SPACE_AI_PAYLOAD_MAX_CHARS = 2000;

/* ───────────────────────────── 类型 ───────────────────────────── */

export interface SpaceAiInputFile {
  path: string;
  title: string;
  /** 短摘要（≤ `SPACE_AI_SUMMARY_CHARS`）；非纯文本文件为空串；**浅处理恒为空串**。 */
  summary: string;
  headings: string[];
  tags: string[];
  links: string[];
  rating: string | null;
  maturity: string;
  /** 成稿 ⇒ true：只能当锚点引用，**任何会改它的提案都会被丢**。 */
  readOnly: boolean;
  /** ⭐ v1.0.38 浅处理元数据（不读盘就能算 ⇒ 零额外 IO）。 */
  size: number;
  /** 距上次修改多少天（`mtime_ms` 缺失 ⇒ 0）。 */
  ageDays: number;
  /** 路径的目录段是否命中临时目录白名单（`.work`/`raw`/`tmp`…）。 */
  tempDir: boolean;
  /** 被空间里别的文件链进来的次数。 */
  inLinks: number;
  /** 出链次数（含未解析的 `[[还没建的页]]`）。 */
  outLinks: number;
}

export interface SpaceAiRunBeginResult {
  runId: string;
  rootPath: string;
  trigger: SpaceAiTrigger;
  input: { files: SpaceAiInputFile[] };
  stats: { fileCount: number; finalCount: number; skippedCount: number };
  budget: SpaceAiBudget;
}

export interface SpaceAiProposalInput {
  kind: string;
  title: string;
  reason: string;
  files: string[];
  payload: Record<string, unknown>;
}

export interface SpaceAiRunFinishResult {
  runId: string;
  status: 'done' | 'failed' | 'skipped';
  saved: number;
  dropped: Array<{ index: number; reason: string }>;
}

export interface SpaceAiRunRow {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  tokensUsed: number | null;
  fileCount: number;
  skippedCount: number;
  finalCount: number;
  proposalCount: number;
  droppedCount: number;
  appliedCount: number;
  error: string | null;
  note: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SpaceAiProposalRow {
  id: string;
  runId: string;
  kind: string;
  actionable: boolean;
  status: string;
  title: string;
  reason: string;
  files: string[];
  payload: Record<string, unknown>;
  result: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface SpaceAiRunsListResult {
  runs: SpaceAiRunRow[];
}

export interface SpaceAiProposalsListResult {
  proposals: SpaceAiProposalRow[];
}

/* ───────────────────────────── 输入构造 ───────────────────────────── */

/**
 * 短摘要 —— **优先用 L2 的缓存摘要**（hash 一致才算数），否则回落首段截断。
 *
 * ⭐ 缓存摘要的读点只有一个（`readCachedSummary`）；本函数仍按**本次预算**截断
 *   （缓存摘要最长 240 字符，deep 要 400、标准只要 160）。
 */
function readSummary(root: string, row: SpaceIndexRow, maxChars: number): string {
  const cached = readCachedSummary(root, row.filePath, row.contentHash);
  if (cached) return cached.slice(0, maxChars);
  return readSpaceFileExcerpt(root, row.filePath, maxChars);
}

function toInputFile(
  root: string,
  row: SpaceIndexRow,
  budget: SpaceAiBudget,
  ctx: PriorityContext,
): SpaceAiInputFile {
  const maturity = deriveSpaceMaturity(row.rating, row.frontmatterStatus);
  const ageDays =
    row.mtimeMs > 0 ? Math.max(0, Math.floor((ctx.nowMs - row.mtimeMs) / (24 * 60 * 60 * 1000))) : 0;
  return {
    path: row.filePath,
    title: deriveSpaceFileTitle(row),
    // ⭐ 浅处理（summaryChars = 0）**不读盘**：省 token 的同时省 IO。
    summary: budget.summaryChars > 0 ? readSummary(root, row, budget.summaryChars) : '',
    headings: row.headings
      .slice(0, budget.maxHeadings)
      .map((h) => h.text.slice(0, 80)),
    tags: row.tags.slice(0, budget.maxTags),
    links: row.links.slice(0, budget.maxLinks).map((l) => l.target.slice(0, 120)),
    rating: row.rating,
    maturity,
    readOnly: maturity === 'final',
    size: row.size,
    ageDays,
    tempDir: isUnderTempDir(row.filePath),
    inLinks: ctx.inCount.get(row.filePath) ?? 0,
    outLinks: ctx.outCount.get(row.filePath) ?? 0,
  };
}

/**
 * `space_ai_run_begin` —— 建一条 `running` 记录，并回**送给模型的输入**。
 *
 * **不接 `root`**（永远只对 `resolveSpaceRoot()` 生效，与索引同一条规矩）。
 */
export function spaceAiRunBegin(args: Record<string, unknown>): SpaceAiRunBeginResult {
  const rawTrigger = args.trigger;
  if (typeof rawTrigger !== 'string' || !(SPACE_AI_TRIGGERS as readonly string[]).includes(rawTrigger)) {
    throw new Error(
      `space_ai_run_begin: trigger 必须是 ${SPACE_AI_TRIGGERS.join(' / ')}，收到 ${String(rawTrigger)}`,
    );
  }
  const trigger = rawTrigger as SpaceAiTrigger;
  const root = resolveSpaceRoot();
  const db = getMainDb();
  const nowMs = Date.now();
  failStaleRunningRuns(nowMs);

  const running = db
    .prepare("SELECT id FROM kb_ai_runs WHERE status = 'running' LIMIT 1")
    .get() as { id: string } | undefined;
  if (running) {
    throw new Error(`space_ai_run_begin: 已有正在进行的整理（${running.id}）`);
  }

  // ⭐ v1.0.38 —— `shallow` 是**可选**键：只有 sidecar 内部的 prepare / dispatch 传
  //   （整理员路径要「浅处理」省 token）；web 直跑路径不传 ⇒ 走标准预算。
  const shallow = args.shallow !== undefined ? args.shallow === true : false;
  const budget = shallow ? shallowBudget(trigger) : budgetForTrigger(trigger);
  const rows = loadSpaceIndexRows(root);
  const finalCount = rows.filter(
    (r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) === 'final',
  ).length;
  // ⭐ v1.0.38 —— **按收益排序后再截断**（旧实现是 `rows.slice(0, maxFiles)` 按字典序，
  //   空间超过上限时永远只看最前面那批）。排序只决定「先看谁」，不产出任何建议。
  const ctx = buildPriorityContext(rows, nowMs);
  const ordered = sortByPriority(rows, ctx);
  // ⭐⭐ 真机 2026-12-08：候选数上限**不等于**体积上限 —— 649 个候选的任务说明 ≈ 18.3 万 token，
  //   直接挤爆本地 6.5 万窗口的模型。⇒ 这里按「条数上限 + 字符上限」双闸门取，
  //   超出的**如实计入 skippedCount** 排队到下次（不许悄悄丢）。
  //   ⚠️ 用**惰性**迭代器：标准/deep 档的 `toInputFile` 会读盘取摘要，
  //   预算之外的候选**一个都不该读**（否则大空间白读几百个文件）。
  const lazyFiles = (function* () {
    for (const row of ordered) yield toInputFile(root, row, budget, ctx);
  })();
  const files = takeWithinPromptBudget(
    lazyFiles,
    (f) => tidyFileLine(f).length + 1,
    budget.maxFiles,
  );
  const skippedCount = rows.length - files.length;

  const runId = randomUUID();
  const startedAt = new Date(nowMs).toISOString();
  db.prepare(
    `INSERT INTO kb_ai_runs
       (id, trigger, status, file_count, skipped_count, final_count, started_at)
     VALUES (?, ?, 'running', ?, ?, ?, ?)`,
  ).run(runId, trigger, files.length, skippedCount, finalCount, startedAt);

  return {
    runId,
    rootPath: root,
    trigger,
    input: { files },
    stats: { fileCount: files.length, finalCount, skippedCount },
    budget,
  };
}

/* ───────────────────────────── 提案校验与入库 ───────────────────────────── */

interface ValidatedProposal {
  kind: SpaceAiProposalKind;
  actionable: boolean;
  title: string;
  reason: string;
  files: string[];
  payload: Record<string, unknown>;
}

interface ValidationContext {
  root: string;
  /** 索引里的相对路径集合。 */
  known: Set<string>;
  /** 相对路径 → 是否成稿。 */
  finals: Set<string>;
}

function asTrimmedString(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t) return null;
  return t.slice(0, max);
}

function validateProposal(
  raw: unknown,
  ctx: ValidationContext,
): { ok: true; value: ValidatedProposal } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'not-an-object' };
  }
  const r = raw as Record<string, unknown>;

  const kindRaw = r.kind;
  if (typeof kindRaw !== 'string' || !(SPACE_AI_PROPOSAL_KINDS as readonly string[]).includes(kindRaw)) {
    return { ok: false, reason: `unknown-kind:${String(kindRaw)}` };
  }
  const kind = kindRaw as SpaceAiProposalKind;

  const title = asTrimmedString(r.title, SPACE_AI_TITLE_MAX_CHARS);
  if (!title) return { ok: false, reason: 'missing-title' };
  const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, SPACE_AI_REASON_MAX_CHARS) : '';

  const filesRaw = r.files;
  if (!Array.isArray(filesRaw) || filesRaw.length === 0) {
    return { ok: false, reason: 'missing-files' };
  }
  const files: string[] = [];
  for (const f of filesRaw) {
    if (typeof f !== 'string' || !f.trim()) return { ok: false, reason: 'bad-file-entry' };
    files.push(f.trim());
  }

  const payloadRaw = r.payload;
  const payload =
    payloadRaw && typeof payloadRaw === 'object' && !Array.isArray(payloadRaw)
      ? (payloadRaw as Record<string, unknown>)
      : {};

  if (kind === 'create-topic-page') {
    // 新建页的目标**不在索引里**，单独校验
    const path = asTrimmedString(payload.path, 200);
    const pageTitle = asTrimmedString(payload.title, SPACE_AI_TITLE_MAX_CHARS);
    const body = typeof payload.body === 'string' ? payload.body : null;
    if (!path || !pageTitle || body === null) return { ok: false, reason: 'bad-create-payload' };
    if (extname(path).toLowerCase() !== '.md') return { ok: false, reason: 'create-path-not-md' };
    if (body.length > SPACE_AI_BODY_MAX_CHARS) return { ok: false, reason: 'create-body-too-long' };
    let abs: string;
    try {
      abs = resolvePath(ctx.root, path);
    } catch {
      return { ok: false, reason: 'create-path-outside-root' };
    }
    try {
      readFileSync(abs, 'utf-8');
      return { ok: false, reason: 'create-path-exists' };
    } catch {
      /* 不存在 ⇒ 正常 */
    }
    return {
      ok: true,
      value: {
        kind,
        // ⭐ 唯一真值：`SPACE_AI_ACTIONABLE_KINDS`（写死 true 就成了第二份口径）
        actionable: SPACE_AI_ACTIONABLE_KINDS.includes(kind),
        title,
        reason,
        files: [path],
        payload: { path, title: pageTitle, body },
      },
    };
  }

  // 其余 kind：影响文件必须**都在索引里**
  for (const f of files) {
    if (!ctx.known.has(f)) return { ok: false, reason: `unknown-file:${f}` };
  }

  if (kind === 'trash-files') {
    // ⭐ v1.0.38 —— 建议移入垃圾箱（30 天可还原，不是永久删除）。
    //   成稿只读在这里**必须**成立：删成稿是唯一不可逆的伤害（垃圾箱也不该有它）。
    for (const f of files) {
      if (ctx.finals.has(f)) return { ok: false, reason: 'final-readonly' };
    }
    return {
      ok: true,
      value: {
        kind,
        actionable: SPACE_AI_ACTIONABLE_KINDS.includes(kind),
        title,
        reason,
        files,
        payload: {},
      },
    };
  }

  if (kind === 'add-tags') {
    // ⭐ 成稿只读：会改文件的提案碰到成稿 ⇒ 丢
    for (const f of files) {
      if (ctx.finals.has(f)) return { ok: false, reason: 'final-readonly' };
    }
    const tagsRaw = payload.tags;
    if (!Array.isArray(tagsRaw) || tagsRaw.length === 0) return { ok: false, reason: 'missing-tags' };
    const tags: string[] = [];
    for (const t of tagsRaw) {
      if (typeof t !== 'string') return { ok: false, reason: 'bad-tag-entry' };
      const clean = t.trim().replace(/[\r\n]+/g, ' ').slice(0, SPACE_AI_TAG_MAX_CHARS);
      if (!clean) return { ok: false, reason: 'empty-tag' };
      if (!tags.includes(clean)) tags.push(clean);
      if (tags.length > SPACE_AI_MAX_TAGS) return { ok: false, reason: 'too-many-tags' };
    }
    return {
      ok: true,
      value: {
        kind,
        // ⭐ 同上：唯一真值是 `SPACE_AI_ACTIONABLE_KINDS`
        actionable: SPACE_AI_ACTIONABLE_KINDS.includes(kind),
        title,
        reason,
        files,
        payload: { tags },
      },
    };
  }

  // 仅提示的 kind：载荷只要能序列化且不超长即可
  const serialized = JSON.stringify(payload);
  if (serialized.length > SPACE_AI_PAYLOAD_MAX_CHARS) {
    return { ok: false, reason: 'payload-too-long' };
  }
  return {
    ok: true,
    value: {
      kind,
      actionable: SPACE_AI_ACTIONABLE_KINDS.includes(kind),
      title,
      reason,
      files,
      payload,
    },
  };
}

/**
 * `space_ai_run_finish` —— 把模型回来的提案**逐条校验后**入库，并结束这次运行。
 *
 * `error` 非空 ⇒ 这次运行记为失败（**不留提案**）。
 */
export function spaceAiRunFinish(args: Record<string, unknown>): SpaceAiRunFinishResult {
  const runId = args.runId;
  if (typeof runId !== 'string' || !runId) {
    throw new Error('space_ai_run_finish: runId 必须是非空字符串');
  }
  const db = getMainDb();
  const run = db.prepare('SELECT id, status FROM kb_ai_runs WHERE id = ?').get(runId) as
    | { id: string; status: string }
    | undefined;
  if (!run) throw new Error(`space_ai_run_finish: 找不到运行 ${runId}`);
  if (run.status !== 'running') {
    throw new Error(`space_ai_run_finish: 运行 ${runId} 已是 ${run.status}，不能重复结束`);
  }

  const finishedAt = new Date().toISOString();
  const errorText = typeof args.error === 'string' && args.error.trim() ? args.error.trim() : null;
  const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : null;
  // ⚠️ 上游没回报 usage ⇒ null，**不许写 0 冒充**
  const tokensUsed =
    typeof args.tokensUsed === 'number' && Number.isFinite(args.tokensUsed) && args.tokensUsed >= 0
      ? Math.round(args.tokensUsed)
      : null;
  const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : null;

  // 「跳过」= 压根没调模型（典型：没有可用凭据）。它**不是失败** ——
  // 记成 failed 会让「模型没配好」与「模型调炸了」在运行记录里长得一样。
  if (args.status !== undefined && args.status !== 'skipped') {
    throw new Error(`space_ai_run_finish: status 只允许 'skipped'，收到 ${String(args.status)}`);
  }
  if (args.status === 'skipped') {
    db.prepare(
      `UPDATE kb_ai_runs SET status = 'skipped', error = ?, model = ?, tokens_used = ?,
              note = ?, finished_at = ? WHERE id = ?`,
    ).run(errorText, model, tokensUsed, note, finishedAt, runId);
    return { runId, status: 'skipped', saved: 0, dropped: [] };
  }

  if (errorText) {
    db.prepare(
      `UPDATE kb_ai_runs SET status = 'failed', error = ?, model = ?, tokens_used = ?,
              note = ?, finished_at = ? WHERE id = ?`,
    ).run(errorText, model, tokensUsed, note, finishedAt, runId);
    return { runId, status: 'failed', saved: 0, dropped: [] };
  }

  const rawProposals = Array.isArray(args.proposals) ? args.proposals : [];
  const root = resolveSpaceRoot();
  const rows = loadSpaceIndexRows(root);
  const ctx: ValidationContext = {
    root,
    known: new Set(rows.map((r) => r.filePath)),
    finals: new Set(
      rows
        .filter((r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) === 'final')
        .map((r) => r.filePath),
    ),
  };

  const dropped: Array<{ index: number; reason: string }> = [];
  const seen = new Set<string>();
  const accepted: ValidatedProposal[] = [];
  rawProposals.forEach((raw, index) => {
    if (accepted.length >= SPACE_AI_MAX_PROPOSALS) {
      dropped.push({ index, reason: 'too-many-proposals' });
      return;
    }
    const v = validateProposal(raw, ctx);
    if (!v.ok) {
      dropped.push({ index, reason: v.reason });
      return;
    }
    const fingerprint = `${v.value.kind}|${JSON.stringify(v.value.files)}|${JSON.stringify(v.value.payload)}`;
    if (seen.has(fingerprint)) {
      dropped.push({ index, reason: 'duplicate' });
      return;
    }
    seen.add(fingerprint);
    accepted.push(v.value);
  });

  const now = nowRfc3339();
  db.exec('BEGIN');
  try {
    const ins = db.prepare(
      `INSERT INTO kb_ai_proposals
         (id, run_id, kind, actionable, status, title, reason, files_json, payload_json, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    );
    for (const p of accepted) {
      ins.run(
        randomUUID(),
        runId,
        p.kind,
        p.actionable ? 1 : 0,
        p.title,
        p.reason,
        JSON.stringify(p.files),
        JSON.stringify(p.payload),
        now,
      );
    }
    db.prepare(
      `UPDATE kb_ai_runs
          SET status = 'done', model = ?, tokens_used = ?, note = ?,
              proposal_count = ?, dropped_count = ?, finished_at = ?
        WHERE id = ?`,
    ).run(model, tokensUsed, note, accepted.length, dropped.length, finishedAt, runId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { runId, status: 'done', saved: accepted.length, dropped };
}

/* ───────────────────────────── 列表 ───────────────────────────── */

interface RunDbRow {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  tokens_used: number | null;
  file_count: number;
  skipped_count: number;
  final_count: number;
  proposal_count: number;
  dropped_count: number;
  error: string | null;
  note: string | null;
  started_at: string;
  finished_at: string | null;
  applied_count: number;
}

function toRunRow(r: RunDbRow): SpaceAiRunRow {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    model: r.model,
    tokensUsed: r.tokens_used,
    fileCount: r.file_count,
    skippedCount: r.skipped_count,
    finalCount: r.final_count,
    proposalCount: r.proposal_count,
    droppedCount: r.dropped_count,
    appliedCount: r.applied_count,
    error: r.error,
    note: r.note,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

/** `space_ai_runs_list` —— 运行记录（可回看）。 */
export function spaceAiRunsList(args?: Record<string, unknown>): SpaceAiRunsListResult {
  const rawLimit = args?.limit;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), 200)
      : 20;
  const rows = getMainDb()
    .prepare(
      `SELECT r.*,
              (SELECT COUNT(*) FROM kb_ai_proposals p
                WHERE p.run_id = r.id AND p.status = 'applied') AS applied_count
         FROM kb_ai_runs r
        ORDER BY r.started_at DESC
        LIMIT ?`,
    )
    .all(limit) as RunDbRow[];
  return { runs: rows.map(toRunRow) };
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

interface ProposalDbRow {
  id: string;
  run_id: string;
  kind: string;
  actionable: number;
  status: string;
  title: string;
  reason: string;
  files_json: string;
  payload_json: string;
  result: string | null;
  created_at: string;
  decided_at: string | null;
}

/** 内部：读一条提案（apply / decide 共用）。 */
export function readProposal(proposalId: string): ProposalDbRow | undefined {
  return getMainDb()
    .prepare('SELECT * FROM kb_ai_proposals WHERE id = ?')
    .get(proposalId) as ProposalDbRow | undefined;
}

export function toProposalRow(r: ProposalDbRow): SpaceAiProposalRow {
  return {
    id: r.id,
    runId: r.run_id,
    kind: r.kind,
    actionable: r.actionable === 1,
    status: r.status,
    title: r.title,
    reason: r.reason,
    files: parseJsonArray(r.files_json),
    payload: parseJsonObject(r.payload_json),
    result: r.result,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

/** `space_ai_proposals_list` —— 提案列表（可按 runId / status 过滤）。 */
export function spaceAiProposalsList(args?: Record<string, unknown>): SpaceAiProposalsListResult {
  const runId = typeof args?.runId === 'string' && args.runId ? args.runId : null;
  const status = typeof args?.status === 'string' && args.status ? args.status : null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (runId) {
    where.push('run_id = ?');
    params.push(runId);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  const sql = `SELECT * FROM kb_ai_proposals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id LIMIT 200`;
  const rows = getMainDb().prepare(sql).all(...params) as ProposalDbRow[];
  return { proposals: rows.map(toProposalRow) };
}

/* ───────────────────────────── 决定（忽略 / 已阅） ───────────────────────────── */

export const SPACE_AI_DECISIONS = ['ignored', 'acknowledged'] as const;
export type SpaceAiDecision = (typeof SPACE_AI_DECISIONS)[number];

/**
 * `space_ai_proposal_decide` —— 忽略 / 已阅。
 *
 * **不改任何文件**；应用提案走 `space_ai_proposal_apply`（`space-ai-apply.ts`）。
 */
export function spaceAiProposalDecide(args: Record<string, unknown>): SpaceAiProposalRow {
  const proposalId = args.proposalId;
  if (typeof proposalId !== 'string' || !proposalId) {
    throw new Error('space_ai_proposal_decide: proposalId 必须是非空字符串');
  }
  const decision = args.decision;
  if (typeof decision !== 'string' || !(SPACE_AI_DECISIONS as readonly string[]).includes(decision)) {
    throw new Error(
      `space_ai_proposal_decide: decision 必须是 ${SPACE_AI_DECISIONS.join(' / ')}，收到 ${String(decision)}`,
    );
  }
  const row = readProposal(proposalId);
  if (!row) throw new Error(`space_ai_proposal_decide: 找不到提案 ${proposalId}`);
  if (row.status !== 'pending') {
    throw new Error(`space_ai_proposal_decide: 提案 ${proposalId} 已是 ${row.status}`);
  }
  getMainDb()
    .prepare('UPDATE kb_ai_proposals SET status = ?, decided_at = ? WHERE id = ?')
    .run(decision, nowRfc3339(), proposalId);
  return toProposalRow(readProposal(proposalId)!);
}
