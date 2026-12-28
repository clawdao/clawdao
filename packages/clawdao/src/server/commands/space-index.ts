/**
 * `space_index_*` —— **空间文件索引**（plan 166 W1-1 / D3 / D6）。
 *
 * ## 它解决什么
 *
 * W0-5 的 `search_content` 是**扫描式**（每次现读所有文件）。空间一大就慢，
 * 而且**没有任何元数据**可用（标签 / 大纲 / 链接 / 反向链接都要现解析）。
 *
 * ⇒ 本模块在 sidecar 维护两张表（migration `174`）：
 *
 * | 表 | 内容 | 增量判据 |
 * |---|---|---|
 * | `kb_file_index` | size / mtime / content_hash + headings / tags / links | **(size, mtime) 先筛 → hash 确认** ⇒ 没变的文件连读都不读 |
 * | `kb_file_fts` | 正文（**字符级切分**后的 shadow 列，`unicode61`） | 按 `file_path` 先删后插 |
 *
 * ## ⭐ 三条硬纪律
 *
 * 1. **切分只有一处**：`segmentCjk()` 同时被**索引写入**与**查询串**使用。
 *    W0-7 实测（真实语料 1023 md / 4.37 MB，以原始文本 `LIKE` 为真值）：
 *    字符切分 10/12、体积 1.10×；`trigram` 9/12 且 2 字查询全灭、体积 2.27×。
 *    漏掉查询侧切分 = **静默零结果**（守卫 `__tests__/space-index.test.ts` 钉住）。
 * 2. **不接 `root` 参数**：索引永远只对 `resolveSpaceRoot()`（W0-8 的唯一真值）生效。
 *    给了 `root` 就等于多一个「索引到别处去」的入口，而空间只有一个。
 * 3. **FTS 只是候选筛选，不是真值**：命中文件仍由 `commands/fs.ts#searchContent`
 *    的**唯一行匹配实现**逐行复核 ⇒ 索引再陈旧也只会「多读几个文件」，
 *    **不会**返回假命中。索引缺失 / 不可用 ⇒ 自动回到全扫（真值与兜底）。
 *
 * ## ⚠️ 为什么 ASCII 查询**不**走索引（正确性优先于速度）
 *
 * 字符级切分只切 CJK；ASCII 词是**整词一个 token**。
 * 于是子串查询（如 `ell` 命中 `hello`）在 FTS 里**表达不了** ⇒ 走索引会**漏结果**。
 * ⇒ `buildFtsMatchQuery()` 遇到含 ASCII 字母/数字的查询一律返回 `null`
 *   ⇒ 调用方全扫。中文查询（空间的主要用法）才享受索引。
 *
 * @module server/commands/space-index
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'fs';
import { extname, join } from 'path';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { isWithin } from './fs-path';
import { SEARCH_SKIPPED } from './fs';
import { setContentCandidateProvider } from './fs-content-search';
import { resolveSpaceRoot } from './space';
import { extractDocumentTextSync } from '../services/document-text';

/* ───────────────────────────── 常量 ───────────────────────────── */

/**
 * **链接可解析**的扩展名（plan W1-1）。
 *
 * ⚠️ W1-6 起它**不再等于**「可索引的类型」—— 见 `SPACE_INDEXABLE_EXTENSIONS`。
 * 链接解析（`space-links.ts`）刻意继续只用这一份：`[[foo]]` 的 basename 兜底
 * 只应该补 md / txt，不该开始猜 `foo.csv` / `foo.docx`（那会改变 W1-3 已测过的行为）。
 */
export const SPACE_INDEX_EXTENSIONS = ['.md', '.markdown', '.txt'] as const;

/**
 * **索引扫描会读**的扩展名 = 链接可解析的 + W1-6 加的 CSV / DOCX。
 *
 * ⚠️ **PDF 不在里面**：`spaceIndexScan` 是同步的（模块头明写「改成 async 会嵌套
 * 事务并抛错」），而 PDF 抽取（`unpdf`）是 async ⇒ PDF 只能走手动导入与向量层
 * （那两条经命令调用，可以用 async 版本）。这是如实的能力边界，不是遗漏。
 */
