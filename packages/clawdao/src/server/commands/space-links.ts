/**
 * `space_*` 链接 / 标签 / 大纲查询 —— plan 166 W1-3。
 *
 * ## 它站在 W1-1 的索引之上，不再读文件
 *
 * W1-1 的 `kb_file_index` 已经把每个文件的 `headings_json` / `tags_json` /
 * `links_json` 落库（增量判据 = (size, mtime_ms) 先筛 → content_hash 确认）。
 * 本模块**只读那张表**：
 *
 * · 不碰文件系统 ⇒ 查询与「根是否存在 / 文件是否刚被改」无关，**不会**因为一次 IO 错误失败；
 * · 新鲜度由 **W1-2 的 watcher（变更后 ~0.8s）+ cron（每 10 分钟）** 保证；
 * · 索引还没建过（boot 不做首扫）⇒ 如实回报 `indexed: false`，由 UI 触发一次 `space_index_scan`。
 *
 * ## ⭐ 链接解析为什么必须确定性（不靠 LLM）
 *
 * plan §2.1 D11：图谱 = 显式 wikilink + markdown 链接解析，**不靠 LLM 抽取**
 * （确定性、可复现、零 token）。解析规则照 Obsidian：
 *
 * | 写法 | 解析顺序 |
 * |---|---|
 * | `[[Note]]` | ① 根相对路径（含扩展名补全）② 相对当前文件所在目录 ③ **basename 最短路径**（多个同名 ⇒ 取段数最少 → 最短 → 字典序，并如实标 `ambiguous`） |
 * | `[x](rel/path.md)` | 只按**相对当前文件所在目录**解析（前导 `/` 视为根相对）；逃出根 ⇒ `outside-root`（**不**悄悄改判成根相对） |
 *
 * ⚠️ **只有 `kind: 'wiki'` 才做 basename 兜底**。markdown 相对链接是有明确路径语义的，
 * 给它加 basename 兜底会把 `../notes/a.md` 错连到别处的同名文件。
 *
 * ## 单一机制
 *
 * · 边（`SpaceEdge`）只由 `buildSpaceEdges()` 产出；反向链接与图谱**都从它派生**
 *   ⇒ 反向链接面板与图谱视图不可能各说各话。
 * · W2 的持久化知识图谱（`kg_nodes` / `kg_edges`）要加「记忆 / 实体」节点时，
 *   **必须复用本模块的解析**，不许另写一份（coding-standards §10）。
 *
 * @module server/commands/space-links
 */

import { realpathSync } from 'fs';
import { basename, dirname, extname, isAbsolute } from 'path';

import { getMainDb } from '../db';
import { resolveSpaceRoot } from './space';
import {
  SPACE_INDEXABLE_EXTENSIONS,
  SPACE_INDEX_EXTENSIONS,
  type SpaceHeading,
  type SpaceLink,
} from './space-index';

/* ───────────────────────────── 类型 ───────────────────────────── */

export interface SpaceEdge {
  /** 源文件（相对根、`/` 分隔）。 */
  from: string;
  /** 解析出来的目标文件（相对根）；未解析的链接**不进**边集。 */
  to: string;
  kind: 'wiki' | 'md';
  /** 1-based 行号（来自 `links_json`）。 */
  line: number;
  /** 原始写法（UI 显示 / 排障用）。 */
  target: string;
  /** basename 兜底命中多个同名文件 ⇒ 如实标 true，并给候选。 */
  ambiguous: boolean;
  candidates: string[];
}

export interface SpaceUnresolvedLink {
  from: string;
  target: string;
  kind: 'wiki' | 'md';
  line: number;
  reason: 'missing' | 'outside-root';
}

export interface ResolvedSpaceLink {
  filePath: string | null;
  reason: 'missing' | 'outside-root' | null;
  ambiguous: boolean;
  candidates: string[];
}

interface KnownFiles {
  /** 索引里所有 `file_path`（原样）。 */
  exact: Set<string>;
  /** 小写 → 原样（大小写不敏感兜底；多个 ⇒ 歧义）。 */
  lower: Map<string, string[]>;
  /** basename（去扩展名、小写）→ `file_path[]`。 */
  basenames: Map<string, string[]>;
}

