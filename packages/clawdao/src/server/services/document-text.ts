/**
 * server/services/document-text —— **文档转纯文本，全仓唯一一处**（plan 166 W1-6）。
 *
 * ## 为什么在 sidecar，而且只有一处
 *
 * `global-dev-rules.md` §5.9：知识库检索 / 分块嵌入只有一处实现 —— 抽取同理。
 * 两条链路都要用它：
 *
 * | 链路 | 谁调 |
 * |---|---|
 * | 空间索引（W1-1 的 `space-index.ts`） | sidecar 自己读磁盘（`extractDocumentTextSync`） |
 * | 按内容检索（`fs-content-search.ts`） | sidecar 自己读磁盘（`extractDocumentTextSync`） |
 *
 * ⚠️ 2026-12-07 / plan 167 N2：**`extract_document_text` 命令已删除**（连同
 * `commands/extract-text.ts`、注册项、白名单与它的 4 个用例）。
 * 起因：它唯一的渲染侧调用方 `services/knowledgeBase/parser.ts` 已随既有 KB UI 死代码簇
 * （W0-4）删除 ⇒ 零调用方。原表另外两行也**本来就不准**：
 * · 「手动导入的知识库（`KnowledgeBaseImport` / `KnowledgeBaseCreator`）」本就不渲染；
 * · 「向量层 `indexSpaceVectors` 经同一个命令读回纯文本」是错的 ——
 *   `services/space/spaceVector.ts:226` 实测走 `invoke('read_text_file')`。
 *
 * ⚠️ 本模块**保留**（唯一实现）：两条活链路都走它的同步版 `extractDocumentTextSync`。
 * 异步版 `extractDocumentText` 现在**没有生产调用方**，只剩 `document-text.test.ts` 守着
 * —— 留它是因为它是本模块对外的完整 API 面；是否连它一起收掉，另议。
 *
 * ## 三种格式
 *
 * | 格式 | 怎么抽 | 依赖 |
 * |---|---|---|
 * | CSV | RFC4180 解析（引号内可含逗号 / 换行 / 双引号转义）→ 制表符分隔的纯文本 | **零** |
 * | DOCX | DOCX 就是 ZIP：`word/document.xml` 用 `zlib.inflateRawSync` 解出来，再剥 XML 标签 | **零**（Bun 自带 zlib，已实测） |
 * | PDF | `unpdf`（serverless 友好的轻量实现，内部自带 pdfjs；**实测 Bun 下 79ms / 1 页**） | `unpdf@2.2.3` |
 *
 * ## ⚠️ 必须如实的三件事
 *
 * 1. **扫描件（图片型 PDF）没有文字层** ⇒ 抽出来是空 ⇒ `ok: false`，
 *    调用方**如实跳过并计数**，不许把空串当内容写进索引。
 * 2. **PDF 的中文抽取质量取决于 PDF 自带不自带 ToUnicode 映射**。
 *    实测：jsPDF 用非嵌入字体写的中文抽出来是乱码（`向量层` → `T ‘Ï\B`）。
 *    ⇒ 这里只做**保守闸门**（空 / 含 NUL 与 C0 控制字符 / 大部分不是文字），
 *    **不承诺中文 PDF 一定抽对**；抽出来像垃圾的会被判 `ok: false` 而不是污染索引。
 * 3. **不抽 markdown / txt** —— 那两种直接按 UTF-8 读，本来就是文本。
 */

import { inflateRawSync } from 'node:zlib';

/** 这三种走抽取；`.md` / `.markdown` / `.txt` 直接按 UTF-8 读。 */
export const EXTRACTABLE_EXTENSIONS = ['.pdf', '.docx', '.csv'] as const;

export type ExtractKind = 'pdf' | 'docx' | 'csv';

export interface ExtractResult {
  ok: boolean;
  kind: ExtractKind;
  text: string;
  /** `ok === false` 时给调用方如实回报的原因。 */
  reason?: 'empty' | 'control-chars' | 'not-text' | 'unreadable' | 'no-text-layer';
}

/** 抽取结果的文本上限（与索引的单文件上限同量级，防止把内存撑爆）。 */
export const EXTRACT_MAX_CHARS = 2 * 1024 * 1024;

function extOf(fileName: string): string {
  const at = fileName.lastIndexOf('.');
  return at < 0 ? '' : fileName.slice(at).toLowerCase();
}

export function isExtractable(fileName: string): boolean {
  return (EXTRACTABLE_EXTENSIONS as readonly string[]).includes(extOf(fileName));
}

