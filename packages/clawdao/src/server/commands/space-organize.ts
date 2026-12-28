/**
 * `space_organize_scan` —— **L1 规则层**（plan 166 W2-3 / D12）。
 *
 * ## 它是什么
 *
 * D12 的四层闸门里**唯一默认开着、且零模型成本**的那一层：
 * 从索引里找出「大概该进垃圾箱」的文件，产出**建议**。
 *
 * | 层 | 做什么 | 模型成本 | 默认 |
 * |---|---|---|---|
 * | **L1（本模块）** | 空文件 / 内容重复 / 临时产物 / 孤立草稿 / 用户标了「无用」 | **零** | ✅ 开 |
 * | L2 轻量分类 | 对候选集做一次性分类与摘要 | 小 | ❌ 关 |
 * | L3 深度整理 | 主题归并 / 结构建议 | 大 | ❌ 仅手动 |
 * | L4 AI 整理 | 周期或手动的 LLM 整理，产出提案 | 中（有预算上限） | ⏱ 每周/每月 |
 *
 * ## ⭐ 三条硬约束
 *
 * 1. **只建议，不落盘。** 本模块**不删任何文件**、不写任何表。接受建议 = 渲染侧调
 *    既有的 `delete_entry`（带 `root` ⇒ 进垃圾箱，30 天可还原）。
 * 2. **成稿永不进候选集**（plan §6 判据 5）。判定复用 `deriveSpaceMaturity()`
 *    （`space-rating.ts`，成稿判定的**唯一**实现）—— 不许在这里另写一份。
 * 3. **零模型调用。** 全部信号来自 `kb_file_index`（W1-1 的索引）⇒ 不读文件系统、
 *    不调 LLM、不产生 token。结果里如实回报 `modelCalls: 0`，
 *    让 UI 能证明「未开向量 / 未开 L4 时全流程零模型调用」（plan §6 判据 6）。
 *
 * ## 为什么全部信号都能从索引来（不碰文件系统）
 *
 * `space-links.ts` 已经证明「查询层只读索引」是可行的（新鲜度由 W1-2 的 watcher + cron 保证）。
 * L1 需要的每一个信号索引里都有：
 *
 * | 规则 | 信号 |
 * |---|---|
 * | `rated-useless` | `rating === 'useless'`（plan §2.2 用途②：L1 垃圾判定的**强信号**） |
 * | `temp-dir` | 路径的**目录段**命中 `TEMP_DIR_NAMES`（`.work`/`raw`/`tmp`/`.tmp`/`_scratch`） |
 * | `empty` | `size === 0` |
 * | `duplicate` | `content_hash` 相同 |
 * | `temp-artifact` | 文件名形态（见下） |
 * | `stale-orphan` | `mtime_ms` + 边（`buildSpaceEdges`）+ `tags_json` |
 *
 * ## ⚠️ 与 plan §2.2 字面的两处偏离（都是「实现不了 / 会误伤」，理由在此）
 *
 * 1. **「超期未访问」⇒ 实现为「超期未修改 + 孤立」**（`stale-orphan`）。
 *    `atime` 在三平台上都不可靠：Linux 默认 `relatime`、很多挂载点是 `noatime`，
 *    而且**我们自己的索引扫描会读文件内容、把 `atime` 刷成「刚访问过」**
 *    ⇒ 用它判定会让规则在某些平台上恒不命中、在另一些平台上乱命中。
 *    `mtime` 是确定性的，且「半年没改过 + 没人链它 + 没标签」本身就是可解释的建议。
 * 2. **「临时产物（`.DS_Store` / `*.tmp` / `node_modules`…）」⇒ 只保留真的会进索引的形态。**
 *    索引有扩展名白名单（`SPACE_INDEXABLE_EXTENSIONS`）且 `SEARCH_SKIPPED` 跳目录，
 *    所以 `.DS_Store` / `Thumbs.db` / `*.tmp` / `node_modules/**` **结构上不可能出现在索引里**
 *    —— 给它们写规则就是死代码（僵尸守卫）。真正会混进索引的是
 *    **Office 锁文件 `~$xxx.docx`**（扩展名是 `.docx`，会被当正常文档索引）。
 *
 * ## `duplicate` 的两个边界
 *
 * · **只对纯文本扩展名判重**（md / markdown / txt）。CSV / DOCX 的 `content_hash` 是
 *   **抽取出来的文本**的哈希 —— 两份排版/配图不同但文字相同的 DOCX 会被判成重复，
 *   那是假阳性。宁可漏判，不误删（虽然只是建议，且垃圾箱可还原）。
 * · **空文件不判重**（`size === 0` 由 `empty` 覆盖），避免一堆空文件互相指来指去。
 * · **每组留一份**：留的那份优先「用户标过有用 / 成稿」，其次**最近修改**，再次路径最短。
 *   组里非成稿的不足 2 份 ⇒ 不建议（删了就没了）。
 *
 * ## 预算闸门（L1 版本）
 *
 * L1 零 token，所以「token 预算」在这里体现为**候选数上限**：
 * 超过 `maxCandidates` ⇒ 只返回前 N 条并如实回报 `truncated` / `truncatedBy`
 * （plan §2.2「超预算只出一部分提案并排队」—— 剩下的下次扫描自然会再出现）。
 *
 * @module server/commands/space-organize
 */

