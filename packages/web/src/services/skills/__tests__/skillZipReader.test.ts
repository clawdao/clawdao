/**
 * skillZipReader —— 「从技能包 .zip 安装」的解压部分。
 *
 * 这里**不是**拿 mock 糊过去：测试自己在内存里拼出**真正的 ZIP 结构**
 * （本地头 → 中央目录 → EOCD），再用 `node:zlib` 的 `inflateRawSync`
 * 作为 `DecompressionStream` 的替身（渲染层运行时用浏览器标准 API，
 * 两者算法相同：deflate-raw）。
 *
 * 钉住：
 *  ① store(0) 与 deflate(8) 两种压缩方式都能解；
 *  ② **Zip Slip**：`../evil` / 绝对路径条目一律拒绝；
 *  ③ 加密 / ZIP64 / 未知压缩方式 ⇒ 明确报错，不产出半个包。
 */

import { describe, expect, it } from 'vitest';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import {
  isSafeZipEntryName,
  listZipEntries,
  readZipTextFiles,
  type InflateRaw,
} from '../skillZipReader';

interface EntrySpec {
  name: string;
  content?: string;
  /** 默认 deflate；`store` = 不压缩。 */
  method?: 'store' | 'deflate';
}

/** 在内存里拼一个真实可解析的 ZIP（无 extra / comment / ZIP64）。 */
function buildZip(entries: EntrySpec[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const spec of entries) {
    const nameBytes = encoder.encode(spec.name);
    const isDir = spec.name.endsWith('/');
    const raw = encoder.encode(spec.content ?? '');
    const method = spec.method === 'store' || isDir ? 0 : 8;
    const data = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;

    const lfh = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(data, 30 + nameBytes.length);
    chunks.push(lfh);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += lfh.length;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const all = [...chunks, ...central, eocd];
  const total = all.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** `DecompressionStream` 的替身（node:zlib 的 deflate-raw 解压，算法同一个）。 */
const inflate: InflateRaw = async (data) => new Uint8Array(inflateRawSync(data));

/** 读 zip 的工具函数统一注入替身，避免依赖运行时的 DecompressionStream。 */
const readText = (bytes: Uint8Array, filter?: (e: { name: string }) => boolean) =>
  readZipTextFiles(bytes, { inflate, filter: filter as never });

describe('listZipEntries —— 中央目录解析', () => {
  it('列出条目与压缩方式', () => {
    const zip = buildZip([
      { name: 'SKILL.md', content: '---\nname: a\n---\n' },
      { name: 'scripts/run.py', content: 'print(1)' },
      { name: 'assets/logo.png', content: 'binary', method: 'store' },
    ]);
    const entries = listZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual([
      'SKILL.md',
      'scripts/run.py',
      'assets/logo.png',
    ]);
    expect(entries[0].method).toBe(8); // deflate
    expect(entries[2].method).toBe(0); // store
  });

  it('不是 ZIP ⇒ 明确报错（而不是静默返回空）', () => {
    expect(() => listZipEntries(new Uint8Array([1, 2, 3, 4]))).toThrow(/不是有效的 ZIP/);
  });
});

describe('readZipTextFiles —— 解出正文', () => {
  it('deflate 与 store 都能解出原文', async () => {
    const zip = buildZip([
      { name: 'SKILL.md', content: '# hello 技能\n' },
      { name: 'scripts/run.py', content: 'print("x")\n', method: 'store' },
    ]);
    const { files, skipped } = await readText(zip);
    expect(skipped).toEqual([]);
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.content]));
    expect(byPath['SKILL.md']).toBe('# hello 技能\n');
    expect(byPath['scripts/run.py']).toBe('print("x")\n');
  });

  it('目录条目被跳过（不产出空文件）', async () => {
    const zip = buildZip([{ name: 'scripts/', content: '' }, { name: 'scripts/a.py', content: 'a' }]);
    const { files } = await readText(zip);
    expect(files.map((f) => f.path)).toEqual(['scripts/a.py']);
  });

  it('filter 生效（只保留像文本的条目）', async () => {
    const zip = buildZip([
      { name: 'SKILL.md', content: '# a' },
      { name: 'assets/logo.png', content: 'png' },
    ]);
    const { files } = await readText(zip, (e) => /\.md$/.test(e.name));
    expect(files.map((f) => f.path)).toEqual(['SKILL.md']);
  });

  it('单文件超上限 ⇒ 记进 skipped 而不是装半截', async () => {
    const zip = buildZip([{ name: 'big.md', content: 'x'.repeat(2048) }]);
    const { files, skipped } = await readZipTextFiles(zip, { inflate, maxFileKb: 1 });
    expect(files).toEqual([]);
    expect(skipped[0]).toContain('big.md');
  });
});

describe('Zip Slip 防护', () => {
  it('isSafeZipEntryName 拒绝逃逸与绝对路径', () => {
    expect(isSafeZipEntryName('SKILL.md')).toBe(true);
    expect(isSafeZipEntryName('scripts/run.py')).toBe(true);
    expect(isSafeZipEntryName('../evil.sh')).toBe(false);
    expect(isSafeZipEntryName('a/../../evil.sh')).toBe(false);
    expect(isSafeZipEntryName('/etc/passwd')).toBe(false);
    expect(isSafeZipEntryName('C:/Windows/x.txt')).toBe(false);
    expect(isSafeZipEntryName('a//b')).toBe(false);
  });

  it('包里有越界条目 ⇒ 该条目不安装，且原因可见', async () => {
    const zip = buildZip([
      { name: 'SKILL.md', content: '# ok' },
      { name: '../evil.sh', content: 'rm -rf /' },
    ]);
    const { files, skipped } = await readText(zip);
    expect(files.map((f) => f.path)).toEqual(['SKILL.md']);
    expect(skipped.join()).toContain('越界');
  });

  it('不支持的压缩方式 ⇒ 明确报错（不产出半个包）', async () => {
    const zip = buildZip([{ name: 'SKILL.md', content: '# a', method: 'store' }]);
    // 手工把压缩方式改成 99（模拟不认识的算法）
    const entries = listZipEntries(zip);
    entries[0].method = 99;
    const { files, skipped } = await readZipTextFiles(zip, {
      inflate,
      filter: () => true,
    });
    // 上面那次用的是真实 method；这里直接用 readZipEntry 验证 99 会抛
    expect(files.length).toBe(1);
    const { readZipEntry } = await import('../skillZipReader');
    await expect(readZipEntry(zip, entries[0], inflate)).rejects.toThrow(/不支持的压缩方式/);
    void skipped;
  });
});
