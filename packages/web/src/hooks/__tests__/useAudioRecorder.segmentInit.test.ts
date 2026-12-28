// @vitest-environment jsdom
/**
 * hooks/__tests__/useAudioRecorder.segmentInit.test.ts
 *
 * 守的是「**实时分段必须带容器初始化段**」这条契约。
 *
 * ## 为什么（实测取证 2026-12-24）
 *
 * `MediaRecorder` 的容器头只写在**第一个 chunk**；从第二段起，取到的段音频是
 * 裸 Cluster（webm）/ moof+mdat（mp4）。本地 ASR 桥接用 `ffmpeg -i` 解码
 * ⇒ 无头段直接 `Invalid data`（exit 183）⇒ 实时出字从第二段起就断了。
 *
 * ⇒ `takeSegmentBlob()` 从第二段起把第一个 chunk 里的**初始化段**（不含任何
 *   音频）拼到段前面；认不出容器时**保持原行为**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import { useAudioRecorder } from '../useAudioRecorder';

// ── 合成容器字节 ────────────────────────────────────────────────────────────
function vint1(n: number): number[] {
  return [0x80 | n];
}
function ebmlElement(id: number[], payload: number[]): number[] {
  return [...id, ...vint1(payload.length), ...payload];
}
const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const TRACKS = [0x16, 0x54, 0xae, 0x6b];
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];

/** 初始化段（EBML + Segment(unknown size) + Tracks），**不含音频**。 */
function makeInit(): Uint8Array {
  return new Uint8Array([
    ...ebmlElement(EBML, [0x42, 0x86, 0x81, 0x01]),
    ...SEGMENT,
    0xff, // 未知长度（Chrome 的写法）
    ...ebmlElement(TRACKS, [0x01, 0x02, 0x03]),
  ]);
}

/** 一个裸 Cluster（音频载荷用 marker 标记，便于断言「没有串进别的段的音频」）。 */
function makeCluster(marker: number): Uint8Array {
  return new Uint8Array(ebmlElement(CLUSTER, [marker, marker, marker]));
}

function bytesOf(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

function contains(bytes: Uint8Array, needle: number[]): boolean {
  for (let i = 0; i + needle.length <= bytes.length; i++) {
    if (needle.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}

// ── 假 MediaRecorder（chunk 由测试手动喂）──────────────────────────────────
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static last(): FakeMediaRecorder {
    return FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1];
  }
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public stream: unknown, public opts: unknown) {
    FakeMediaRecorder.instances.push(this);
  }
  static isTypeSupported() {
    return true;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }
  /** 测试用：喂一个 chunk。 */
  emit(bytes: Uint8Array) {
    this.ondataavailable?.({ data: new Blob([bytes], { type: 'audio/webm' }) });
  }
}

const fakeStream = { getTracks: () => [] } as unknown as MediaStream;