export const SPACE_INDEXABLE_EXTENSIONS = [
  ...SPACE_INDEX_EXTENSIONS,
  '.csv',
  '.docx',
] as const;

/** 需要「抽取」而不是直接按 UTF-8 读的扩展名（同步可用的那两种）。 */
export const SPACE_INDEX_EXTRACTED_EXTENSIONS = ['.csv', '.docx'] as const;

/** 单文件上限 —— 与 `search_content` 的默认 `maxFileBytes` 一致（1 MiB）。 */
export const SPACE_INDEX_MAX_FILE_BYTES = 1024 * 1024;

/** 单次扫描最多走多少个文件（防超大空间把 sidecar 卡住）。 */
export const SPACE_INDEX_MAX_FILES = 20000;

/* ───────────────────────────── 切分 ───────────────────────────── */

/**
 * CJK 字符判定（汉字 / 假名 / 谚文 / 兼容汉字）。
 *
 * ⚠️ 范围写死在这里是**有意的**：索引侧与查询侧必须用**同一个**判定，
 * 两处各写一份必然漂移（漂移 = 静默零结果）。
 */
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

/**
 * **字符级切分**（W0-7 裁决）—— 索引与查询共用的唯一实现。
 *
 * 每个 CJK 字符两侧插空格 ⇒ `unicode61` 把它们切成单字 token；
 * ASCII 词保持整词（所以 ASCII 子串查询不能走索引，见模块头）。
 */