interface SpaceFileMeta {
  filePath: string;
  headings: SpaceHeading[];
  tags: string[];
  links: SpaceLink[];
}

/** 单个标签最多回多少个文件（防一个热门标签把响应撑爆）。 */
export const SPACE_TAG_FILES_LIMIT = 200;

/** 图谱默认最多回多少个节点（防超大空间把渲染进程拖死）。 */
export const SPACE_GRAPH_MAX_NODES = 2000;

/* ───────────────────────────── 入参归一 ───────────────────────────── */

/**
 * 把调用方给的 `filePath` 归一成**相对根、`/` 分隔**的路径。
 *
 * 接受两种形态：FE 的文件树拿的是 `commands/fs.ts` 的**绝对路径**，而索引里存的是
 * 相对路径 ⇒ 两种都收。越界（`..` 逃出根 / 绝对路径不在根内）**抛错**，不静默截断。
 *
 * ⚠️ **前导 `/` 不当作「根相对」** —— 与 W1-9 空间工具面同一条裁决：
 * 绝对路径要么真的在空间根之内（照常接受），要么**显式拒绝**，
 * 绝不静默剥掉前导 `/`（那会把 `/etc/passwd` 变成「空间里的 etc/passwd」）。
 *
 * ⚠️ 根可能是 `/var/...`，而 FE 传进来的是 `resolvePath` 之后的 realpath `/private/var/...`
 * ⇒ 前缀比对要**两种根都试**（与 `space-index.ts#ftsCandidatePaths` 同一处教训）。
 */
export function toRelativeSpacePath(root: string, input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error(`space: filePath 必须是字符串，收到 ${typeof input}`);
  }
  const raw = input.replace(/\\/g, '/').replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('space: filePath 不能为空');

  let rel: string;
  const looksAbsolute = isAbsolute(raw) || /^[A-Za-z]:\//.test(raw);
  if (looksAbsolute) {
    const prefixes = [root, safeRealpath(root)];
    const hit = prefixes.find((p) => {
      const norm = p.replace(/\\/g, '/').replace(/\/+$/, '');
      return raw === norm || raw.startsWith(norm + '/');
    });
    if (!hit) {
      throw new Error(`space: filePath 必须在空间根之内：${raw}`);
    }
    const norm = hit.replace(/\\/g, '/').replace(/\/+$/, '');
    rel = raw === norm ? '' : raw.slice(norm.length + 1);
  } else {
    rel = raw; // 相对路径（`..` / `.` 段在下面统一处理）
  }

  const parts: string[] = [];
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) throw new Error(`space: filePath 越出空间根：${raw}`);
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (parts.length === 0) throw new Error(`space: filePath 不能指向空间根自身：${raw}`);
  return parts.join('/');
}

function safeRealpath(p: string): string {
  try {
    // 延迟 require：只在真的传了绝对路径时才需要
    return require('fs').realpathSync(p) as string;
  } catch {
    return p;
  }
}

/* ───────────────────────────── 解析 ───────────────────────────── */

function stripAnchorAndQuery(target: string): string {
  const noHash = target.split('#')[0] ?? '';
  const noQuery = noHash.split('?')[0] ?? '';
  return noQuery.trim();
}

function decodeTarget(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target; // 非法百分号序列 ⇒ 原样（当作字面路径）
  }
}

/**
 * 把 `base`（相对根的目录，`''` = 根）与 `target` 拼成规范相对路径；
 * 逃出根 ⇒ `null`。
 */
