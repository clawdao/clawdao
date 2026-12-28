/**
 * space-index-extracted.test.ts —— plan 166 W1-6：CSV / DOCX 进空间索引（2026-12-06）。
 *
 * ⭐ 这里守的是「抽出来的字真的能被检索」与「抽不出来时不会静默污染索引」：
 *
 * 1. CSV / DOCX **真的进索引**，且按内容检索能命中它们；
 * 2. ⭐ **非 markdown 的抽取文本不产生假标签 / 假链接 / 假大纲** ——
 *    CSV 里的 `#` 与 DOCX 里的 `[[x]]` 不许灌进标签面板与链接图；
 * 3. ⭐ **抽不出来（坏 ZIP / 全是二进制）⇒ `skippedUnreadable` 且旧行被清掉**，
 *    不许把空串当内容写进去（那会让检索命中一段乱码）；
 * 4. 增量对抽取文件同样成立（没变 ⇒ 连读都不读）；
 * 5. ⭐ **PDF 不进索引** —— 扫描是同步的（模块头明写「改成 async 会嵌套事务」），
 *    而 PDF 抽取是 async。这是如实的能力边界，守卫把它钉住，免得以后有人悄悄加进来。
 *
 * ⚠️ 自带 DB 隔离（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import {
  SPACE_INDEXABLE_EXTENSIONS,
  SPACE_INDEX_EXTENSIONS,
  SPACE_INDEX_EXTRACTED_EXTENSIONS,
  spaceIndexScan,
  spaceIndexStatus,
} from '../commands/space-index';
import { searchContent } from '../commands/fs-content-search';
import { DOC_XML, makeZip } from './helpers/make-zip';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function writeBytes(rel: string, data: Uint8Array | string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, data as never);
  return abs;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-w16-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
});

afterEach(() => {
  _resetMainDbForTests();
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响结论 */
  }
});

function row(rel: string): Record<string, unknown> | undefined {
  return getMainDb()
    .prepare('SELECT * FROM kb_file_index WHERE file_path = ?')
    .get(rel) as Record<string, unknown> | undefined;
}

