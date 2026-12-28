/**
 * `fs-content-search` —— **按内容检索**（plan 166 W0-5 实现 / W1-1 接索引）。
 *
 * ⚠️ 为什么从 `commands/fs.ts` 拆出来（2026-12-05）：
 * `fs.ts` 接上索引候选筛选后撞了 **800 行硬门禁**（827 行）。门禁要求「拆文件或加豁免」，
 * 而豁免会让门禁失去牙齿 ⇒ 拆。这里是**唯一**的行匹配实现，拆出来只是换了文件，
 * 没有第二份实现（守卫 `__tests__/space-index.test.ts` ③ 钉住「`matchContent` 只有一份」）。
 *
 * ⚠️ 依赖方向（避免循环）：本模块 → `fs.ts`（取 `SEARCH_SKIPPED` / `statOf` / `rootOnly`），
 * `fs.ts` **不** import 本模块。
 */

import { readFileSync, readdirSync, realpathSync, statSync } from 'fs';
import { join } from 'path';

import { extname } from 'path';

import { isWithin, resolvePath } from './fs-path';
import { extractDocumentTextSync } from '../services/document-text';
import { SEARCH_SKIPPED, rootOnly, statOf } from './fs';

/* ── plan 166 W0-5：按**内容**检索（⭐ 全仓唯一的行匹配实现）─────────── */

/**
 * ## 为什么新建（2026-12-05 取证）
 *
 * plan 166 W0-5 原文写「复用 `services/skills/{grep,code_search}.ts` 已有匹配实现」。
 * 取证结果：**那两个文件在 `packages/web`（渲染进程）**，而 sidecar 不依赖 web 包
 * ⇒ 字面上的「复用」做不到。它们的实情更糟：
 *
 * - `code_search.ts` 的默认 transport 是**空桩**（`listFiles: async () => []`）
 *   ⇒ 这个 skill 今天**恒返回「未找到可搜索的文件」**，是死的；
 * - `grep.ts` 的默认 transport 调 `list_directory` / `read_text_file` **不带 `root`**
 *   ⇒ 能用，但**没有越界防护**。
 *
 * ⇒ 裁决：**匹配实现只留一份，放在这里**；两个 skill 的默认 transport 改为
 *   委托本命令（`code_search` 因此复活、`grep` 因此获得边界防护）。
 *   守卫 `packages/web/src/services/skills/__tests__/single-content-matcher.test.ts`
 *   钉住「两个 skill 文件里不许再有本地逐行匹配循环」。
 *
 * ## 契约
 *
 * | 参数 | 说明 |
 * |---|---|
 * | `root` | **必填**（无 root 的旧形状**不接** —— 不给无边界入口配内容检索） |
 * | `query` | 非空；`regex=false`（默认）时按**字面**匹配 |
 * | `regex` | `true` ⇒ 当正则用（长度上限 500 字符，编译失败抛 `INVALID_REGEX`） |
 * | `caseSensitive` | 默认 `true` |
 * | `exclude` | 额外跳过的目录名（与 `SEARCH_SKIPPED` 取并集，`.trash` 永远跳） |
 * | `maxFiles` / `maxFileBytes` / `limit` / `timeoutMs` | 闸门，默认 1000 / 1 MiB / 500 / 5000ms |
 *
 * 返回的 `path` 是**相对 root、`/` 分隔**（与 `search_files` / 垃圾箱一致）。
 *
 * ## ⚠️ 三条安全口径
 *
 * 1. **软链**：只有 `realpath` 仍落在 root 内才跟；指向 root 外的**跳过**（不报错、不越界）。
 * 2. **二进制**：内容含 NUL 字节 ⇒ 跳过（不把二进制当文本扫）。
 * 3. **行文本截断**：单行超过 500 字符截断加 `…` —— 否则 1 MiB 单行 × 500 命中 = 500MB 响应。
 *
 * ## 与 W0-7 / W1-1 的关系
 *
 * 本命令是**扫描式**实现（无索引、每次现读）—— 它是**真值与兜底**。
 * W1-1 的增量索引落地后，按 W0-7 裁决（字符级切分 shadow 列 + `unicode61` FTS5）
 * **只换本命令的内部实现，外部契约不变**。
 */

export interface ContentMatch {
  /** 相对 root 的路径（`/` 分隔）。 */
  path: string;
  /** 1-based 行号。 */
  line: number;
  /** 命中的那一行（超长截断，见 `MAX_MATCH_TEXT_CHARS`）。 */
  text: string;
}

export interface ContentSearchStats {
  scannedFiles: number;
  matchedFiles: number;
  truncated: boolean;
  truncatedBy: 'timeout' | 'limit' | 'files' | null;
  caseSensitive: boolean;
  regex: boolean;
}

export interface ContentSearchResult {
  matches: ContentMatch[];
  stats: ContentSearchStats;
}

const DEFAULT_MAX_FILES = 1000;
const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_MATCH_LIMIT = 500;
const DEFAULT_TIMEOUT_MS = 5000;
/** 正则长度上限 —— 病态正则会卡住单线程 sidecar（advisor 2026-12-05）。 */
const MAX_PATTERN_CHARS = 500;
/** 单行文本上限 —— 防「1 MiB 单行 × 500 命中」的巨型响应。 */
const MAX_MATCH_TEXT_CHARS = 500;