export function segmentCjk(text: string): string {
  let out = '';
  for (const ch of text) {
    out += CJK_CHAR.test(ch) ? ` ${ch} ` : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** 查询串里有没有 ASCII 字母/数字（有 ⇒ FTS 表达不了子串语义 ⇒ 不加速）。 */
export function hasAsciiAlnum(query: string): boolean {
  return /[A-Za-z0-9]/.test(query);
}

/**
 * 把用户查询串变成 FTS5 `MATCH` 表达式；**不能安全加速 ⇒ `null`**。
 *
 * 返回的永远是**短语查询**（`"空 间 索 引"`）：要求 token 连续。
 * 它比 `LIKE '%空间索引%'` **更宽**（tokenizer 会忽略标点与空白），
 * 所以作为候选筛选是安全的 —— 假阳性由 `searchContent` 的逐行复核挡掉。
 */
export function buildFtsMatchQuery(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (hasAsciiAlnum(trimmed)) return null;

  const tokens = segmentCjk(trimmed)
    .split(' ')
    // 只留「真的会产生 token」的片段：引号会破坏短语语法，直接丢。
    .filter((t) => t.length > 0 && !t.includes('"'));
  if (tokens.length === 0) return null;
  return `"${tokens.join(' ')}"`;
}

/* ───────────────────────────── 解析 ───────────────────────────── */

export interface SpaceHeading {
  /** 1~6（`#` 的个数）。 */
  level: number;
  text: string;
  /** 1-based 行号。 */
  line: number;
}

export interface SpaceLink {
  /** 链接目标（`[[wiki]]` 的目标，或 markdown 相对链接的路径）。 */
  target: string;
  kind: 'wiki' | 'md';
  line: number;
}

export interface ParsedSpaceFile {
  headings: SpaceHeading[];
  tags: string[];
  links: SpaceLink[];
  /**
   * frontmatter 的 `status`（**小写归一**；没有 frontmatter / 没这个键 ⇒ `null`）。
   *
   * ⭐ W2-3「成稿冻结」的第二个信号（第一个是用户手动评价 `rating`）。
   * 只认用户**自己写在文件里**的 `status: final`；其余推断规则见 migration 176 表头。
   */
  frontmatterStatus: string | null;
}

/**
 * frontmatter 里的 `tags:`（支持 `[a, b]` / `a, b` / 后续 `- a` 列表）与 `status:`。
 *
 * ⚠️ 只做**索引需要的最小集**，不引入完整 YAML 解析（plan §2 说的「复用
 * `services/package/{importer,exporter}.ts`」做不到 —— 那两个文件在 `packages/web`，
 * 而 sidecar 不依赖 web 包）。
 */
function parseFrontmatter(lines: string[]): {
  tags: string[];
  status: string | null;
  endLine: number;
} {
  const tags: string[] = [];
  let status: string | null = null;
  if (lines[0]?.trim() !== '---') return { tags, status, endLine: -1 };

  let i = 1;
  let inTagsBlock = false;
  for (; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const line = raw.trim();
    if (line === '---' || line === '...') break;

    if (/^tags\s*:/.test(line)) {
      const inline = line.slice(line.indexOf(':') + 1).trim().replace(/^\[|\]$/g, '');
      for (const part of inline.split(',')) {
        const t = part.trim().replace(/^['"]|['"]$/g, '').replace(/^#/, '');
        if (t) tags.push(t);
      }
      inTagsBlock = inline.length === 0;
      continue;
    }
    // ⭐ W2-3：`status: final` 是用户自己写的成稿信号 ⇒ 抓下来（**小写归一**，
    //   派生时再比；这里不判断取值，免得「存什么」与「怎么判」两处漂移）。
    if (/^status\s*:/.test(line)) {
      const v = line
        .slice(line.indexOf(':') + 1)
        .trim()
        .replace(/^['"]|['"]$/g, '')
        .toLowerCase();
      status = v.length > 0 ? v : null;
      inTagsBlock = false;
      continue;
    }
    if (inTagsBlock && line.startsWith('-')) {
      const t = line.slice(1).trim().replace(/^['"]|['"]$/g, '').replace(/^#/, '');
      if (t) tags.push(t);
      continue;
    }
    // 别的键 ⇒ 结束 tags 块
    if (line && !line.startsWith('-')) inTagsBlock = false;
  }
  return { tags, status, endLine: i };
}

/** 行内 `#tag` —— 排除标题（`# ` 后带空格）、锚点链接（`(#x)`）、URL 片段。 */
const INLINE_TAG = /(?<![\w#/(])#([\p{L}\p{N}_/-]{1,64})/gu;
const WIKI_LINK = /\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|[^\[\]]*)?\]\]/g;
const MD_LINK = /\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

function isExternalTarget(target: string): boolean {
  return (
    target.startsWith('#') ||
    target.includes('://') ||
    target.startsWith('mailto:') ||
    target.startsWith('tel:')
  );
}

/**
 * 解析一个空间文件（**保留原文语义** —— 只抽索引需要的最小集，不把 Markdown 语法抹平）。
 *
 * ⚠️ 为什么 sidecar 自己有一份（plan §2 写「复用 `services/package/{importer,exporter}.ts`
 * 的 frontmatter 读写」）：
 * 那两个文件在 **`packages/web`**，而 sidecar **不依赖** web 包（也不依赖 shared-utils），
 * ⇒ 字面上的「复用」做不到。这里只实现**索引需要的最小集**（frontmatter tags /
 * 行内 #tag / 标题 / 两种显式链接），不引入第二套「文档 → 纯文本」解析。
 *
 * ⚠️ 2026-12-07 / plan 167 W0-4：渲染侧 `services/knowledgeBase/parser.ts`（那个「把
 * Markdown 语法全抹掉」的解析器）已随既有 KB UI 死代码簇删除 ⇒ 本模块是现在唯一一份
 * 空间文件解析。
 */
export function parseSpaceFile(content: string): ParsedSpaceFile {
  const lines = content.split(/\r?\n/);
  const { tags: fmTags, status: fmStatus, endLine } = parseFrontmatter(lines);
  const tags = [...fmTags];
  const headings: SpaceHeading[] = [];
  const links: SpaceLink[] = [];

  let inFence = false;
  let fenceMarker = '';

  for (let i = 0; i < lines.length; i++) {
    if (i <= endLine) continue; // frontmatter 区间
    const line = lines[i] ?? '';
    const lineNo = i + 1;

    // 代码围栏（``` 或 ~~~）里的东西**不当**标题 / 标签 / 链接
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const marker = fence[1]!;
      if (!inFence) {
        inFence = true;
        fenceMarker = marker[0]!;
      } else if (marker[0] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      headings.push({ level: heading[1]!.length, text: heading[2]!.trim(), line: lineNo });
    }

    INLINE_TAG.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_TAG.exec(line))) {
      const t = m[1]!;
      if (!tags.includes(t)) tags.push(t);
    }

    WIKI_LINK.lastIndex = 0;
    while ((m = WIKI_LINK.exec(line))) {
      const target = m[1]!.trim();
      if (target) links.push({ target, kind: 'wiki', line: lineNo });
    }

    MD_LINK.lastIndex = 0;
    while ((m = MD_LINK.exec(line))) {
      const target = m[2]!.trim();
      if (!target || isExternalTarget(target)) continue;
      links.push({ target, kind: 'md', line: lineNo });
    }
  }

  return { headings, tags, links, frontmatterStatus: fmStatus };
}

/* ───────────────────────────── 落库 ───────────────────────────── */

interface IndexRow {
  size: number;
  mtime_ms: number;
}

function ftsAvailable(db: ReturnType<typeof getMainDb>): boolean {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='kb_file_fts'")
    .all() as Array<{ name?: string }>;
  return rows.length > 0;
}

/**
 * 空间根的**库内标识** —— `resolveSpaceRoot()` 的原样值（已 `path.resolve`，不解 symlink）。
 *
 * ⭐ 为什么库内**不能**存 realpath（2026-12-05 实测踩坑）：
 * macOS 的临时目录 `/var/folders/…` 的 realpath 是 `/private/var/folders/…`。
 * 根**暂时不存在**（未挂载 / 被改名）时 `realpathSync` 会抛 ⇒ 回落成原始路径
 * ⇒ 同一个根在库里有了**两个身份**：`status` 查不到行、`scan` 的清理条件也错位。
 * ⇒ 库内身份用**原始路径**（与存在性无关），realpath 只用于**遍历时的边界判定**。
 */
function dbRootKey(): string {
  return resolveSpaceRoot();
}

/** 遍历用的根（解 symlink；解不了就退回原始路径）。 */
function walkRootOf(rawRoot: string): string {
  try {
    return realpathSync(rawRoot);
  } catch {
    return rawRoot;
  }
}

function deleteRowsFor(db: ReturnType<typeof getMainDb>, root: string, filePath: string): void {
  db.prepare('DELETE FROM kb_file_index WHERE root_path = ? AND file_path = ?').run(root, filePath);
  db.prepare('DELETE FROM kb_file_fts WHERE root_path = ? AND file_path = ?').run(root, filePath);
}

/* ───────────────────────────── 扫描 ───────────────────────────── */

export interface SpaceIndexScanResult {
  rootPath: string;
  /** 走到的白名单文件数（含未变化的）。 */
  scanned: number;
  /** 真的重解析 + 写库的文件数。 */
  indexed: number;
  /** (size, mtime) 命中缓存、**连读都没读**的文件数。 */
  unchanged: number;
  /** 库里已不存在（被删 / 被改名 / 变成非白名单）的行数。 */
  removed: number;
  skippedTooLarge: number;
  skippedBinary: number;
  /** ⭐ W1-6：CSV / DOCX 抽不出纯文本（坏 ZIP / 全是二进制）被跳过的文件数。 */
  skippedUnreadable: number;
  /** FTS 表是否存在（不存在 ⇒ 只写元数据，内容检索回到全扫）。 */
  ftsAvailable: boolean;
  /** 是否因为文件数闸门而提前停（`true` ⇒ 索引不完整）。 */
  truncated: boolean;
  durationMs: number;
  /** ⭐ 单飞：这次调用被正在进行的那次扫描挡掉了（不会嵌套事务）。 */
  skippedBusy?: boolean;
}

/**
 * ⭐ **单飞**（advisor 2026-12-05）：cron / watcher / 检索时的候选刷新都会调扫描，
 * 而扫描内部开事务（`BEGIN`）。sidecar 是单线程 ⇒ 今天不会真并发，
 * 但**任何一处改成 async 就会嵌套事务并抛错**。
 * ⇒ 扫描进行中再来的请求只记一个「待重扫」标记，**不重入**；
 *   当前这次扫完后立刻补一次（保证「最后一次请求」不被丢）。
 */
let scanInFlight = false;
let rescanRequested = false;

/**
 * ⭐ 测试专用钩子：**在扫描事务进行中**执行一段代码（用来验证单飞）。
 * 生产代码不许用它（`__tests__/space-index.test.ts` 之外零引用）。
 */
export const __spaceIndexTestHooks = {
  onDuringScan: null as null | (() => void),
};

/**
 * `space_index_scan` —— **增量**扫一遍空间根。
 *
 * 不接 `root`（永远 `resolveSpaceRoot()`）。可重复调用：没变的文件只做一次 `stat`。
 */
export function spaceIndexScan(_args?: Record<string, unknown>): SpaceIndexScanResult {
  if (scanInFlight) {
    rescanRequested = true;
    return {
      rootPath: dbRootKey(),
      scanned: 0,
      indexed: 0,
      unchanged: 0,
      removed: 0,
      skippedTooLarge: 0,
      skippedBinary: 0,
      skippedUnreadable: 0,
      ftsAvailable: ftsAvailable(getMainDb()),
      truncated: false,
      durationMs: 0,
      /** ⭐ 这次调用被单飞挡掉了（结果由正在进行的那次 + 补扫给出）。 */
      skippedBusy: true,
    };
  }

  scanInFlight = true;
  try {
    let result = runSpaceIndexScan();
    while (rescanRequested) {
      rescanRequested = false;
      result = runSpaceIndexScan();
    }
    return result;
  } finally {
    scanInFlight = false;
    rescanRequested = false;
  }
}

function runSpaceIndexScan(): SpaceIndexScanResult {
  const started = Date.now();
  const root = dbRootKey(); // 库内身份（原始路径）
  const walkRoot = walkRootOf(root); // 遍历与边界判定（realpath）
  const db = getMainDb();
  const hasFts = ftsAvailable(db);

  const result: SpaceIndexScanResult = {
    rootPath: root,
    scanned: 0,
    indexed: 0,
    unchanged: 0,
    removed: 0,
    skippedTooLarge: 0,
    skippedBinary: 0,
    skippedUnreadable: 0,
    ftsAvailable: hasFts,
    truncated: false,
    durationMs: 0,
  };

  // 根不存在（未挂载 / 被改名）⇒ **什么都不删**：否则一次瞬时故障就把索引清空。
  if (!existsSync(walkRoot)) {
    result.durationMs = Date.now() - started;
    return result;
  }

  const seen = new Set<string>();
  const stack: string[] = [''];

  db.exec('BEGIN');
  try {
    // ⭐ 测试专用：验证「扫描进行中再请求一次」不会嵌套事务
    __spaceIndexTestHooks.onDuringScan?.();
    while (stack.length > 0) {
      const relDir = stack.pop() as string;
      const absDir = relDir ? join(walkRoot, relDir) : walkRoot;
      let entries;
      try {
        entries = readdirSync(absDir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      for (const entry of entries) {
        if (SEARCH_SKIPPED.has(entry.name)) continue;
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const abs = join(absDir, entry.name);

        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        let size = 0;
        let mtimeMs = 0;
        if (entry.isSymbolicLink()) {
          // 软链：只有 realpath 仍落在根内才跟（与 search_content 同款边界）
          let real: string;
          try {
            real = realpathSync(abs);
          } catch {
            continue;
          }
          if (!isWithin(walkRoot, real)) continue;
          let st;
          try {
            st = statSync(real);
          } catch {
            continue;
          }
          isDir = st.isDirectory();
          isFile = st.isFile();
          size = st.size;
          mtimeMs = Math.floor(st.mtimeMs);
        } else {
          let st;
          try {
            st = statSync(abs);
          } catch {
            continue;
          }
          size = st.size;
          mtimeMs = Math.floor(st.mtimeMs);
        }

        if (isDir) {
          stack.push(rel);
          continue;
        }
        if (!isFile) continue;

        const ext = extname(entry.name).toLowerCase();
        if (!(SPACE_INDEXABLE_EXTENSIONS as readonly string[]).includes(ext)) continue;

        if (result.scanned >= SPACE_INDEX_MAX_FILES) {
          result.truncated = true;
          break;
        }
        result.scanned++;
        seen.add(rel);

        if (size > SPACE_INDEX_MAX_FILE_BYTES) {
          result.skippedTooLarge++;
          deleteRowsFor(db, root, rel); // 变大后不该再被索引到
          continue;
        }

        const existing = db
          .prepare('SELECT size, mtime_ms FROM kb_file_index WHERE root_path = ? AND file_path = ?')
          .get(root, rel) as IndexRow | undefined;
        if (existing && existing.size === size && existing.mtime_ms === mtimeMs) {
          result.unchanged++; // ⭐ 连内容都不读
          continue;
        }

        let content: string;
        try {
          const buf = readFileSync(abs);
          if ((SPACE_INDEX_EXTRACTED_EXTENSIONS as readonly string[]).includes(ext)) {
            // ⭐ W1-6：CSV / DOCX 不是纯文本，先抽成纯文本再进索引。
            //   抽不出来（坏 ZIP / 全是二进制）⇒ **如实计数并删掉旧行**，
            //   不许把空串当内容写进去（那会让检索命中一段乱码）。
            const extracted = extractDocumentTextSync(rel, new Uint8Array(buf));
            if (!extracted || !extracted.ok) {
              result.skippedUnreadable++;
              deleteRowsFor(db, root, rel);
              continue;
            }
            content = extracted.text;
          } else {
            if (buf.includes(0)) {
              result.skippedBinary++;
              deleteRowsFor(db, root, rel);
              continue;
            }
            content = buf.toString('utf-8');
          }
        } catch {
          continue; // 读不了（权限 / 竞态）⇒ 保留旧行，不让整次扫描失败
        }

        // ⭐ 非 markdown 的抽取文本**不做**标签 / 链接 / 大纲解析：
        //   CSV 里的 `#` 会变假标签，DOCX 里的 `[[x]]` 会成假链接 ——
        //   宁可没有，也不要往标签面板与链接图里灌噪声。
        //   `frontmatterStatus` 同理：抽取文本里没有 frontmatter 可信。
        const parsed: ParsedSpaceFile = (SPACE_INDEX_EXTRACTED_EXTENSIONS as readonly string[]).includes(ext)
          ? { headings: [], tags: [], links: [], frontmatterStatus: null }
          : parseSpaceFile(content);
        const hash = createHash('sha256').update(content).digest('hex');

        // ⭐ `rating` / `maturity` **故意不在列清单里**：
        //   · `rating` 是**用户评价**（W2-4 的 `space_file_rate` 写）⇒ 重新索引一个
        //     文件绝不能把用户给过的评价冲掉；
        //   · `maturity` 是**派生值**（`deriveSpaceMaturity`）⇒ 不落库，见 migration 176 表头。
        db.prepare(
          `INSERT INTO kb_file_index
             (root_path, file_path, size, mtime_ms, content_hash, headings_json, tags_json, links_json, frontmatter_status, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(root_path, file_path) DO UPDATE SET
             size               = excluded.size,
             mtime_ms           = excluded.mtime_ms,
             content_hash       = excluded.content_hash,
             headings_json      = excluded.headings_json,
             tags_json          = excluded.tags_json,
             links_json         = excluded.links_json,
             frontmatter_status = excluded.frontmatter_status,
             indexed_at         = excluded.indexed_at`,
        ).run(
          root,
          rel,
          size,
          mtimeMs,
          hash,
          JSON.stringify(parsed.headings),
          JSON.stringify(parsed.tags),
          JSON.stringify(parsed.links),
          parsed.frontmatterStatus,
          nowRfc3339(),
        );

        if (hasFts) {
          db.prepare('DELETE FROM kb_file_fts WHERE root_path = ? AND file_path = ?').run(root, rel);
          db.prepare('INSERT INTO kb_file_fts (root_path, file_path, body) VALUES (?, ?, ?)').run(
            root,
            rel,
            segmentCjk(content),
          );
        }
        result.indexed++;
      }
      if (result.truncated) break;
    }

    // 库里还在、但这次没走到的行 ⇒ 文件已删 / 改名 / 变成非白名单
    const rows = db
      .prepare('SELECT file_path FROM kb_file_index WHERE root_path = ?')
      .all(root) as Array<{ file_path: string }>;
    for (const row of rows) {
      if (seen.has(row.file_path)) continue;
      // ⛔ 被闸门截断时**不能**当「已删除」—— 那会把没走到的文件全清掉
      if (result.truncated) break;
      deleteRowsFor(db, root, row.file_path);
      result.removed++;
    }

    // 换过空间根 ⇒ 老根的行没用了（复合主键已经防住互相覆盖，这里防无限增长）
    db.prepare('DELETE FROM kb_file_index WHERE root_path != ?').run(root);
    if (hasFts) db.prepare('DELETE FROM kb_file_fts WHERE root_path != ?').run(root);

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 回滚失败不掩盖原始错误 */
    }
    throw err;
  }

  result.durationMs = Date.now() - started;
  return result;
}

export interface SpaceIndexStatus {
  rootPath: string;
  fileCount: number;
  lastIndexedAt: string | null;
  ftsAvailable: boolean;
  extensions: string[];
}

/** `space_index_status` —— 索引现状（UI / 排障用；**不触发扫描**）。 */
export function spaceIndexStatus(_args?: Record<string, unknown>): SpaceIndexStatus {
  const root = dbRootKey();
  const db = getMainDb();
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n, MAX(indexed_at) AS last FROM kb_file_index WHERE root_path = ?',
    )
    .get(root) as { n?: number; last?: string | null } | undefined;

  return {
    rootPath: root,
    fileCount: Number(row?.n ?? 0),
    lastIndexedAt: row?.last ?? null,
    ftsAvailable: ftsAvailable(db),
    extensions: [...SPACE_INDEXABLE_EXTENSIONS],
  };
}

/* ───────────────────── search_content 的候选筛选 ───────────────────── */

/**
 * 给 `search_content` 用的**候选文件集**（相对路径，`/` 分隔）。
 *
 * 返回 `null` ⇒ 调用方必须**全扫**（正则 / 含 ASCII / 非空间根 / FTS 不可用 / 索引刷新失败）。
 * 返回数组（含空数组）⇒ 索引是**刚刷新过**的，数组即候选（空 = 没有候选）。
 *
 * ⚠️ 每次调用都会先做一次**增量**刷新（只 `stat`，没变的文件不读）——
 * 宁可多花一次 stat，也不能拿陈旧索引漏结果。
 */
export function ftsCandidatePaths(
  rootPath: string,
  query: string,
  opts: { regex: boolean },
): string[] | null {
  if (opts.regex) return null;
  const match = buildFtsMatchQuery(query);
  if (match === null) return null;

  let root: string;
  try {
    root = dbRootKey();
  } catch {
    return null;
  }
  // 调用方可能传原始路径、也可能传已解 symlink 的路径（`search_content` 走 `resolvePath`）
  // ⇒ 两边都规范化后再比，别因为 `/var` vs `/private/var` 判成「不是空间根」。
  if (rootPath !== root && walkRootOf(rootPath) !== walkRootOf(root)) return null;

  const db = getMainDb();
  if (!ftsAvailable(db)) return null;

  try {
    const scan = spaceIndexScan();
    if (!scan.ftsAvailable || scan.truncated) return null;
  } catch {
    return null; // 索引刷新失败 ⇒ 全扫（真值兜底）
  }

  const rows = db
    .prepare('SELECT file_path FROM kb_file_fts WHERE kb_file_fts MATCH ? AND root_path = ?')
    .all(match, root) as Array<{ file_path: string }>;
  return rows.map((r) => r.file_path).sort();
}

// ⭐ 注册为 `search_content` 的**唯一**候选来源（fs.ts 不 import 本模块 ⇒ 无循环依赖）。
setContentCandidateProvider(ftsCandidatePaths);
