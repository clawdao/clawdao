/**
 * 测试辅助：现造一个**真** ZIP（local header + 中央目录 + EOCD，CRC32 正确）。
 *
 * DOCX 就是 ZIP，W1-6 的抽取器与索引守卫都要用到它。
 * 放在这里是为了**只有一份**（`document-text.test.ts` 与
 * `space-index-extracted.test.ts` 共用），别在两个测试文件里各写一遍。
 */

import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipInput {
  name: string;
  data: string;
  /** 8 = deflate（默认），0 = stored。 */
  method?: 0 | 8;
}

export function makeZip(entries: ZipInput[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data, 'utf8');
    const method = e.method ?? 8;
    const payload = method === 8 ? new Uint8Array(deflateRawSync(raw)) : new Uint8Array(raw);
    const crc = crc32(new Uint8Array(raw));

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(new Uint8Array(local), nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    centrals.push(new Uint8Array(central), nameBytes);

    offset += 30 + nameBytes.length + payload.length;
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, new Uint8Array(eocd)]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** 一个最小但合法的 `word/document.xml`（段落 + 制表符 + 表格 + 实体）。 */
export const DOC_XML = `<?xml version="1.0"?>
<w:document xmlns:w="x"><w:body>
<w:p><w:r><w:t>第一段 向量层</w:t></w:r></w:p>
<w:p><w:r><w:t>带</w:t></w:r><w:tab/><w:r><w:t>制表符</w:t></w:r></w:p>
<w:tr><w:tc><w:p><w:r><w:t>单元格A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>单元格B</w:t></w:r></w:p></w:tc></w:tr>
<w:p><w:r><w:t>实体 &amp; 与 &lt;标签&gt; 与 &#65;</w:t></w:r></w:p>
</w:body></w:document>`;