function normalizeRel(base: string, target: string): string | null {
  const parts: string[] = [];
  if (!target.startsWith('/')) {
    for (const seg of base.split('/')) if (seg) parts.push(seg);
  }
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

/**
 * 补全扩展名：目标**没写**扩展名时按索引白名单逐个试；
 * 写了扩展名但不在白名单里 ⇒ 不可能是索引里的文件（返回空）。
 */
function withExtensions(rel: string): string[] {
  if (!rel) return [];
  const ext = extname(rel).toLowerCase();
  if (ext) {
    // ⭐ W1-6：目标**写了**扩展名时，CSV / DOCX 也能按精确路径解析。
    //   但下面「没写扩展名」的 basename 兜底**仍然只补 md / txt** ——
    //   不让 `[[foo]]` 开始猜 `foo.csv` / `foo.docx`（那会改变 W1-3 已测过的行为）。
    return (SPACE_INDEXABLE_EXTENSIONS as readonly string[]).includes(ext) ? [rel] : [];
  }
  return SPACE_INDEX_EXTENSIONS.map((e) => rel + e);
}

function buildKnownFiles(metas: readonly SpaceFileMeta[]): KnownFiles {
  const exact = new Set<string>();
  const lower = new Map<string, string[]>();
  const basenames = new Map<string, string[]>();
  for (const m of metas) {
    exact.add(m.filePath);
    const lk = m.filePath.toLowerCase();
    const l = lower.get(lk);
    if (l) l.push(m.filePath);
    else lower.set(lk, [m.filePath]);

    const base = basename(m.filePath);
    const key = base.slice(0, base.length - extname(base).length).toLowerCase();
    const b = basenames.get(key);
    if (b) b.push(m.filePath);
    else basenames.set(key, [m.filePath]);
  }
  return { exact, lower, basenames };
}

function matchKnown(candidates: readonly string[], known: KnownFiles): ResolvedSpaceLink | null {
  for (const c of candidates) {
    if (known.exact.has(c)) {
      return { filePath: c, reason: null, ambiguous: false, candidates: [] };
    }
  }
  // 大小写不敏感兜底（macOS / Windows 上文件名大小写不敏感，用户写错大小写很常见）
  for (const c of candidates) {
    const hits = known.lower.get(c.toLowerCase());
    if (!hits || hits.length === 0) continue;
    const sorted = sortByShortestPath(hits);
    return {
      filePath: sorted[0]!,
      reason: null,
      ambiguous: sorted.length > 1,
      candidates: sorted.slice(0, 10),
    };
  }
  return null;
}

/** 段数最少 → 字符串最短 → 字典序（确定性；Obsidian 的「最短路径」语义）。 */
function sortByShortestPath(paths: readonly string[]): string[] {
  return [...paths].sort((a, b) => {
    const sa = a.split('/').length;
    const sb = b.split('/').length;
    if (sa !== sb) return sa - sb;
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * 解析一条链接。`fromFile` / 返回值都是**相对根、`/` 分隔**的路径。
 *
 * ⚠️ 未解析的链接**不是错误** —— 笔记里写一个还没建的 `[[以后要写的]]` 是常态。
 * 面板必须如实把它们列成「未解析」，而不是假装不存在或悄悄丢掉。
 */
export function resolveSpaceLinkTarget(
  fromFile: string,
  target: string,
  kind: 'wiki' | 'md',
  known: KnownFiles,
): ResolvedSpaceLink {
  const cleaned = decodeTarget(stripAnchorAndQuery(target));
  if (!cleaned) {
    return { filePath: null, reason: 'missing', ambiguous: false, candidates: [] };
  }

  const baseDir = dirname(fromFile) === '.' ? '' : dirname(fromFile);
  const tries: string[] = [];

  if (kind === 'md') {
    const rel = normalizeRel(baseDir, cleaned);
    if (rel === null) {
      // ⚠️ 逃出根就如实报，不改判成根相对 —— 相对链接的路径语义是明确的
      return { filePath: null, reason: 'outside-root', ambiguous: false, candidates: [] };
    }
    tries.push(...withExtensions(rel));
  } else {
    // wiki：根相对优先（Obsidian 语义），再试相对当前目录
    const asRoot = normalizeRel('', cleaned);
    if (asRoot !== null) tries.push(...withExtensions(asRoot));
    const asRel = normalizeRel(baseDir, cleaned);
    if (asRel !== null) tries.push(...withExtensions(asRel));
  }

  const hit = matchKnown(tries, known);
  if (hit) return hit;

  if (kind === 'md') {
    return { filePath: null, reason: 'missing', ambiguous: false, candidates: [] };
  }

  // wiki 的 basename 兜底
  const ext = extname(cleaned).toLowerCase();
  if (ext && !(SPACE_INDEXABLE_EXTENSIONS as readonly string[]).includes(ext)) {
    return { filePath: null, reason: 'missing', ambiguous: false, candidates: [] };
  }
  const base = basename(cleaned);
  const key = base.slice(0, base.length - extname(base).length).toLowerCase();
  const hits = known.basenames.get(key);
  if (!hits || hits.length === 0) {
    return { filePath: null, reason: 'missing', ambiguous: false, candidates: [] };
  }
  const sorted = sortByShortestPath(hits);
  return {
    filePath: sorted[0]!,
    reason: null,
    ambiguous: sorted.length > 1,
    candidates: sorted.slice(0, 10),
  };
}

/* ───────────────────────────── 读索引 ───────────────────────────── */

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return []; // 库里出现坏 JSON ⇒ 当作空，不让一个文件把整个面板打挂
  }
}

/**
 * `kb_file_index` 的一整行（**唯一**的读取实现）。
 *
 * W1-3 的查询只要 `headings / tags / links`，但 W2-3 的 L1 规则层还要
 * `size / mtime_ms / content_hash / rating / frontmatter_status`。
 * ⇒ 这里读全列、导出给别的模块用，**不许第二个模块再写一遍这条 SQL**
 * （coding-standards §10：同一条规矩只留一份真值）。
 */
export interface SpaceIndexRow extends SpaceFileMeta {
  size: number;
  mtimeMs: number;
  contentHash: string | null;
  /** 用户评价（`useful` / `useless` / `final`）；没评过 ⇒ `null`。 */
  rating: string | null;
  /** frontmatter 的 `status`（小写归一，migration 176）；没有 ⇒ `null`。 */
  frontmatterStatus: string | null;
  indexedAt: string;
}

export function loadSpaceIndexRows(root: string): SpaceIndexRow[] {
  const db = getMainDb();
  const rows = db
    .prepare(
      `SELECT file_path, size, mtime_ms, content_hash, headings_json, tags_json, links_json,
              rating, frontmatter_status, indexed_at
         FROM kb_file_index
        WHERE root_path = ?
        ORDER BY file_path`,
    )
    .all(root) as Array<{
    file_path: string;
    size: number;
    mtime_ms: number;
    content_hash: string | null;
    headings_json: string | null;
    tags_json: string | null;
    links_json: string | null;
    rating: string | null;
    frontmatter_status: string | null;
    indexed_at: string;
  }>;

  const out: SpaceIndexRow[] = [];
  for (const r of rows) {
    out.push({
      filePath: r.file_path,
      size: r.size,
      mtimeMs: r.mtime_ms,
      contentHash: r.content_hash ?? null,
      headings: parseJsonArray<SpaceHeading>(r.headings_json),
      tags: parseJsonArray<string>(r.tags_json),
      links: parseJsonArray<SpaceLink>(r.links_json),
      rating: r.rating ?? null,
      frontmatterStatus: r.frontmatter_status ?? null,
      indexedAt: r.indexed_at,
    });
  }
  return out;
}

function loadSpaceFileMeta(root: string): SpaceFileMeta[] {
  return loadSpaceIndexRows(root);
}

/* ───────────────────────────── 边（唯一来源） ───────────────────────────── */

export interface SpaceEdgeSet {
  edges: SpaceEdge[];
  unresolved: SpaceUnresolvedLink[];
}

/**
 * **边的唯一来源** —— 反向链接面板与图谱视图都从它派生。
 *
 * 同一个文件里的重复链接（同一目标多行）**不去重**：行号对用户有意义
 * （点一下能跳到那一行）。
 */
export function buildSpaceEdges(metas: readonly SpaceFileMeta[]): SpaceEdgeSet {
  const known = buildKnownFiles(metas);
  const edges: SpaceEdge[] = [];
  const unresolved: SpaceUnresolvedLink[] = [];

  for (const m of metas) {
    for (const link of m.links) {
      const r = resolveSpaceLinkTarget(m.filePath, link.target, link.kind, known);
      if (r.filePath) {
        edges.push({
          from: m.filePath,
          to: r.filePath,
          kind: link.kind,
          line: link.line,
          target: link.target,
          ambiguous: r.ambiguous,
          candidates: r.candidates,
        });
      } else {
        unresolved.push({
          from: m.filePath,
          target: link.target,
          kind: link.kind,
          line: link.line,
          reason: r.reason ?? 'missing',
        });
      }
    }
  }
  return { edges, unresolved };
}

function loadModel(): { root: string; metas: SpaceFileMeta[] } {
  const root = resolveSpaceRoot();
  return { root, metas: loadSpaceFileMeta(root) };
}

/* ───────────────────────────── 命令 ───────────────────────────── */

export interface SpaceBacklinksResult {
  rootPath: string;
  filePath: string;
  /** 该文件是否已在索引里（没建过索引 / 刚新建还没被 watcher 追上 ⇒ false）。 */
  indexed: boolean;
  /** 谁链到了它。 */
  backlinks: SpaceEdge[];
  /** 它链到了谁（未解析的也在 `unresolvedOutgoing` 里）。 */
  outgoing: SpaceEdge[];
  unresolvedOutgoing: SpaceUnresolvedLink[];
}

/** `space_backlinks` —— 反向链接 + 出链（面板 / 排障）。 */
export function spaceBacklinks(args: Record<string, unknown>): SpaceBacklinksResult {
  const { root, metas } = loadModel();
  const filePath = toRelativeSpacePath(root, args.filePath);
  const { edges, unresolved } = buildSpaceEdges(metas);

  return {
    rootPath: root,
    filePath,
    indexed: metas.some((m) => m.filePath === filePath),
    backlinks: edges.filter((e) => e.to === filePath),
    outgoing: edges.filter((e) => e.from === filePath),
    unresolvedOutgoing: unresolved.filter((u) => u.from === filePath),
  };
}

export interface SpaceTagEntry {
  tag: string;
  /** 有这个标签的文件数。 */
  count: number;
  files: string[];
  /** `files` 是否被 `SPACE_TAG_FILES_LIMIT` 截断（`count` 始终是真实值）。 */
  filesTruncated: boolean;
}

export interface SpaceTagsResult {
  rootPath: string;
  fileCount: number;
  tags: SpaceTagEntry[];
}

/** `space_tags` —— 全空间标签（按文件数降序，同数按标签字典序）。 */
export function spaceTags(_args?: Record<string, unknown>): SpaceTagsResult {
  const { root, metas } = loadModel();
  const byTag = new Map<string, string[]>();
  for (const m of metas) {
    for (const tag of m.tags) {
      const list = byTag.get(tag);
      if (list) list.push(m.filePath);
      else byTag.set(tag, [m.filePath]);
    }
  }

  const tags: SpaceTagEntry[] = [];
  for (const [tag, files] of byTag) {
    const sorted = [...files].sort();
    tags.push({
      tag,
      count: sorted.length,
      files: sorted.slice(0, SPACE_TAG_FILES_LIMIT),
      filesTruncated: sorted.length > SPACE_TAG_FILES_LIMIT,
    });
  }
  tags.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag < b.tag ? -1 : 1));

  return { rootPath: root, fileCount: metas.length, tags };
}