/* ───────────────────────────── 质量闸门 ───────────────────────────── */

/**
 * 抽出来的字符串像不像「文字」。
 *
 * 保守到宁可误杀：宁可把一份能读的文档判成「读不出」（调用方如实跳过），
 * 也不要把二进制垃圾写进 FTS 索引 —— 后者会让检索命中一段乱码，
 * 用户完全看不出是抽取问题（这正是本仓反复踩的「静默错误」）。
 */
export function looksLikeText(text: string): { ok: true } | { ok: false; reason: 'empty' | 'control-chars' | 'not-text' } {
  if (text.trim().length === 0) return { ok: false, reason: 'empty' };
  // NUL 与 C0 控制字符（\t \n \r 除外）⇒ 基本可以断定是二进制。
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    return { ok: false, reason: 'control-chars' };
  }
  // 统计「像文字」的字符占比：字母 / 数字 / CJK / 常见标点 / 空白。
  const chars = Array.from(text);
  let textual = 0;
  for (const ch of chars) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x20) {
      textual += 1; // 空白与控制符已在上一步排除
    } else if (
      (cp >= 0x21 && cp <= 0x7e) || // ASCII 可见
      (cp >= 0xa0 && cp <= 0x24f) || // Latin-1 补充 / Latin Extended-A
      (cp >= 0x3000 && cp <= 0x9fff) || // CJK 标点 / 假名 / 汉字
      (cp >= 0xac00 && cp <= 0xd7af) || // 谚文
      (cp >= 0xff00 && cp <= 0xffef) // 全角
    ) {
      textual += 1;
    }
  }
  if (textual / chars.length < 0.8) return { ok: false, reason: 'not-text' };
  return { ok: true };
}

/* ───────────────────────────── CSV ───────────────────────────── */

/**
 * RFC4180 解析：引号内的逗号 / 换行原样保留，`""` 是转义的双引号。
 * 产出一行一个记录、字段用制表符分隔 —— 全文检索只关心「词在哪」，
 * 不关心列结构，所以不引入 papaparse。
 */
export function parseCsv(raw: string): string {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // 去 BOM
  const rows: string[] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row.join('\t'));
      row = [];
      field = '';
    } else if (ch === '\r') {
      // CRLF 的 \r 直接忽略
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row.join('\t'));
  }
  return rows.filter((r) => r.trim().length > 0).join('\n');
}

/* ───────────────────────────── DOCX ───────────────────────────── */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

/** 从尾部找 EOCD（end of central directory），返回它的偏移；找不到返回 -1。 */
function findEocd(buf: Uint8Array): number {
  // EOCD 最小 22 字节，注释最长 65535。
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      return i;
    }
  }
  return -1;
}

function readZipEntries(buf: Uint8Array): ZipEntry[] {
  const eocd = findEocd(buf);
  if (eocd < 0) return [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > buf.length) break;
    // 中央目录项签名 0x02014b50
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localHeaderOffset = view.getUint32(at + 42, true);
    const name = Buffer.from(buf.subarray(at + 46, at + 46 + nameLen)).toString('utf8');
    out.push({ name, method, compressedSize, localHeaderOffset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 读出一个 ZIP 条目的内容；只支持 stored(0) 与 deflate(8)，其它返回 null。 */
function readZipEntry(buf: Uint8Array, entry: ZipEntry): Uint8Array | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const at = entry.localHeaderOffset;
  if (at + 30 > buf.length) return null;
  if (view.getUint32(at, true) !== 0x04034b50) return null; // 本地文件头签名
  const nameLen = view.getUint16(at + 26, true);
  const extraLen = view.getUint16(at + 28, true);
  const dataStart = at + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    try {
      return new Uint8Array(inflateRawSync(Buffer.from(data)));
    } catch {
      return null;
    }
  }
  return null;
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : whole;
    }
    if (body.startsWith('#')) {
      const cp = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : whole;
    }
    return XML_ENTITIES[body] ?? whole;
  });
}

/**
 * DOCX → 纯文本。
 *
 * 只读 `word/document.xml`（正文）。段落 `<w:p>` 变行，`<w:tab/>` 变制表符，
 * `<w:br/>` 变行；其余标签剥掉。表格单元格 `<w:tc>` 用制表符分隔 ——
 * 表格里的文字本身是要能被检索到的。
 */