import { basename, extname } from 'path';

import { resolveSpaceRoot } from './space';
import { buildSpaceEdges, loadSpaceIndexRows, type SpaceIndexRow } from './space-links';
import { SPACE_INDEX_EXTENSIONS } from './space-index';
import { deriveSpaceMaturity, type SpaceMaturity, type SpaceRating } from './space-rating';
// ⭐ 临时目录白名单的**唯一真值**在 `server/workspace-hygiene.ts`（plan 168 D6）：
//   清理器、提示词、L1 规则共用这一份 —— 不许在这里另写一份名字表。
import { isTempDirName } from '../workspace-hygiene';

/* ───────────────────────────── 常量 ───────────────────────────── */

/**
 * 规则，按「建议强度」从高到低排（也是候选排序的主键）。
 * `rated-useless` 是**用户自己说的**，所以它排第一。
 *
 * ⭐ v1.0.38 —— 新增 `temp-dir`（用户 2026-12-08 拍板）：
 *   「对于那些 `.work` `raw` `tmp` 等临时文件夹，直接归入垃圾箱」。
 *   真机实测：这些目录既不在 `SEARCH_SKIPPED` 里（会被索引），又**没有任何一层在管**
 *   —— plan 168 的 `workspace-hygiene` 只删「本轮新建」的条目，历史垃圾一律保留。
 */
export const SPACE_ORGANIZE_REASONS = [
  'rated-useless',
  'temp-dir',
  'temp-artifact',
  'empty',
  'duplicate',
  'stale-orphan',
] as const;
export type SpaceOrganizeReason = (typeof SPACE_ORGANIZE_REASONS)[number];

/** 孤立草稿默认「多久没改算超期」（天）。plan 没给数；180 天 = 半年，够保守。 */
export const SPACE_ORGANIZE_DEFAULT_STALE_DAYS = 180;

/** 单次扫描最多回多少个候选（预算闸门）。 */
export const SPACE_ORGANIZE_MAX_CANDIDATES = 200;

/** 调用方能把上限调到多大（防一个参数把响应撑爆）。 */
export const SPACE_ORGANIZE_MAX_CANDIDATES_CEILING = 1000;

/** 孤立草稿的天数上限（十年；再大就等于关掉这条规则）。 */
export const SPACE_ORGANIZE_MAX_STALE_DAYS = 3650;

/**
 * 临时产物：basename 命中即算。
 *
 * ⚠️ 只列**真的会被索引**的形态 —— 见模块头「与 plan §2.2 字面的偏离 ②」。
 * `.~lock.xxx#`（LibreOffice）的扩展名是 `.docx#`，不在白名单里 ⇒ 不会进索引；
 * 仍然留着这个模式是为了白名单将来放宽时不至于漏判（它现在是**不可达分支**，
 * 守卫不拿它当判据）。
 */
