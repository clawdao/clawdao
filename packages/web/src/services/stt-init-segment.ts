/**
 * services/stt-init-segment.ts —— 从录音流的**第一个 chunk** 里取出「容器初始化段」。
 *
 * ── 为什么需要它（真实缺陷）──────────────────────────────────────────────
 *
 * `MediaRecorder` 用 `start(100)` 每 100ms 吐一个 chunk，但**容器头只写一次**：
 *
 * - `audio/webm`：EBML 头 + Segment + Tracks 只在**第一个 chunk**；之后每个 chunk
 *   是裸的 Cluster。
 * - `audio/mp4`（WebKit 兜底）：`ftyp` + `moov` 只在第一个 chunk；之后是 `moof` + `mdat`。
 *
 * 而实时分段（`useAudioRecorder.takeSegmentBlob()`）取的是
 * 「水位线 → 现在」这一段 ⇒ **从第二段起，段音频没有容器头**。
 *
 * 本地 ASR 桥接（`bridges/funasr-sensevoice-onnx-bridge` / `funasr_http_bridge.py`）
 * 用 `ffmpeg -i <file>` 解码（找不到 ffmpeg 才退回 soundfile，而 soundfile 读不了
 * webm）⇒ 无头的 Cluster 片段 **ffmpeg 直接报 Invalid data** ⇒
 * 实时出字从第二段起就断了，界面只显示「识别失败」。
 *
 * ⇒ 修法：把第一个 chunk 里的**初始化段**（容器头，不含任何音频）原样拼到每个
 *   段 blob 前面。**不重复音频**（切点落在第一个 Cluster / moof 之前）。
 *
 * ── 保守边界 ──────────────────────────────────────────────────────────────
 *
 * - 认不出容器 / 没找到 Tracks(moov) ⇒ 返回 `null` ⇒ 调用方**保持原行为**（不加头），
 *   绝不把音频当头拼上去。
 * - 段 blob 自己已经带容器头（第一段）⇒ 调用方不需要加。
 *
 * 纯函数、零 DOM 依赖 ⇒ 可单测。
 */

/** EBML 元素 ID：Cluster。 */
const EBML_CLUSTER_ID = 0x1f43b675;
/** EBML 元素 ID：Tracks（必须有它，初始化段才算完整）。 */
const EBML_TRACKS_ID = 0x1654ae6b;
/** EBML 元素 ID：Segment。 */
const EBML_SEGMENT_ID = 0x18538067;
/** EBML 魔数（文件第一个元素）。 */
const EBML_MAGIC = 0x1a45dfa3;

/** 读一个 EBML 元素头。 */
interface EbmlHeader {
  id: number;
  /** 内容长度；`null` = 未知长度（Chrome 的 Segment 就是这样）。 */
  size: number | null;
  /** 头部本身占的字节数。 */
  headerLength: number;
}

/**
 * 读 EBML 元素 ID（1~4 字节，长度由首字节的前导零决定）。
 */
function readEbmlId(bytes: Uint8Array, offset: number): { id: number; length: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  let length = 0;
  for (let i = 0; i < 4; i++) {
    if (first & (0x80 >> i)) {
      length = i + 1;
      break;
    }
  }
  // 首字节全 0 ⇒ 不是合法 ID。
  if (length === 0) return null;
  if (offset + length > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + bytes[offset + i];
  return { id, length };
}

/**
 * 读 EBML 元素长度（vint）。全 1 表示「未知长度」。
 */
function readEbmlSize(
  bytes: Uint8Array,
  offset: number,
): { size: number | null; length: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  let length = 0;
  for (let i = 0; i < 8; i++) {
    if (first & (0x80 >> i)) {
      length = i + 1;
      break;
    }
  }
  if (length === 0) return null;
  if (offset + length > bytes.length) return null;

  // 去掉长度标记位后的可用位数。
  const markerMask = 0x80 >> (length - 1);
  let value = first & (markerMask - 1);
  let allOnes = value === markerMask - 1;
  for (let i = 1; i < length; i++) {
    const byte = bytes[offset + i];
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { size: allOnes ? null : value, length };
}

function readEbmlHeader(bytes: Uint8Array, offset: number): EbmlHeader | null {
  const id = readEbmlId(bytes, offset);
  if (!id) return null;
  const size = readEbmlSize(bytes, offset + id.length);
  if (!size) return null;
  return { id: id.id, size: size.size, headerLength: id.length + size.length };
}

/**
 * 在 WebM 字节流里找「第一个 Cluster 的偏移」。
 *
 * @returns 第一个 Cluster 的偏移；没找到返回 `-1`；结构不认得返回 `null`。
 */
function findWebmClusterOffset(bytes: Uint8Array): { offset: number; sawTracks: boolean } | null {
  const ebml = readEbmlHeader(bytes, 0);
  if (!ebml || ebml.id !== EBML_MAGIC) return null;
  if (ebml.size === null) return null;

  let offset = ebml.headerLength + ebml.size;
  const segment = readEbmlHeader(bytes, offset);
  if (!segment || segment.id !== EBML_SEGMENT_ID) return null;
  offset += segment.headerLength;

  let sawTracks = false;
  while (offset < bytes.length) {
    const header = readEbmlHeader(bytes, offset);
    if (!header) break;
    if (header.id === EBML_TRACKS_ID) sawTracks = true;
    if (header.id === EBML_CLUSTER_ID) return { offset, sawTracks };
    if (header.size === null) break; // 未知长度的非 Segment 元素 ⇒ 不猜
    offset += header.headerLength + header.size;
  }
  // 没找到 Cluster：整个 chunk 都是初始化段。
  return { offset: bytes.length, sawTracks };
}

/**
 * 在 MP4 字节流里找「第一个 moof 的偏移」。
 */
function findMp4MoofOffset(bytes: Uint8Array): { offset: number; sawMoov: boolean } | null {
  // ftyp 必须是第一个 box。
  if (bytes.length < 8) return null;
  const type = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (type !== 'ftyp') return null;

  let offset = 0;
  let sawMoov = false;
  while (offset + 8 <= bytes.length) {
    const size =
      bytes[offset] * 0x1000000 +
      bytes[offset + 1] * 0x10000 +
      bytes[offset + 2] * 0x100 +
      bytes[offset + 3];
    const boxType = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    if (boxType === 'moov') sawMoov = true;
    if (boxType === 'moof') return { offset, sawMoov };
    if (size === 0) break; // 到文件末尾
    if (size === 1) break; // 64 位 largesize：分片流里不该出现，不猜
    if (size < 8) break; // 非法
    offset += size;
  }
  return { offset: bytes.length, sawMoov };
}

/**
 * 初始化段（容器头）有多长。
 *
 * @param bytes **第一个 chunk** 的字节。
 * @returns 初始化段长度（字节）；容器不认得 / 缺 Tracks(moov) 时返回 `null`。
 */
export function findInitSegmentLength(bytes: Uint8Array): number | null {
  if (!bytes || bytes.length === 0) return null;

  const webm = findWebmClusterOffset(bytes);
  if (webm) return webm.sawTracks ? webm.offset : null;

  const mp4 = findMp4MoofOffset(bytes);
  if (mp4) return mp4.sawMoov ? mp4.offset : null;

  return null;
}

/**
 * 这段字节是不是**已经**带着容器头（第一段 / 整段都是）。
 *
 * @param bytes 段 blob 的字节。
 */
export function hasContainerHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 8) return false;
  // EBML 魔数 1A 45 DF A3。
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return true;
  }
  // MP4：第一个 box 是 ftyp。
  return (
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  );
}
