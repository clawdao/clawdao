/**
 * `space-ai-candidates.ts` —— **候选怎么选、浅处理预算怎么定**（v1.0.38，用户 2026-12-08 拍板）。
 *
 * ## 为什么单独一个文件
 *
 * `space-ai-organize.ts` 已经 748 行（硬门禁 800），而「按收益排序」+「浅处理预算」
 * +「深读预算」是一组**独立于提案校验**的规则 ⇒ 拆出来，别把校验文件撑爆。
 *
 * ## 它解决的两个真问题（都是实测出来的）
 *
 * 1. **候选是 `rows.slice(0, maxFiles)` 按索引顺序截断** ⇒ 空间超过上限时，
 *    整理永远只看**字典序最前面**的那批，后面永远排队（面板只显示「另有 N 个排队」）。
 *    ⇒ 现在**按收益排序**后再截断：临时目录 / 标了无用 / 空 / 孤立草稿 优先，
 *    成稿（只读锚点）排到最后 —— 预算花在最值得看的地方。
 * 2. **浅处理不该灌摘要**：deep 档 300 文件 × 400 字摘要 ≈ 12 万字符（6–10 万 input token 起），
 *    而这些摘要**只用来判断「这文件大概是什么」** —— 判断文件层面去留根本不需要全文。
 *    ⇒ 浅处理输入 = **纯元数据**（路径 / 大小 / 年龄 / 标签 / 链接数 / 是否临时目录），
 *    需要内容时由整理员在**深处理**阶段用 `space_read` **按需**读（带硬预算）。
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **排序不是规则**：这里只决定「先看谁」，**不产出任何删除建议** ——
 *    删除建议仍然只来自 L1 规则层（`space-organize.ts`）与 AI 提案（经 `spaceAiRunFinish` 校验）。
 * 2. **判定复用唯一真值**：临时目录 / 临时产物判定一律调 `space-organize.ts` 的导出，
 *    成稿判定调 `deriveSpaceMaturity` —— 不在这里另写一份。
 * 3. **确定性**：同分按路径字典序 ⇒ 同一空间两次排序结果一致（测试与可复现都靠它）。
 *
 * @module server/commands/space-ai-candidates
 */

import { deriveSpaceMaturity } from './space-rating';
import { isTempArtifact, isUnderTempDir } from './space-organize';
import { buildSpaceEdges, type SpaceIndexRow } from './space-links';

/* ───────────────────────────── 浅处理预算 ───────────────────────────── */

/**
 * 浅处理一次最多送多少个文件的**元数据**（一行 ~80 字符 ⇒ 800 行约 6.4 万字符）。
 *
 * 比旧标准档（120）大得多：**元数据比摘要便宜一个数量级**，所以覆盖面换得起。
 */
export const SPACE_AI_SHALLOW_MAX_FILES = 800;

/** 浅处理每文件送几个标题（标题对「这文件讲什么」性价比最高）。 */
export const SPACE_AI_SHALLOW_MAX_HEADINGS = 3;
export const SPACE_AI_SHALLOW_MAX_LINKS = 4;
export const SPACE_AI_SHALLOW_MAX_TAGS = 5;

/** ⭐ 浅处理**不灌摘要**（0 = 不读盘、不送模型）—— 省 token 的最大杠杆。 */
export const SPACE_AI_SHALLOW_SUMMARY_CHARS = 0;

/* ───────────────────────────── 深读预算 ───────────────────────────── */

/** 标准档：整理员最多深读几个文件。 */
export const SPACE_AI_READ_MAX_FILES = 20;
/** deep 档：宽一档。 */
export const SPACE_AI_READ_MAX_FILES_DEEP = 40;
/** 每次 `space_read` 的 `maxBytes` 上限（**任务说明里要求模型原样带上**）。 */
export const SPACE_AI_READ_MAX_BYTES = 4000;

