/**
 * publishPackager.ts —— 客户端「提交审核时自动打包」的打包器
 *
 * ⭐ v1.0.41 / plan 204：用户安装用的就是这份安装包 ——
 *   · 技能 → `<slug>-<version>.zip`（`SKILL.md`）
 *   · 员工 → `<slug>-<version>.template.json`
 *   · MCP  → `mcp-<slug>-<version>.json`（只带 env 键名，绝不带值）
 *   · 应用 → `<slug>-<version>.zip`（`clawdao.project.json`）
 *
 * ZIP 是 **store-only（method 0）** 的最小实现：不引入 zip 依赖，
 * 包内均为文本文件（无压缩必要），且客户端的 `skillZipReader` 与 ddn-hub
 * 上传解析都支持 method 0（godoc 见各个 zip reader）。
 */

import type { PublishKind } from './publishParse';

// ---------------------------------------------------------------------------
// ZIP（store-only）
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  path: string;
  content: string | Uint8Array;
}

const encoder = new TextEncoder();

/** 构造最小 store-only ZIP（UTF-8 文件名，固定 1980-01-01 时间戳以保证可复现）。 */
export function createZip(entries: ZipEntry[]): Uint8Array {
  const prepared = entries.map((e) => {
    const name = encoder.encode(e.path.replace(/\\/g, '/'));
    const data = typeof e.content === 'string' ? encoder.encode(e.content) : e.content;
    return { name, data, crc: crc32(data) };
  });

  const localSize = prepared.reduce((sum, e) => sum + 30 + e.name.length + e.data.length, 0);
  const centralSize = prepared.reduce((sum, e) => sum + 46 + e.name.length, 0);
  const total = localSize + centralSize + 22;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;

  const offsets: number[] = [];
  for (const e of prepared) {
    offsets.push(offset);
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true); // version needed
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 8, 0, true); // method: store
    view.setUint16(offset + 10, 0, true); // mod time
    view.setUint16(offset + 12, 0x0021, true); // mod date 1980-01-01
    view.setUint32(offset + 14, e.crc, true);
    view.setUint32(offset + 18, e.data.length, true);
    view.setUint32(offset + 22, e.data.length, true);
    view.setUint16(offset + 26, e.name.length, true);
    view.setUint16(offset + 28, 0, true); // extra len
    out.set(e.name, offset + 30);
    out.set(e.data, offset + 30 + e.name.length);
    offset += 30 + e.name.length + e.data.length;
  }

  const centralStart = offset;
  for (let i = 0; i < prepared.length; i++) {
    const e = prepared[i];
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, 0x0800, true);
    view.setUint16(offset + 10, 0, true);
    view.setUint16(offset + 12, 0, true);
    view.setUint16(offset + 14, 0x0021, true);
    view.setUint32(offset + 16, e.crc, true);
    view.setUint32(offset + 20, e.data.length, true);
    view.setUint32(offset + 24, e.data.length, true);
    view.setUint16(offset + 28, e.name.length, true);
    view.setUint16(offset + 30, 0, true); // extra
    view.setUint16(offset + 32, 0, true); // comment
    view.setUint16(offset + 34, 0, true); // disk
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, offsets[i], true);
    out.set(e.name, offset + 46);
    offset += 46 + e.name.length;
  }

  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, offset - centralStart, true);
  view.setUint32(offset + 16, centralStart, true);
  view.setUint16(offset + 20, 0, true);
  return out;
}

// ---------------------------------------------------------------------------
// SHA-256（纯 JS 实现；不依赖 crypto.subtle 是否可用）
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Hex(bytes: Uint8Array): string {
  const paddedLen = (((bytes.length + 9 + 63) >> 6) << 6) >>> 0;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLen = bytes.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

// ---------------------------------------------------------------------------
// 打包
// ---------------------------------------------------------------------------

export interface PublishPackageInput {
  kind: PublishKind;
  slug: string;
  version: string;
  name: string;
  description?: string;
  sourceText: string;
  content: Record<string, unknown>;
}

export interface PublishPackage {
  fileName: string;
  files: string[];
  sizeBytes: number;
  sizeKb: number;
  sha256: string;
  bytes: Uint8Array;
}

/** 打包成安装包（与用户安装时用的是同一份格式）。 */
export async function packagePublishSource(input: PublishPackageInput): Promise<PublishPackage> {
  const version = input.version || '1.0.0';
  let fileName: string;
  let files: string[];
  let bytes: Uint8Array;

  if (input.kind === 'skill') {
    fileName = `${input.slug}-${version}.zip`;
    files = ['SKILL.md'];
    bytes = createZip([{ path: 'SKILL.md', content: input.sourceText }]);
  } else if (input.kind === 'employee') {
    fileName = `${input.slug}-${version}.template.json`;
    files = [fileName];
    const payload = {
      version: '1.0',
      kind: 'employee-templates',
      exportedAt: new Date().toISOString(),
      presets: [input.content.preset],
    };
    bytes = encoder.encode(`${JSON.stringify(payload, null, 2)}\n`);
  } else if (input.kind === 'mcp') {
    fileName = `mcp-${input.slug}-${version}.json`;
    files = [fileName];
    bytes = encoder.encode(`${JSON.stringify(input.content.server, null, 2)}\n`);
  } else {
    fileName = `${input.slug}-${version}.zip`;
    files = ['clawdao.project.json'];
    const projectJson = JSON.stringify(input.content.project, null, 2);
    bytes = createZip([{ path: 'clawdao.project.json', content: `${projectJson}\n` }]);
  }

  return {
    fileName,
    files,
    sizeBytes: bytes.length,
    sizeKb: Math.max(0.3, Math.round((bytes.length / 1024) * 10) / 10),
    sha256: sha256Hex(bytes),
    bytes,
  };
}