describe('W1-6 —— CSV / DOCX 进索引', () => {
  test('⭐ 常量：可索引 = 链接可解析 + csv/docx；pdf 不在两者里', () => {
    expect([...SPACE_INDEXABLE_EXTENSIONS]).toEqual([...SPACE_INDEX_EXTENSIONS, '.csv', '.docx']);
    expect([...SPACE_INDEX_EXTRACTED_EXTENSIONS]).toEqual(['.csv', '.docx']);
    expect([...SPACE_INDEXABLE_EXTENSIONS]).not.toContain('.pdf');
    expect([...SPACE_INDEX_EXTENSIONS]).not.toContain('.pdf');
  });

  test('⭐ CSV 真的进索引，且按内容检索命中', () => {
    writeBytes('data.csv', 'name,note\n张三,"含,逗号的备注"\n');
    const r = spaceIndexScan();
    expect(r.indexed).toBe(1);
    expect(r.skippedUnreadable).toBe(0);
    expect(row('data.csv')).toBeTruthy();

    const hit = searchContent({ root, query: '逗号', limit: 20 });
    expect(hit.matches.some((m) => m.path === 'data.csv')).toBe(true);
  });

  test('⭐ DOCX 真的进索引，且正文里的词能检索到', () => {
    writeBytes('doc.docx', makeZip([{ name: 'word/document.xml', data: DOC_XML }]));
    const r = spaceIndexScan();
    expect(r.indexed).toBe(1);
    expect(row('doc.docx')).toBeTruthy();

    const hit = searchContent({ root, query: '单元格B', limit: 20 });
    expect(hit.matches.some((m) => m.path === 'doc.docx')).toBe(true);
  });

  test('⭐ 非 markdown 的抽取文本不产生假标签 / 假链接 / 假大纲', () => {
    // CSV 里的 `#` 与 `[[x]]` 是数据，不是标签和链接。
    writeBytes('fake.csv', 'col\n#不是标签\n[[不是链接]]\n# 也不是标题\n');
    spaceIndexScan();
    const r = row('fake.csv');
    expect(r).toBeTruthy();
    expect(JSON.parse(String(r!.tags_json))).toEqual([]);
    expect(JSON.parse(String(r!.links_json))).toEqual([]);
    expect(JSON.parse(String(r!.headings_json))).toEqual([]);
  });

  test('⭐ markdown 仍然正常解析标签 / 链接（抽取没有把既有能力弄坏）', () => {
    writeBytes('real.md', '---\ntags: [x]\n---\n# 标题\n正文 #y\n[[别的]]');
    spaceIndexScan();
    const r = row('real.md');
    expect(JSON.parse(String(r!.tags_json))).toEqual(['x', 'y']);
    expect(JSON.parse(String(r!.links_json)).length).toBe(1);
    expect(JSON.parse(String(r!.headings_json)).length).toBe(1);
  });

  test('⭐ 坏 DOCX（不是 ZIP）⇒ skippedUnreadable，且**不写行**', () => {
    writeBytes('broken.docx', '这根本不是 zip');
    const r = spaceIndexScan();
    expect(r.skippedUnreadable).toBe(1);
    expect(r.indexed).toBe(0);
    expect(row('broken.docx')).toBeUndefined();
  });

  test('⭐ 坏 DOCX 把**已有的好行**顶掉（不留幽灵索引）', () => {
    writeBytes('x.docx', makeZip([{ name: 'word/document.xml', data: DOC_XML }]));
    expect(spaceIndexScan().indexed).toBe(1);
    expect(row('x.docx')).toBeTruthy();

    // 覆盖成坏文件（mtime / size 都会变 ⇒ 一定重读）
    writeBytes('x.docx', '现在坏了');
    const r = spaceIndexScan();
    expect(r.skippedUnreadable).toBe(1);
    expect(row('x.docx')).toBeUndefined();
  });

  test('⭐ 含 NUL 的 CSV 被闸门拦下（不许把二进制垃圾写进索引）', () => {
    writeBytes('bin.csv', new Uint8Array([0x61, 0x00, 0x62]));
    const r = spaceIndexScan();
    expect(r.skippedUnreadable).toBe(1);
    expect(row('bin.csv')).toBeUndefined();
  });

  test('⭐ 增量对抽取文件同样成立（没变 ⇒ 连读都不读）', () => {
    writeBytes('a.csv', 'x\n1\n');
    writeBytes('b.docx', makeZip([{ name: 'word/document.xml', data: DOC_XML }]));
    expect(spaceIndexScan().indexed).toBe(2);
    const second = spaceIndexScan();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(2);
  });

  test('⭐ PDF 不进索引（同步扫描不能 await unpdf）', () => {
    writeBytes('paper.pdf', '%PDF-1.4\n%%EOF\n');
    const r = spaceIndexScan();
    expect(r.scanned).toBe(0);
    expect(row('paper.pdf')).toBeUndefined();
    expect(spaceIndexStatus().extensions).not.toContain('.pdf');
  });
});

describe('W1-6 —— 向量层只吃 md / txt（plan §2.1）', () => {
  test('⭐ CSV / DOCX 不进 pending（read_text_file 读它们是二进制垃圾）', async () => {
    const { spaceVectorSetSettings, spaceVectorPending } = await import(
      '../commands/space-vector'
    );
    writeBytes('note.md', '# 标题\n正文');
    writeBytes('data.csv', 'a,b\n1,2\n');
    writeBytes('doc.docx', makeZip([{ name: 'word/document.xml', data: DOC_XML }]));
    spaceIndexScan();

    spaceVectorSetSettings({ enabled: true });
    const pending = spaceVectorPending({});
    const paths = pending.pending.map((p) => p.filePath);
    expect(paths).toContain('note.md');
    expect(paths).not.toContain('data.csv');
    expect(paths).not.toContain('doc.docx');
  });
});

/* ⚠️ 2026-12-07 / plan 167 N2：原「W1-6 —— extract_document_text 命令」整块已删。
 *   该命令在 W0-4 删除 `services/knowledgeBase/parser.ts`（它唯一的渲染侧调用方）之后
 *   **零调用方** ⇒ 连同 `commands/extract-text.ts`、注册项、白名单一起删除。
 *   `services/document-text.ts`（唯一实现）**保留** —— `space-index.ts` 与
 *   `fs-content-search.ts` 走的是它的同步版 `extractDocumentTextSync`。 */