describe('useAudioRecorder —— 分段补容器初始化段', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function startSession() {
    const { result } = renderHook(() => useAudioRecorder());
    await act(async () => {
      await result.current.startRecordingWithStream(fakeStream);
    });
    return { result, recorder: FakeMediaRecorder.last() };
  }

  it('R1 ⭐ 第一段（从会话开头）原样返回 —— 不重复加头', async () => {
    const { result, recorder } = await startSession();
    const init = makeInit();
    recorder.emit(bytesOf(init, makeCluster(0x11)));

    let segment: Blob | null = null;
    await act(async () => {
      segment = await result.current.takeSegmentBlob();
    });

    const bytes = await readBlob(segment as unknown as Blob);
    // 第一段本身已经带容器头 ⇒ 逐字节等于喂进去的内容。
    expect(bytes.length).toBe(init.length + makeCluster(0x11).length);
  });

  it('R2 ⭐ 第二段起补初始化段，且**不含**前面段的音频', async () => {
    const { result, recorder } = await startSession();
    const init = makeInit();
    recorder.emit(bytesOf(init, makeCluster(0x11)));

    await act(async () => {
      await result.current.takeSegmentBlob(); // 段 1
    });

    recorder.emit(makeCluster(0x22));
    let segment: Blob | null = null;
    await act(async () => {
      segment = await result.current.takeSegmentBlob(); // 段 2
    });

    const bytes = await readBlob(segment as unknown as Blob);
    const initLen = init.length;

    // ⭐ 长度 = 初始化段 + 本段（没有把第一段的音频带进来）。
    expect(bytes.length).toBe(initLen + makeCluster(0x22).length);
    // ⭐ 开头就是 EBML 魔数（ffmpeg 认得）。
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    // ⭐ 初始化段里**没有** Cluster（不重复音频）。
    expect(contains(bytes.subarray(0, initLen), CLUSTER)).toBe(false);
    // ⭐ 第一段的音频载荷（0x11）没有被带进来。
    expect(contains(bytes, [0x11, 0x11, 0x11])).toBe(false);
    // ⭐ 本段音频在。
    expect(contains(bytes, [0x22, 0x22, 0x22])).toBe(true);
  });

  it('R3 ⭐ 认不出容器 ⇒ 保持原行为（不加头）', async () => {
    const { result, recorder } = await startSession();
    recorder.emit(new Uint8Array([0x78, 0x78, 0x78])); // 'xxx'：不是容器
    await act(async () => {
      await result.current.takeSegmentBlob();
    });

    recorder.emit(new Uint8Array([0x79, 0x79, 0x79]));
    let segment: Blob | null = null;
    await act(async () => {
      segment = await result.current.takeSegmentBlob();
    });

    const bytes = await readBlob(segment as unknown as Blob);
    expect(Array.from(bytes)).toEqual([0x79, 0x79, 0x79]);
  });

  it('R4 ⭐ 水位线**同步**推进：连续取段不会重复拿到同一段', async () => {
    const { result, recorder } = await startSession();
    recorder.emit(bytesOf(makeInit(), makeCluster(0x11)));
    await act(async () => {
      await result.current.takeSegmentBlob();
    });

    recorder.emit(makeCluster(0x22));
    // ⭐ 不 await 第一次就开始第二次 ⇒ 两次取到的必须是不同的段。
    const first = result.current.takeSegmentBlob();
    const second = result.current.takeSegmentBlob();
    let a: Blob | null = null;
    let b: Blob | null = null;
    await act(async () => {
      a = await first;
      b = await second;
    });

    expect(contains(await readBlob(a as unknown as Blob), [0x22, 0x22, 0x22])).toBe(true);
    expect(b).toBeNull(); // 没有新 chunk ⇒ 空段
  });

  it('R5 ⭐ 新会话重新解析初始化段（不拿上一场的 chunk 当头）', async () => {
    const { result, recorder } = await startSession();
    recorder.emit(bytesOf(makeInit(), makeCluster(0x11)));
    await act(async () => {
      await result.current.takeSegmentBlob();
    });

    // 结束上一场 + 清空 + 开新场。
    await act(async () => {
      result.current.stopRecording();
      result.current.clearRecording();
      await result.current.startRecordingWithStream(fakeStream);
    });
    const next = FakeMediaRecorder.last();
    const init2 = makeInit();
    next.emit(bytesOf(init2, makeCluster(0x33)));
    await act(async () => {
      await result.current.takeSegmentBlob();
    });
    next.emit(makeCluster(0x44));

    let segment: Blob | null = null;
    await act(async () => {
      segment = await result.current.takeSegmentBlob();
    });

    const bytes = await readBlob(segment as unknown as Blob);
    expect(bytes.length).toBe(init2.length + makeCluster(0x44).length);
    expect(contains(bytes, [0x44, 0x44, 0x44])).toBe(true);
    expect(contains(bytes, [0x11, 0x11, 0x11])).toBe(false);
  });
});
