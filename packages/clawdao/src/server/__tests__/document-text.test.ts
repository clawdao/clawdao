/**
 * document-text.test.ts —— plan 166 W1-6 文档转纯文本（2026-12-06）。
 *
 * ⭐ 这是 W1-6 的地基：空间索引、手动导入、向量层三条链路都走它。
 * 守的是「抽出来的字能不能被检索」与「抽不出来时会不会静默污染索引」：
 *
 * 1. CSV：RFC4180 —— 引号内的逗号 / 换行、`""` 转义、BOM、CRLF；
 * 2. DOCX：真 ZIP（测试里现造：stored 与 deflate 两种压缩），段落 / 制表符 /
 *    表格单元格 / XML 实体；**缺 `word/document.xml` ⇒ null**（不是空串）；
 * 3. PDF：真 PDF fixture（jsPDF 生成，含 ASCII 文字层）⇒ 抽得到；
 * 4. **质量闸门**：空 / 含 NUL 与 C0 控制字符 / 大部分不是文字 ⇒ `ok: false`，
 *    **绝不把二进制垃圾当内容交出去**；
 * 5. 扫描件（无文字层）⇒ `no-text-layer`，调用方要如实跳过；
 * 6. 不支持的扩展名 ⇒ `unreadable`（不假装能读）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  EXTRACTABLE_EXTENSIONS,
  extractDocxText,
  extractDocumentText,
  isExtractable,
  looksLikeText,
  parseCsv,
} from '../services/document-text';

import { DOC_XML, makeZip } from './helpers/make-zip';

const PDF_B64 = readFileSync(path.resolve(__dirname, 'fixtures/probe.pdf.b64'), 'utf8')
  .split('\n')
  .join('');
const PDF_BYTES = new Uint8Array(Buffer.from(PDF_B64, 'base64'));

function bytes(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'utf8'));
}

/* ───────────────────────────── 测试 ───────────────────────────── */

describe('isExtractable', () => {
  it('只认 pdf / docx / csv（md / txt 直接按 UTF-8 读，不走抽取）', () => {
    expect([...EXTRACTABLE_EXTENSIONS]).toEqual(['.pdf', '.docx', '.csv']);
    expect(isExtractable('a.PDF')).toBe(true);
    expect(isExtractable('a.docx')).toBe(true);
    expect(isExtractable('a.csv')).toBe(true);
    expect(isExtractable('a.md')).toBe(false);
    expect(isExtractable('a.txt')).toBe(false);
    expect(isExtractable('noext')).toBe(false);
  });
});

describe('parseCsv', () => {
  it('普通行列 → 制表符分隔', () => {
    expect(parseCsv('a,b,c\n1,2,3')).toBe('a\tb\tc\n1\t2\t3');
  });

  it('⭐ 引号内的逗号与换行原样保留', () => {
    expect(parseCsv('name,note\n"张三","含,逗号\n和换行"')).toBe(
      'name\tnote\n张三\t含,逗号\n和换行',
    );
  });

  it('⭐ "" 是转义的双引号', () => {
    expect(parseCsv('a,"他说 ""你好"" 吗"')).toBe('a\t他说 "你好" 吗');
  });

  it('BOM 与 CRLF 都被吃掉', () => {
    expect(parseCsv('\ufeffa,b\r\n1,2\r\n')).toBe('a\tb\n1\t2');
  });

  it('空行被丢掉（不让空记录污染索引）', () => {
    expect(parseCsv('a,b\n\n\n1,2')).toBe('a\tb\n1\t2');
  });
});