/* ───────────────────────────── 提示词体积预算 ───────────────────────────── */

/**
 * ⭐⭐ v1.0.38（真机 2026-12-08 踩坑）—— **任务说明的字符硬上限**。
 *
 * ## 为什么必须有（不是保守，是被真机打出来的）
 *
 * 真机实测：649 个候选 → 任务说明 ≈ **18.3 万 token**，本地 ollama（qwen3.5，窗口 65536）
 * 直接报 `request (183253 tokens) exceeds the available context size (65536 tokens)`
 * ⇒ 整理**根本跑不起来**，而且报错是一坨 JSON。
 *
 * ⇒ 候选数上限（800）**不能**当体积上限：一行元数据 ≈ 100~300 字符（中文按 1 字 ≈ 1 token 估），
 * 800 行就是十几万 token。**真正的闸门必须是字符数**。
 *
 * ## 24,000 字符怎么来的
 *
 * 中文最坏情况 1 字 ≈ 1 token ⇒ 24k 字符 ≈ 24k token；给 system prompt + 工具目录 +
 * 模型输出留出 40k 余量 ⇒ 6.5 万窗口的本地模型也跑得动，云端模型更宽裕。
 * 代价是**一次只覆盖一百多个文件**（而不是 800）—— 其余如实计入 `skippedCount` 排队到下次，
 * 这比「一次挤爆、整轮失败」好得多。
 */
export const SPACE_AI_PROMPT_MAX_CHARS = 24_000;

/** 任务说明里「一行候选」的结构（`SpaceAiInputFile` 结构上满足它；这里只声明用得到的字段）。 */
export interface TidyLineInput {
  path: string;
  title: string;
  size: number;
  ageDays: number;
  tags: readonly string[];
  inLinks: number;
  outLinks: number;
  tempDir: boolean;
  readOnly: boolean;
}

/** 人类可读的大小（任务说明与面板口径一致）。 */
export function formatTidySize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 任务说明里的**一行候选**（**唯一**实现：`buildTidyPrompt` 与体积预算都用它，
 * 否则「估算的体积」和「真发出去的文本」会漂）。
 */
export function tidyFileLine(f: TidyLineInput): string {
  const parts = [f.path, f.title || '（无标题）'];
  parts.push(formatTidySize(f.size));
  parts.push(f.ageDays > 0 ? `${f.ageDays} 天未改` : '今天改过');
  if (f.tags.length) parts.push(`标签:${f.tags.join('/')}`);
  parts.push(`入链 ${f.inLinks} / 出链 ${f.outLinks}`);
  if (f.tempDir) parts.push('⚠️临时目录');
  if (f.readOnly) parts.push('🔒成稿(只读锚点)');
  return `- ${parts.join(' ｜ ')}`;
}

/**
 * 按「条数上限 + 字符上限」依次取，**超字符就停**（至少取 1 条，避免整轮空跑）。
 *
 * @param items     已按收益排好序的候选（**惰性** iterable 也行 —— 预算之外的一个都不会被求值）
 * @param lineOf    一条候选在任务说明里占多少字符（含换行）
 * @param maxFiles  条数上限（预算档位给的）
 * @param maxChars  字符上限（默认 {@link SPACE_AI_PROMPT_MAX_CHARS}）
 */
export function takeWithinPromptBudget<T>(
  items: Iterable<T>,
  lineOf: (item: T) => number,
  maxFiles: number,
  maxChars: number = SPACE_AI_PROMPT_MAX_CHARS,
): T[] {
  const out: T[] = [];
  let chars = 0;
  for (const item of items) {
    if (out.length >= maxFiles) break;
    const c = lineOf(item);
    // ⭐ 第一条无条件收（否则一个超长路径会让整轮一个候选都没有）
    if (out.length > 0 && chars + c > maxChars) break;
    out.push(item);
    chars += c;
  }
  return out;
}

/* ───────────────────────────── 排序 ───────────────────────────── */