const TEMP_ARTIFACT_PATTERNS: readonly RegExp[] = [/^\~\$/, /^\.\~lock\./];

/* ───────────────────────────── 类型 ───────────────────────────── */

export interface SpaceOrganizeCandidate {
  /** 相对空间根、`/` 分隔。 */
  filePath: string;
  /** 命中的规则（按强度降序）。 */
  reasons: SpaceOrganizeReason[];
  /** `duplicate` 时指向**建议保留**的那一份；否则 `null`。 */
  duplicateOf: string | null;
  size: number;
  mtimeMs: number;
  rating: SpaceRating | null;
  /** **派生**的成熟度（`final` 永不出现 —— 成稿不进候选集）。 */
  maturity: SpaceMaturity;
  /** 建议动作。L1 只有一种：进垃圾箱（30 天可还原）。 */
  suggestion: 'trash';
}

export interface SpaceOrganizeScanResult {
  rootPath: string;
  /** 索引里有多少文件（`0` ⇒ 索引还没建过，UI 应提示先建索引）。 */
  indexedFiles: number;
  candidates: SpaceOrganizeCandidate[];
  /** 每条规则命中了多少个文件。 */
  ruleCounts: Record<SpaceOrganizeReason, number>;
  /** 成稿数量 —— plan §6 判据 5 要求 UI 显示「成稿 Z 个未触碰」。 */
  skippedFinal: number;
  /** 因「用户标过有用」而**没**被 `stale-orphan` 命中的文件数。 */
  skippedUseful: number;
  /** 候选数是否被上限截断。 */
  truncated: boolean;
  truncatedBy: 'maxCandidates' | null;
  /** 本次扫描的「超期」天数（实际生效值）。 */
  staleDays: number;
  /** 本次扫描的候选上限（实际生效值）。 */
  maxCandidates: number;
  /** L1 的模型调用次数 —— **恒为 0**（plan §6 判据 6 的证据字段）。 */
  modelCalls: 0;
}

/* ───────────────────────────── 纯函数 ───────────────────────────── */

/**
 * 文件名是否「临时产物」形态（L1 规则用；**L2 候选集也调它**，不许复制第二份正则）。
 */
export function isTempArtifact(filePath: string): boolean {
  const base = basename(filePath);
  return TEMP_ARTIFACT_PATTERNS.some((re) => re.test(base));
}

/**
 * 文件是否**落在临时目录里**（`.work` / `raw` / `tmp` / `.tmp` / `_scratch`）。
 *
 * ⭐ 只看**目录段**（最后一段是文件名本身）—— 一个恰好叫 `raw` 的文件不该被当成临时产物。
 * ⭐ 名字表来自 `workspace-hygiene.isTempDirName`（唯一真值）。
 */
export function isUnderTempDir(filePath: string): boolean {
  const segments = filePath.split('/');
  if (segments.length < 2) return false;
  return segments.slice(0, -1).some((seg) => isTempDirName(seg));
}

/** 判重只看纯文本扩展名（CSV / DOCX 的 hash 是抽取文本的，见模块头）。 */
function isDuplicateComparable(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return (SPACE_INDEX_EXTENSIONS as readonly string[]).includes(ext);
}

function toRating(raw: string | null): SpaceRating | null {
  return raw === 'useful' || raw === 'useless' || raw === 'final' ? raw : null;
}

/** 路径最短优先（段数 → 长度 → 字典序），与 `space-links` 的同名排序同款语义。 */
function comparePathShortness(a: string, b: string): number {
  const sa = a.split('/').length;
  const sb = b.split('/').length;
  if (sa !== sb) return sa - sb;
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 一组内容相同的文件里**留哪一份**。
 *
 * 优先级：用户标过「有用」> 没评过 > 标了「无用」；其次**最近修改**；其次路径最短。
 * （成稿在这一步之前就被排除了 —— 它永不进候选集，自然也不会被选成「保留的那份」之外的东西。）
 */
function pickDuplicateKeeper(rows: readonly SpaceIndexRow[]): SpaceIndexRow {
  const rank = (r: SpaceIndexRow): number => (r.rating === 'useful' ? 0 : r.rating === 'useless' ? 2 : 1);
  const sorted = [...rows].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs; // 新的优先
    return comparePathShortness(a.filePath, b.filePath);
  });
  return sorted[0]!;
}