/**
 * ⭐ v1.0.38 / plan 166 W1-1 —— **候选文件集提供者**（唯一注册点）。
 *
 * `search_content` 的**行匹配实现仍然只有这一份**；索引只负责「先挑出可能命中的文件」，
 * 挑完仍逐行复核 ⇒ 索引陈旧 / 缺失只会多读几个文件，**不会**产生假命中。
 *
 * ⚠️ 为什么用注册而不是 `import`：提供者住在 `commands/space-index.ts`，
 * 而那个模块要 `import { SEARCH_SKIPPED }` 自本文件 ⇒ 直接互相 import 会成环。
 * 注册后：sidecar 启动时 `registry.ts` 载入命令模块 ⇒ 自动接上；
 * 没接上（模块没被载入）⇒ `null` ⇒ 全扫，**行为退化成 W0-5 的扫描式**。
 */
export type ContentCandidateProvider = (
  rootPath: string,
  query: string,
  opts: { regex: boolean },
) => string[] | null;

let contentCandidateProvider: ContentCandidateProvider | null = null;

export function setContentCandidateProvider(provider: ContentCandidateProvider | null): void {
  contentCandidateProvider = provider;
}

/* ── plan 166 W2-4：按用户评价给结果加权（**可选**，默认关）─────────── */

/**
 * 相对路径 → 权重。未注册 ⇒ 不加权。
 *
 * ⭐ 与 `ContentCandidateProvider` 同一形态：注册在**提供方模块的尾部**
 * ⇒ 本模块不 import 任何空间模块（无循环依赖），也永远不知道「评价」是什么。
 */
export type ContentBoostProvider = (rootPath: string) => Map<string, number>;

let contentBoostProvider: ContentBoostProvider | null = null;