describe('extractDocxText', () => {
  it('⭐ 真 ZIP（deflate）抽正文：段落 / 制表符 / 表格 / 实体', () => {
    const zip = makeZip([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'word/document.xml', data: DOC_XML, method: 8 },
    ]);
    const text = extractDocxText(zip);
    expect(text).not.toBeNull();
    expect(text).toContain('第一段 向量层');
    expect(text).toContain('带\t制表符');
    expect(text).toContain('单元格A\t单元格B');
    expect(text).toContain('实体 & 与 <标签> 与 A');
    expect(text).not.toContain('<w:');
  });

  it('⭐ stored（未压缩）条目也读得出来', () => {
    const zip = makeZip([{ name: 'word/document.xml', data: DOC_XML, method: 0 }]);
    expect(extractDocxText(zip)).toContain('第一段 向量层');
  });

  it('⭐ 缺 word/document.xml ⇒ null（不是空串，调用方要能区分）', () => {
    const zip = makeZip([{ name: 'other.xml', data: '<x/>' }]);
    expect(extractDocxText(zip)).toBeNull();
  });

  it('不是 ZIP（随机字节）⇒ null，不抛', () => {
    expect(extractDocxText(bytes('这不是 zip 文件的内容'))).toBeNull();
  });
});

describe('extractDocumentText', () => {
  it('⭐ 真 PDF 抽得到文字层', async () => {
    const r = await extractDocumentText('probe.pdf', PDF_BYTES);
    expect(r.ok).toBe(true);
    expect(r.kind).toBe('pdf');
    expect(r.text).toContain('ClawDao');
    expect(r.text).toContain('vector layer');
  });

  it('⭐ CSV 走解析而不是原样返回', async () => {
    const r = await extractDocumentText('t.csv', bytes('a,b\n"含,逗号",2'));
    expect(r.ok).toBe(true);
    expect(r.kind).toBe('csv');
    expect(r.text).toBe('a\tb\n含,逗号\t2');
  });

  it('⭐ DOCX 走 ZIP 抽取', async () => {
    const zip = makeZip([{ name: 'word/document.xml', data: DOC_XML }]);
    const r = await extractDocumentText('t.docx', zip);
    expect(r.ok).toBe(true);
    expect(r.kind).toBe('docx');
    expect(r.text).toContain('第一段 向量层');
  });

  it('⭐ 坏 PDF（不是 PDF 的字节）⇒ unreadable，不抛、不当内容', async () => {
    const r = await extractDocumentText('bad.pdf', bytes('这根本不是 PDF'));
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('unreadable');
    expect(r.text).toBe('');
  });

  it('⭐ 扫描件 / 无文字层的 PDF ⇒ no-text-layer（调用方要如实跳过）', async () => {
    // 一个合法但没有任何文字算子的最小 PDF。
    const empty = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF`;
    const r = await extractDocumentText('scan.pdf', bytes(empty));
    expect(r.ok).toBe(false);
    expect(['no-text-layer', 'unreadable']).toContain(r.reason);
    expect(r.text).toBe('');
  });

  it('⭐ 不支持的扩展名 ⇒ unreadable（不假装能读）', async () => {
    const r = await extractDocumentText('a.md', bytes('# 标题'));
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('unreadable');
  });

  it('⭐ 含 NUL 的内容被闸门拦下（不许把二进制垃圾写进索引）', async () => {
    const r = await extractDocumentText('t.csv', new Uint8Array([0x61, 0x00, 0x62]));
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('control-chars');
  });
});

describe('looksLikeText', () => {
  it('正常中英文通过', () => {
    expect(looksLikeText('Hello 世界，向量层')).toEqual({ ok: true });
  });

  it('⭐ 空串 / 全空白 ⇒ empty', () => {
    expect(looksLikeText('')).toEqual({ ok: false, reason: 'empty' });
    expect(looksLikeText('   \n\t ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('⭐ NUL 与 C0 控制字符 ⇒ control-chars', () => {
    expect(looksLikeText('a\u0000b')).toEqual({ ok: false, reason: 'control-chars' });
    expect(looksLikeText('a\u0001b')).toEqual({ ok: false, reason: 'control-chars' });
  });

  it('⭐ 换行 / 制表符 / 回车**不**算控制字符（否则正常文档全被误杀）', () => {
    expect(looksLikeText('a\nb\tc\r\n')).toEqual({ ok: true });
  });

  it('⭐ 大部分不是文字 ⇒ not-text', () => {
    // 方块绘图字符：可打印、但不在「像文字」的白名单里。
    expect(looksLikeText('░▒▓█▄▀')).toEqual({ ok: false, reason: 'not-text' });
  });
});