function reasonRank(reason: SpaceOrganizeReason): number {
  return SPACE_ORGANIZE_REASONS.indexOf(reason);
}

function strongestReason(reasons: readonly SpaceOrganizeReason[]): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const r of reasons) best = Math.min(best, reasonRank(r));
  return best;
}

function parsePositiveInt(raw: unknown, fallback: number, max: number, label: string): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error(`space_organize_scan: ${label} 必须是正整数，收到 ${String(raw)}`);
  }
  return Math.min(Math.floor(raw), max);
}

/* ───────────────────────────── 命令 ───────────────────────────── */

/**
 * `space_organize_scan` —— 跑一次 L1 规则层，产出**垃圾箱建议**。
 *
 * 参数（都可省略）：
 * · `staleDays` —— 孤立草稿的「超期」天数（默认 180，上限 3650）
 * · `maxCandidates` —— 候选数上限（默认 200，上限 1000）
 *
 * **不删文件、不写表、不调模型。**
 */
export function spaceOrganizeScan(args: Record<string, unknown>): SpaceOrganizeScanResult {
  const root = resolveSpaceRoot();
  const staleDays = parsePositiveInt(
    args.staleDays,
    SPACE_ORGANIZE_DEFAULT_STALE_DAYS,
    SPACE_ORGANIZE_MAX_STALE_DAYS,
    'staleDays',
  );
  const maxCandidates = parsePositiveInt(
    args.maxCandidates,
    SPACE_ORGANIZE_MAX_CANDIDATES,
    SPACE_ORGANIZE_MAX_CANDIDATES_CEILING,
    'maxCandidates',
  );

  const rows = loadSpaceIndexRows(root);
  const { edges, unresolved } = buildSpaceEdges(rows);

  const hasIn = new Set<string>();
  const hasOut = new Set<string>();
  for (const e of edges) {
    if (e.from !== e.to) {
      hasOut.add(e.from);
      hasIn.add(e.to);
    }
  }
  // ⭐ 未解析的出链也算「有链接」：笔记里写一个还没建的 `[[以后要写的]]` 是**在写的草稿**，
  //   不是垃圾。把它当孤立会把用户的写作计划建议进垃圾箱。
  const hasUnresolvedOut = new Set<string>();
  for (const u of unresolved) hasUnresolvedOut.add(u.from);

  const cutoffMs = Date.now() - staleDays * 24 * 60 * 60 * 1000;

  const reasonsByPath = new Map<string, SpaceOrganizeReason[]>();
  const duplicateOf = new Map<string, string>();
  const addReason = (filePath: string, reason: SpaceOrganizeReason): void => {
    const list = reasonsByPath.get(filePath);
    if (list) {
      if (!list.includes(reason)) list.push(reason);
    } else {
      reasonsByPath.set(filePath, [reason]);
    }
  };

  let skippedFinal = 0;
  let skippedUseful = 0;

  // ① 逐文件规则
  for (const row of rows) {
    const maturity = deriveSpaceMaturity(row.rating, row.frontmatterStatus);
    if (maturity === 'final') {
      // ⭐ 成稿永不进候选集（plan §6 判据 5）。只计数，给 UI 显示「成稿 Z 个未触碰」。
      skippedFinal++;
      continue;
    }
    const rating = toRating(row.rating);
    if (rating === 'useless') addReason(row.filePath, 'rated-useless');
    if (isTempArtifact(row.filePath)) addReason(row.filePath, 'temp-artifact');
    if (row.size === 0) addReason(row.filePath, 'empty');

    // ⭐ v1.0.38 —— 临时目录（用户 2026-12-08 拍板）。
    //   两条**不误伤**的护栏（宁可少建议，也不建议删掉用户在意的东西）：
    //   ① 用户标过「有用」⇒ 不建议（他明确说过要留）；
    //   ② 被空间里别的文件**链进来**（hasIn）⇒ 不建议（有人引用它）。
    //   ⚠️ 只判**索引里有的文件**：临时目录里的 json / png / py 不进索引
    //   ⇒ 这一层看不见它们（如实的能力边界，不是遗漏）。
    if (isUnderTempDir(row.filePath) && rating !== 'useful' && !hasIn.has(row.filePath)) {
      addReason(row.filePath, 'temp-dir');
    }

    if (rating === 'useful') {
      // 用户明确说过「有用」⇒ 「半年没动」是**参考资料的常态**，不是垃圾。
      if (
        row.mtimeMs < cutoffMs &&
        !hasIn.has(row.filePath) &&
        !hasOut.has(row.filePath) &&
        !hasUnresolvedOut.has(row.filePath) &&
        row.tags.length === 0
      ) {
        skippedUseful++;
      }
      continue;
    }

    if (
      row.mtimeMs < cutoffMs &&
      !hasIn.has(row.filePath) &&
      !hasOut.has(row.filePath) &&
      !hasUnresolvedOut.has(row.filePath) &&
      row.tags.length === 0
    ) {
      addReason(row.filePath, 'stale-orphan');
    }
  }

  // ② 判重：同 hash 的纯文本文件，每组留一份
  const groups = new Map<string, SpaceIndexRow[]>();
  for (const row of rows) {
    if (row.size === 0) continue; // 空文件由 `empty` 覆盖
    if (!row.contentHash) continue;
    if (!isDuplicateComparable(row.filePath)) continue;
    const g = groups.get(row.contentHash);
    if (g) g.push(row);
    else groups.set(row.contentHash, [row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const eligible = group.filter(
      (r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) !== 'final',
    );
    // 组里非成稿的不足 2 份 ⇒ 删了就没了，不建议
    if (eligible.length < 2) continue;
    const keeper = pickDuplicateKeeper(eligible);
    for (const row of eligible) {
      if (row.filePath === keeper.filePath) continue;
      addReason(row.filePath, 'duplicate');
      duplicateOf.set(row.filePath, keeper.filePath);
    }
  }

  // ③ 组装 + 排序（最强规则优先 → 路径字典序；确定性）
  const ruleCounts: Record<SpaceOrganizeReason, number> = {
    'rated-useless': 0,
    'temp-dir': 0,
    'temp-artifact': 0,
    empty: 0,
    duplicate: 0,
    'stale-orphan': 0,
  };
  const all: SpaceOrganizeCandidate[] = [];
  for (const row of rows) {
    const reasons = reasonsByPath.get(row.filePath);
    if (!reasons || reasons.length === 0) continue;
    reasons.sort((a, b) => reasonRank(a) - reasonRank(b));
    for (const r of reasons) ruleCounts[r]++;
    all.push({
      filePath: row.filePath,
      reasons,
      duplicateOf: duplicateOf.get(row.filePath) ?? null,
      size: row.size,
      mtimeMs: row.mtimeMs,
      rating: toRating(row.rating),
      maturity: deriveSpaceMaturity(row.rating, row.frontmatterStatus),
      suggestion: 'trash',
    });
  }
  all.sort((a, b) => {
    const sa = strongestReason(a.reasons);
    const sb = strongestReason(b.reasons);
    if (sa !== sb) return sa - sb;
    return a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0;
  });

  const truncated = all.length > maxCandidates;
  return {
    rootPath: root,
    indexedFiles: rows.length,
    candidates: truncated ? all.slice(0, maxCandidates) : all,
    ruleCounts,
    skippedFinal,
    skippedUseful,
    truncated,
    truncatedBy: truncated ? 'maxCandidates' : null,
    staleDays,
    maxCandidates,
    modelCalls: 0,
  };
}