export interface SpaceFileMetaResult {
  rootPath: string;
  filePath: string;
  indexed: boolean;
  /** 大纲（标题层级 + 1-based 行号）。 */
  headings: SpaceHeading[];
  /** 本文件的标签（frontmatter `tags` + 行内 `#tag`，已去重）。 */
  tags: string[];
}

/**
 * `space_file_meta` —— **本文件的解析元数据**（大纲 + 标签）。
 *
 * ⭐ 为什么是「一次读出两个」：它们来自 `kb_file_index` 的**同一行**
 * （`headings_json` / `tags_json`），分开两条命令只会多一次读库、且两个面板可能
 * 拿到不同版本的索引。命令名从 W1-3 初版的 `space_outline` 改成 `space_file_meta`
 * —— 只回大纲却叫 outline 会让「标签去哪拿」永远是个谜。
 */
export function spaceFileMeta(args: Record<string, unknown>): SpaceFileMetaResult {
  const { root, metas } = loadModel();
  const filePath = toRelativeSpacePath(root, args.filePath);
  const meta = metas.find((m) => m.filePath === filePath);
  return {
    rootPath: root,
    filePath,
    indexed: meta !== undefined,
    headings: meta?.headings ?? [],
    tags: meta?.tags ?? [],
  };
}

/* ⛔ 2026-12-07 / plan 167 W0-1：`space_link_graph` 命令已删除。
 *    取证：渲染侧零调用（图谱视图 2026-12-06 起读 `kg_graph`），是纯僵尸。
 *    `SPACE_GRAPH_MAX_NODES` **保留** —— `commands/space-kg.ts` 的 `kg_graph` 仍在用。 */