export function extractDocxText(bytes: Uint8Array): string | null {
  const entries = readZipEntries(bytes);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) return null;
  const raw = readZipEntry(bytes, doc);
  if (!raw) return null;
  const xml = Buffer.from(raw).toString('utf8');
  // ⭐ 表格单元格用哨兵先占位：单元格里本身有 `</w:p>`（会先变行），
  // 直接把 `</w:tc>` 换成制表符会得到「单元格A\n\t单元格B」这种断行。
  const CELL = '\u0001';
  const withBreaks = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:tc>/g, CELL)
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(new RegExp('\\n' + CELL, 'g'), '\t')
    .replace(new RegExp(CELL, 'g'), '\t');
  return decodeXmlEntities(withBreaks)
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .filter((l) => l.trim().length > 0)
    .join('\n');
}

/* ───────────────────────────── PDF ───────────────────────────── */

async function extractPdfText(bytes: Uint8Array): Promise<string | null> {
  try {
    const { extractText } = await import('unpdf');
    const r = await extractText(bytes, { mergePages: true });
    const text = typeof r.text === 'string' ? r.text : Array.isArray(r.text) ? r.text.join('\n') : '';
    return text;
  } catch {
    return null;
  }
}

/* ───────────────────────────── 统一入口 ───────────────────────────── */

/**
 * 把一个二进制文档抽成纯文本。
 *
 * @param fileName 只用扩展名决定走哪条路
 * @param bytes    文件原始字节（**不是** UTF-8 解码后的字符串 —— 那对 PDF/DOCX 是垃圾）
 */
export async function extractDocumentText(
  fileName: string,
  bytes: Uint8Array,
): Promise<ExtractResult> {
  const ext = extOf(fileName);
  const kind: ExtractKind | null =
    ext === '.pdf' ? 'pdf' : ext === '.docx' ? 'docx' : ext === '.csv' ? 'csv' : null;
  if (!kind) {
    return { ok: false, kind: 'pdf', text: '', reason: 'unreadable' };
  }

  let text: string | null;
  if (kind === 'csv') {
    text = parseCsv(Buffer.from(bytes).toString('utf8'));
  } else if (kind === 'docx') {
    text = extractDocxText(bytes);
    if (text === null) return { ok: false, kind, text: '', reason: 'unreadable' };
  } else {
    text = await extractPdfText(bytes);
    // 抽不出文字（加密 / 损坏 / 扫描件）⇒ 如实报「没有文字层」，别当成空内容写进索引。
    if (text === null) return { ok: false, kind, text: '', reason: 'unreadable' };
    if (text.trim().length === 0) return { ok: false, kind, text: '', reason: 'no-text-layer' };
  }

  const clipped = text.length > EXTRACT_MAX_CHARS ? text.slice(0, EXTRACT_MAX_CHARS) : text;
  const verdict = looksLikeText(clipped);
  if (!verdict.ok) return { ok: false, kind, text: '', reason: verdict.reason };
  return { ok: true, kind, text: clipped };
}

/**
 * **同步**版本 —— 只处理 CSV / DOCX；PDF 返回 `null`。
 *
 * ## 为什么需要它（W1-6 的硬约束）
 *
 * `commands/space-index.ts#spaceIndexScan` 是**同步**的，且模块头明写
 * 「任何一处改成 async 就会嵌套事务并抛错」（扫描内部开 `BEGIN`，await 期间
 * 别的命令再开事务就炸）。所以索引扫描**只能**用同步抽取 ⇒ PDF（`unpdf` 是
 * async）**进不了空间索引**，只有 CSV / DOCX 能进。
 *
 * ⚠️ 这是**如实的能力边界**，不是遗漏：PDF 走手动导入与向量层（那两条链路
 * 经命令调用，可以用 async 版本）。
 */
export function extractDocumentTextSync(
  fileName: string,
  bytes: Uint8Array,
): ExtractResult | null {
  const ext = extOf(fileName);
  const kind: ExtractKind | null = ext === '.docx' ? 'docx' : ext === '.csv' ? 'csv' : null;
  if (!kind) return null; // pdf 或不支持 ⇒ 调用方自己决定怎么办

  let text: string | null;
  if (kind === 'csv') {
    text = parseCsv(Buffer.from(bytes).toString('utf8'));
  } else {
    text = extractDocxText(bytes);
    if (text === null) return { ok: false, kind, text: '', reason: 'unreadable' };
  }
  const clipped = text.length > EXTRACT_MAX_CHARS ? text.slice(0, EXTRACT_MAX_CHARS) : text;
  const verdict = looksLikeText(clipped);
  if (!verdict.ok) return { ok: false, kind, text: '', reason: verdict.reason };
  return { ok: true, kind, text: clipped };
}