export interface PriorityContext {
  /** 被空间里别的文件链进来的路径集合。 */
  hasIn: Set<string>;
  /** 有出链的路径集合。 */
  hasOut: Set<string>;
  /** 入链次数（给提示词里的元数据用）。 */
  inCount: Map<string, number>;
  /** 出链次数（含未解析的 `[[还没建的页]]`）。 */
  outCount: Map<string, number>;
  /** 当前时刻（ms）—— 年龄计算的唯一来源（测试可注入）。 */
  nowMs: number;
}

/** 「久未修改」判定用的天数（与 L1 的默认 180 天同口径，避免两套阈值）。 */
export const PRIORITY_STALE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/**
 * 从索引行算出排序 / 元数据需要的边信息（**唯一**的边统计实现）。
 *
 * ⭐ 与 L1 同款口径：**未解析的出链也算「有链接」** ——
 *   笔记里写一个还没建的 `[[以后要写的]]` 是在写的草稿，不是垃圾。
 */
export function buildPriorityContext(
  rows: readonly SpaceIndexRow[],
  nowMs: number,
): PriorityContext {
  const { edges, unresolved } = buildSpaceEdges(rows as SpaceIndexRow[]);
  const hasIn = new Set<string>();
  const hasOut = new Set<string>();
  const inCount = new Map<string, number>();
  const outCount = new Map<string, number>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    hasOut.add(e.from);
    hasIn.add(e.to);
    bump(outCount, e.from);
    bump(inCount, e.to);
  }
  for (const u of unresolved) {
    hasOut.add(u.from);
    bump(outCount, u.from);
  }
  return { hasIn, hasOut, inCount, outCount, nowMs };
}

/**
 * 一个文件的「值得整理」优先级（**越大越先看**）。
 *
 * 权重是**刻意拉开档位**的（1000 / 900 / 800 …）：一条强信号不该被一堆弱信号凑出来压过去。
 */
export function priorityScore(row: SpaceIndexRow, ctx: PriorityContext): number {
  let score = 0;

  // ① 强信号：确定性的「大概率该清」
  if (isUnderTempDir(row.filePath)) score += 1000;
  if (row.rating === 'useless') score += 900;
  if (isTempArtifact(row.filePath)) score += 800;
  if (row.size === 0) score += 700;

  // ② 孤立草稿（与 L1 `stale-orphan` 同口径，但这里只影响顺序）
  const stale = row.mtimeMs > 0 && ctx.nowMs - row.mtimeMs > PRIORITY_STALE_DAYS * DAY_MS;
  const noLinks = !ctx.hasIn.has(row.filePath) && !ctx.hasOut.has(row.filePath);
  if (stale && noLinks && row.tags.length === 0) score += 600;

  // ③ 弱信号：没标签 / 没人链它 / 越老越可疑
  if (row.tags.length === 0) score += 100;
  if (!ctx.hasIn.has(row.filePath)) score += 50;
  if (row.mtimeMs > 0) {
    const ageDays = Math.floor((ctx.nowMs - row.mtimeMs) / DAY_MS);
    score += Math.min(30, Math.floor(Math.max(0, ageDays) / 10));
  }

  // ④ 成稿是**只读锚点**：可以当参照，但不该占预算 ⇒ 压到最后。
  if (deriveSpaceMaturity(row.rating, row.frontmatterStatus) === 'final') score -= 5000;

  return score;
}

/** 按优先级降序排（同分按路径字典序 ⇒ 确定性）。**不原地改**入参。 */
export function sortByPriority(
  rows: readonly SpaceIndexRow[],
  ctx: PriorityContext,
): SpaceIndexRow[] {
  return [...rows].sort((a, b) => {
    const sa = priorityScore(a, ctx);
    const sb = priorityScore(b, ctx);
    if (sa !== sb) return sb - sa;
    return a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0;
  });
}
