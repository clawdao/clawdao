/**
 * services/__tests__/stt-init-segment.test.ts —— 容器初始化段提取
 *
 * ## 守的是什么
 *
 * `MediaRecorder` 的容器头**只写在第一个 chunk**；实时分段从第二段起是**裸**
 * Cluster（webm）/ moof+mdat（mp4）。本地 ASR 桥接用 `ffmpeg -i` 解码
 * ⇒ 无头段直接 `Invalid data`（exit 183）⇒ 实时出字从第二段起就断了。
 *
 * ⇒ 本模块负责「把第一个 chunk 里的初始化段（**不含任何音频**）切出来」。
 *
 * ## ⭐ 真机取证（2026-12-24，本机 ffmpeg 7.x）
 *
 * 用 `ffmpeg -f lavfi -i sine ... -c:a libopus` 造真实 webm / fragmented mp4，
 * 按本模块的切点拆成 `init` + `rest` 后：
 *
 * | 输入 | ffmpeg 结果 |
 * |---|---|
 * | 整段（whole） | OK |
 * | **无头段（rest）** | **FAIL(183)** `EBML header parsing failed` / `trun track id unknown` |
 * | init + rest（修好后） | OK |
 *
 * ⇒ 缺陷与修法都被真实解码器判过，不是纸面推理。
 */
import { describe, it, expect } from 'vitest';
import { findInitSegmentLength, hasContainerHeader } from '../stt-init-segment';

// ── 合成字节流的小工具 ──────────────────────────────────────────────────────

/** 1 字节 vint 长度（payload 必须 ≤ 126）。 */
function vint1(n: number): number[] {
  return [0x80 | n];
}

/** 未知长度（Chrome 的 Segment 就是这样写的）。 */
const UNKNOWN_SIZE = [0xff];

function ebmlElement(id: number[], payload: number[], sizeBytes?: number[]): number[] {
  return [...id, ...(sizeBytes ?? vint1(payload.length)), ...payload];
}

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const TRACKS = [0x16, 0x54, 0xae, 0x6b];
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];

/** 合成一个 webm 头部 + N 个 Cluster。 */
function makeWebm(opts: { tracks?: boolean; clusters?: number; unknownSegment?: boolean } = {}): Uint8Array {
  const { tracks = true, clusters = 1, unknownSegment = true } = opts;
  const children: number[] = [];
  if (tracks) children.push(...ebmlElement(TRACKS, [0x01, 0x02, 0x03]));
  for (let i = 0; i < clusters; i++) {
    children.push(...ebmlElement(CLUSTER, [0xe7, 0x10 + i, 0x20]));
  }
  return new Uint8Array([
    ...ebmlElement(EBML, [0x42, 0x86, 0x81, 0x01]),
    ...SEGMENT,
    ...(unknownSegment ? UNKNOWN_SIZE : vint1(children.length)),
    ...children,
  ]);
}

function box(type: string, payload: number[]): number[] {
  const size = 8 + payload.length;
  return [
    (size >>> 24) & 0xff,
    (size >>> 16) & 0xff,
    (size >>> 8) & 0xff,
    size & 0xff,
    ...type.split('').map((c) => c.charCodeAt(0)),
    ...payload,
  ];
}

/** 合成一个 fragmented mp4：ftyp + moov + (moof + mdat)*。 */
function makeMp4(opts: { moov?: boolean; fragments?: number } = {}): Uint8Array {
  const { moov = true, fragments = 1 } = opts;
  const parts: number[] = [...box('ftyp', [0x69, 0x73, 0x6f, 0x6d])];
  if (moov) parts.push(...box('moov', [0x00, 0x01]));
  for (let i = 0; i < fragments; i++) {
    parts.push(...box('moof', [0x10 + i]));
    parts.push(...box('mdat', [0xaa, 0xbb]));
  }
  return new Uint8Array(parts);
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((b, i) => bytes[i] === b);
}