export function setContentBoostProvider(provider: ContentBoostProvider | null): void {
  contentBoostProvider = provider;
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

export function searchContent(args: Record<string, unknown>): ContentSearchResult {
  const root = rootOnly(args);
  if (root === undefined) throw new Error('search_content requires a root');
  const rootPath = resolvePath(root, '.');

  const query = String(args.query ?? '');
  if (query.length === 0) throw new Error('search_content requires a non-empty query');

  const useRegex = args.regex === true;
  const caseSensitive = args.caseSensitive !== false;
  const maxFiles = clampInt(args.maxFiles, 1, 10000, DEFAULT_MAX_FILES);
  const maxFileBytes = clampInt(args.maxFileBytes, 1, 50 * 1024 * 1024, DEFAULT_MAX_FILE_BYTES);
  const limit = clampInt(args.limit, 1, 5000, DEFAULT_MATCH_LIMIT);
  const timeoutMs = clampInt(args.timeoutMs, 100, 60000, DEFAULT_TIMEOUT_MS);

  let re: RegExp | null = null;
  if (useRegex) {
    if (query.length > MAX_PATTERN_CHARS) {
      throw new Error(
        `search_content: INVALID_PATTERN 正则过长（${query.length} > ${MAX_PATTERN_CHARS} 字符）`,
      );
    }
    try {
      // ⚠️ 不加 `g`：逐行 `test` 时 `g` 会带 `lastIndex` 状态 ⇒ 漏命中。
      re = new RegExp(query, caseSensitive ? '' : 'i');
    } catch (err) {
      throw new Error(
        `search_content: INVALID_REGEX ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const needle = caseSensitive ? query : query.toLowerCase();

  // `.trash` 在 `SEARCH_SKIPPED` 里 ⇒ 垃圾箱里的东西**永远**搜不到（用户已经删了）。
  const skipped = new Set<string>(SEARCH_SKIPPED);
  if (Array.isArray(args.exclude)) {
    for (const name of args.exclude) {
      if (typeof name === 'string' && name.length > 0) skipped.add(name);
    }
  }

  const deadline = Date.now() + timeoutMs;
  const matches: ContentMatch[] = [];
  let scannedFiles = 0;
  let matchedFiles = 0;
  let truncatedBy: ContentSearchStats['truncatedBy'] = null;

  /** 逐行匹配一个文件的内容（**唯一的行匹配实现**）；返回是否命中 + 是否撞上 limit。 */
  const matchContent = (content: string, rel: string): { hit: boolean; limitHit: boolean } => {
    const lines = content.split(/\r?\n/);
    let hit = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const matched = re
        ? re.test(line)
        : (caseSensitive ? line : line.toLowerCase()).includes(needle);
      if (!matched) continue;
      hit = true;
      matches.push({
        path: rel,
        line: i + 1,
        text:
          line.length > MAX_MATCH_TEXT_CHARS
            ? `${line.slice(0, MAX_MATCH_TEXT_CHARS)}…`
            : line,
      });
      if (matches.length >= limit) return { hit, limitHit: true };
    }
    return { hit, limitHit: false };
  };

  /**
   * 读文件 + 二进制闸门；读不了（权限 / 竞态 / 二进制）⇒ `null`。
   *
   * ⭐ plan 166 W1-6：CSV / DOCX 先**同步抽成纯文本**再扫 —— 否则索引把它们当候选、
   * 这里却读到二进制 ⇒ 候选命中但一条结果都没有（用户以为「搜不到」）。
   * 抽取失败 ⇒ `null`（与二进制同待遇，不产生假命中）。
   * ⚠️ PDF 不处理：抽取是 async，而本函数必须同步（行匹配在同一个循环里）。
   */
  const readText = (abs: string): string | null => {
    try {
      const buf = readFileSync(abs);
      const ext = extname(abs).toLowerCase();
      if (ext === '.csv' || ext === '.docx') {
        const extracted = extractDocumentTextSync(abs, new Uint8Array(buf));
        return extracted && extracted.ok ? extracted.text : null;
      }
      if (buf.includes(0)) return null; // 二进制 ⇒ 不当文本扫
      return buf.toString('utf-8');
    } catch {
      return null;
    }
  };

  // ⭐ plan 166 W1-1 —— 索引候选（`null` ⇒ 全扫）。提供者炸了也全扫（真值兜底）。
  let candidates: string[] | null = null;
  if (contentCandidateProvider) {
    try {
      candidates = contentCandidateProvider(rootPath, query, { regex: useRegex });
    } catch {
      candidates = null;
    }
  }

  if (candidates !== null) {
    // ── 索引候选路径：只读候选文件，但**逐行复核仍是上面那份实现** ──
    for (const rel of candidates) {
      if (Date.now() > deadline) {
        truncatedBy = 'timeout';
        break;
      }
      // 调用方额外要求的 `exclude` 目录（索引本身已经跳过了 SEARCH_SKIPPED）
      if (rel.split('/').some((seg) => skipped.has(seg))) continue;
      const abs = join(rootPath, rel);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (st.size > maxFileBytes) continue;
      if (scannedFiles >= maxFiles) {
        truncatedBy = 'files';
        break;
      }
      const content = readText(abs);
      if (content === null) continue;
      scannedFiles++;
      const { hit, limitHit } = matchContent(content, rel);
      if (hit) matchedFiles++;
      if (limitHit) {
        truncatedBy = 'limit';
        break;
      }
    }
  } else {
    const stack: string[] = [''];
    outer: while (stack.length > 0) {
      if (Date.now() > deadline) {
        truncatedBy = 'timeout';
        break;
      }
      const relDir = stack.pop() as string;
      const absDir = relDir ? join(rootPath, relDir) : rootPath;
      let entries;
      try {
        entries = readdirSync(absDir, { withFileTypes: true });
      } catch {
        continue;
      }
      // 目录项顺序依赖文件系统 ⇒ 排序让结果稳定可复现（测试与 UI 都受益）
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      for (const entry of entries) {
        if (skipped.has(entry.name)) continue;
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const abs = join(absDir, entry.name);

        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        let size = 0;
        if (entry.isSymbolicLink()) {
          // ⭐ 软链：只有 realpath 仍落在 root 内才跟；指向 root 外的**跳过**（不越界）
          let real: string;
          try {
            real = realpathSync(abs);
          } catch {
            continue;
          }
          if (!isWithin(rootPath, real)) continue;
          const st = statOf(real);
          if (!st) continue;
          isDir = st.isDirectory();
          isFile = st.isFile();
          size = st.size;
        } else {
          const st = statOf(abs);
          if (!st) continue;
          size = st.size;
        }

        if (isDir) {
          stack.push(rel);
          continue;
        }
        if (!isFile) continue;
        if (size > maxFileBytes) continue;
        if (scannedFiles >= maxFiles) {
          truncatedBy = 'files';
          break outer;
        }

        const content = readText(abs);
        if (content === null) continue;
        scannedFiles++;

        const { hit, limitHit } = matchContent(content, rel);
        if (hit) matchedFiles++;
        if (limitHit) {
          truncatedBy = 'limit';
          break outer;
        }
        if (Date.now() > deadline) {
          truncatedBy = 'timeout';
          break outer;
        }
      }
    }
  }

  // ⭐ plan 166 W2-4 —— 按用户评价加权（**只在显式要求时**）。
  //   ⚠️ 默认关：既有调用方（`grep` / `code_search` 两个 skill、其余命令）的
  //   结果顺序**逐字不变** —— 「结果顺序稳定」是 W0-5 的外部契约。
  //   加权是**稳定排序**：同权重的命中保持原来的相对顺序。
  if (args.boostRated === true && contentBoostProvider) {
    try {
      const weights = contentBoostProvider(rootPath);
      if (weights.size > 0) {
        matches.sort((a, b) => (weights.get(b.path) ?? 0) - (weights.get(a.path) ?? 0));
      }
    } catch {
      // 加权失败 ⇒ 保持原顺序。**检索本身不许因为一个排序增强而失败。**
    }
  }

  return {
    matches,
    stats: {
      scannedFiles,
      matchedFiles,
      truncated: truncatedBy !== null,
      truncatedBy,
      caseSensitive,
      regex: useRegex,
    },
  };
}