function contains(bytes: Uint8Array, needle: number[]): boolean {
  for (let i = 0; i + needle.length <= bytes.length; i++) {
    if (needle.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}

describe('findInitSegmentLength —— webm', () => {
  it('I1 ⭐ 切点落在**第一个 Cluster** 之前（init 不含任何音频）', () => {
    const bytes = makeWebm({ clusters: 2 });
    const len = findInitSegmentLength(bytes);

    expect(len).not.toBeNull();
    const init = bytes.subarray(0, len as number);
    const rest = bytes.subarray(len as number);

    // ⭐ 关键：初始化段里有 Tracks、没有 Cluster；剩下的从 Cluster 开始。
    expect(contains(init, TRACKS)).toBe(true);
    expect(contains(init, CLUSTER)).toBe(false);
    expect(startsWith(rest, CLUSTER)).toBe(true);
  });

  it('I2 ⭐ Segment 是**未知长度**（Chrome 的真实写法）也认得', () => {
    const bytes = makeWebm({ clusters: 3, unknownSegment: true });
    const len = findInitSegmentLength(bytes);
    expect(len).not.toBeNull();
    expect(startsWith(bytes.subarray(len as number), CLUSTER)).toBe(true);
  });

  it('I3 ⭐ Segment 是**已知长度**（ffmpeg 的写法）也认得', () => {
    const bytes = makeWebm({ clusters: 2, unknownSegment: false });
    const len = findInitSegmentLength(bytes);
    expect(len).not.toBeNull();
    expect(startsWith(bytes.subarray(len as number), CLUSTER)).toBe(true);
  });

  it('I4 ⭐ 第一个 chunk 里**没有 Cluster**（只有初始化段）⇒ 整块都是头', () => {
    const bytes = makeWebm({ clusters: 0 });
    expect(findInitSegmentLength(bytes)).toBe(bytes.length);
  });

  it('I5 ⭐ 没有 Tracks ⇒ 认不出（返回 null ⇒ 调用方保持原行为，绝不把音频当头）', () => {
    const bytes = makeWebm({ tracks: false, clusters: 2 });
    expect(findInitSegmentLength(bytes)).toBeNull();
  });

  it('I6 ⭐ 不是容器 / 太短 / 空 ⇒ null', () => {
    expect(findInitSegmentLength(new Uint8Array([]))).toBeNull();
    expect(findInitSegmentLength(new Uint8Array([0x1a, 0x45]))).toBeNull();
    expect(findInitSegmentLength(new Uint8Array([0x78, 0x78, 0x78, 0x78, 0x78, 0x78, 0x78, 0x78]))).toBeNull();
    // EBML 头在、但后面没有 Segment。
    expect(findInitSegmentLength(new Uint8Array([...ebmlElement(EBML, [0x42, 0x86])]))).toBeNull();
  });
});

describe('findInitSegmentLength —— fragmented mp4（WebKit 兜底格式）', () => {
  it('I7 ⭐ 切点落在**第一个 moof** 之前', () => {
    const bytes = makeMp4({ fragments: 2 });
    const len = findInitSegmentLength(bytes);
    expect(len).not.toBeNull();
    const init = bytes.subarray(0, len as number);
    const rest = bytes.subarray(len as number);
    expect(contains(init, [0x6d, 0x6f, 0x6f, 0x76])).toBe(true); // moov
    expect(contains(init, [0x6d, 0x6f, 0x6f, 0x66])).toBe(false); // moof
    // ⭐ 切点是 **box 起点**（4 字节 size 在前，type 在 offset+4）。
    expect(rest.subarray(4, 8)).toEqual(new Uint8Array([0x6d, 0x6f, 0x6f, 0x66]));
  });

  it('I8 ⭐ 没有 moov ⇒ null（不认得就不加头）', () => {
    expect(findInitSegmentLength(makeMp4({ moov: false, fragments: 1 }))).toBeNull();
  });

  it('I9 ⭐ 第一个 box 不是 ftyp ⇒ null', () => {
    const bytes = makeMp4({ fragments: 1 });
    bytes[4] = 0x66; // 'f' → 改成 'free'，不再是 ftyp
    bytes[5] = 0x72;
    bytes[6] = 0x65;
    bytes[7] = 0x65;
    expect(findInitSegmentLength(bytes)).toBeNull();
  });

  it('I10 ⭐ 只有初始化段（没有 moof）⇒ 整块都是头', () => {
    const bytes = makeMp4({ fragments: 0 });
    expect(findInitSegmentLength(bytes)).toBe(bytes.length);
  });
});

describe('hasContainerHeader —— 段自己带不带容器头', () => {
  it('I11 ⭐ EBML 魔数 / ftyp ⇒ true；裸 Cluster / moof ⇒ false', () => {
    expect(hasContainerHeader(makeWebm({ clusters: 1 }))).toBe(true);
    expect(hasContainerHeader(makeMp4({ fragments: 1 }))).toBe(true);

    const webm = makeWebm({ clusters: 1 });
    const len = findInitSegmentLength(webm) as number;
    expect(hasContainerHeader(webm.subarray(len))).toBe(false);

    const mp4 = makeMp4({ fragments: 1 });
    const mp4Len = findInitSegmentLength(mp4) as number;
    expect(hasContainerHeader(mp4.subarray(mp4Len))).toBe(false);
  });

  it('I12 ⭐ 太短 ⇒ false（读不出来就不加头）', () => {
    expect(hasContainerHeader(new Uint8Array([0x1a, 0x45]))).toBe(false);
    expect(hasContainerHeader(new Uint8Array([]))).toBe(false);
  });
});

/**
 * ⭐⭐ 真实 Chromium 回归（2026-12-24 取证固化）。
 *
 * 字节来自**真实 MediaRecorder**（Electron 42 / Chrome 148，`audio/webm;codecs=opus`，
 * `start(100)`，合成音频流）：`chunk0` 的前 200 字节。
 *
 * 真机事实（这段字节就是证据）：
 * - EBML 头在 0；`Tracks` 在 **78**；第一个 `Cluster` 在 **146**；
 * - `Segment` 与 `Cluster` 都是**未知长度**（`01 ff ff ff ff ff ff ff`）—— 与 ffmpeg 产出的
 *   已知长度布局不同，解析器必须两种都认；
 * - `chunk1` **不是**从 Cluster 边界开始的（它从 cluster 中间开始）⇒ 段 blob 天然无头。
 *
 * 同一次取证里 ffmpeg（= 本地 ASR 桥接的解码器）判定：
 * 整段 OK / **无头段 FAIL(183)** / 初始化段 + 段 OK。
 */
const REAL_CHROME_CHUNK0_HEAD = Uint8Array.from(
  Buffer.from(
    '1a45dfa39f4286810142f7810142f2810442f381084282847765626d428781044285810218538067' +
      '01ffffffffffffff1549a966992ad7b1830f42404d80864368726f6d655741864368726f6d6516' +
      '54ae6bbfaebdd7810173c587af9689c78b50198381028686415f4f50555363a2934f7075734865' +
      '61640102000080bb0000000000e18db584473b80009f8102626481201f43b67501ffffffffff' +
      'ffffe78100a343c381000080ff03b54a54e174333f6d32ddbd7388d9d3fb0586e8fdd26dfc48a2a' +
      '501ce9ddb',
    'hex',
  ),
);

describe('真实 Chromium chunk0（回归固化）', () => {
  it('I13 ⭐ 真实字节：切点正好落在第一个 Cluster（146），init 里有 Tracks、没有 Cluster', () => {
    const bytes = REAL_CHROME_CHUNK0_HEAD;
    const len = findInitSegmentLength(bytes);

    // ⭐ 与真机实测的 Cluster 偏移一致（不是「差不多」，是同一个数）。
    expect(len).toBe(146);

    const init = bytes.subarray(0, len as number);
    const rest = bytes.subarray(len as number);
    expect(contains(init, TRACKS)).toBe(true);
    expect(contains(init, CLUSTER)).toBe(false);
    expect(startsWith(rest, CLUSTER)).toBe(true);
  });

  it('I14 ⭐ 真实字节：Segment / Cluster 都是未知长度也能解析', () => {
    const bytes = REAL_CHROME_CHUNK0_HEAD;
    // Segment 头：18 53 80 67 + 01 ff ff ff ff ff ff ff（未知长度）。
    expect(contains(bytes, [0x18, 0x53, 0x80, 0x67, 0x01, 0xff])).toBe(true);
    // Cluster 头：1f 43 b6 75 + 01 ff ff …（未知长度）—— 解析器在它之前就返回，不下钻。
    expect(startsWith(bytes.subarray(146), [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff])).toBe(true);
    expect(findInitSegmentLength(bytes)).toBe(146);
  });

  it('I15 ⭐ 真实字节：chunk0 自己带容器头（第一段不需要加头）', () => {
    expect(hasContainerHeader(REAL_CHROME_CHUNK0_HEAD)).toBe(true);
  });
});
