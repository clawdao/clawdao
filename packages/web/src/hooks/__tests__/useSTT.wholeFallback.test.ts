// @vitest-environment jsdom
/**
 * hooks/__tests__/useSTT.wholeFallback.test.ts
 *
 * 守的是「**整段重转写没做成时，用户说的话不能丢、且断句仍然自然**」。
 *
 * ## 两条真实故障模式
 *
 * 1. **体积**：本地 ASR 走 Tauri HTTP Proxy，整个 blob 被 `Array.from()` 成数字
 *    数组过 IPC；桥接注释里也记着 `peer disconnected` = 模型 OOM
 *    （"audio blob too large for the model"）。⇒ 长录音的整段重转写**注定失败**。
 * 2. **服务抖动**：超时 / 进程重启 ⇒ 整段重转写抛错。
 *
 * ## 契约
 *
 * - 超过体积闸门 ⇒ **不发请求**，直接用「实时分段 + 补标点」兜底；
 * - 请求失败 ⇒ 同样兜底（`finalTranscript` / `transcript` 都是完整文本，
 *   `error` 照常上抛，用户知道发生过降级）。
 *
 * ⭐ 兜底文本**不造假断句**：段末假句号仍然剥掉，只补连接词逗号与句末标点。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import { useSTT } from '../useSTT';
import { WHOLE_TRANSCRIBE_MAX_BYTES } from '../../services/stt-segments';

// ── mock：转写 + 本地服务探活 ───────────────────────────────────────────────
const transcribeMock = vi.fn(async (_blob: Blob) => '整段识别结果。');
vi.mock('../../services/stt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/stt')>();
  return {
    ...actual,
    pingLocalSTTService: async () => true,
    transcribe: (...args: any[]) => transcribeMock(...(args as [Blob])),
  };
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

// ── 假麦克风 / 假录音器 ────────────────────────────────────────────────────
class FakeTrack {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}
class FakeStream {
  track = new FakeTrack();
  getTracks() {
    return [this.track] as any;
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  /** `stop()` 时额外吐出的收尾 chunk 字节数（用来造「整段超闸门」）。 */
  static stopChunkBytes = 8;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(public stream: any, public opts: any) {
    FakeMediaRecorder.instances.push(this);
  }
  static isTypeSupported() {
    return true;
  }
  start() {
    this.state = 'recording';
    this.timer = setInterval(() => {
      this.ondataavailable?.({ data: new Blob(['x']) });
    }, 100);
  }
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.state = 'inactive';
    const tail = new Uint8Array(FakeMediaRecorder.stopChunkBytes).fill(0x41);
    this.ondataavailable?.({ data: new Blob([tail]) });
    this.onstop?.();
  }
}

let analyserLevel = 0;
class FakeAnalyser {
  fftSize = 512;
  smoothingTimeConstant = 0.8;
  getByteTimeDomainData(arr: Uint8Array) {
    arr.fill(Math.round(128 + analyserLevel * 127));
  }
}
class FakeAudioContext {
  state = 'running';
  analyser = new FakeAnalyser();
  constructor(public opts: any) {}
  createMediaStreamSource() {
    return { connect: () => {} };
  }
  createAnalyser() {
    return this.analyser;
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
}

let rafCallback: FrameRequestCallback | null = null;
function pumpFrame() {
  const cb = rafCallback;
  rafCallback = null;
  cb?.(0);
}

async function flushAsync(rounds = 25) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function recordFor(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

async function speakThenPause() {
  analyserLevel = 1;
  await act(async () => {
    pumpFrame();
    pumpFrame();
  });
  analyserLevel = 0;
  await act(async () => {
    pumpFrame();
  });
}

const LOCAL_OPTIONS = {
  provider: 'funasr-local',
  localUrl: 'http://127.0.0.1:10095',
  language: 'zh-CN',
};

describe('useSTT —— 整段重转写的兜底', () => {
  let fakeStream: FakeStream;

  beforeEach(() => {
    vi.useFakeTimers();
    analyserLevel = 0;
    rafCallback = null;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.stopChunkBytes = 8;
    transcribeMock.mockReset();
    transcribeMock.mockResolvedValue('整段识别结果。');

    fakeStream = new FakeStream();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      rafCallback = null;
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => fakeStream as any) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** 录一句（拿到一条实时分段），返回 hook。 */
  async function recordOneSegment(segmentText: string) {
    transcribeMock.mockResolvedValueOnce(segmentText);
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));
    await act(async () => {
      await result.current.startListening();
    });
    await recordFor(1200);
    await speakThenPause();
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    await flushAsync();
    return result;
  }

  it('F1 ⭐ 整段超过体积闸门 ⇒ **不发请求**，兜底文本带标点且完整', async () => {
    const result = await recordOneSegment('当前的项目是openmotion。');
    // ⭐ 实时文本（去掉了段末假句号）。
    expect(result.current.transcript).toBe('当前的项目是openmotion');

    // 收尾 chunk 撑到超过闸门 ⇒ 整段 blob 超限。
    FakeMediaRecorder.stopChunkBytes = WHOLE_TRANSCRIBE_MAX_BYTES + 1024;
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();

    // ⭐ 整段重转写**没有**发生（只调用过那一次实时分段）。
    expect(transcribeMock).toHaveBeenCalledTimes(1);
    // ⭐ 用户说的话一个字都没丢，而且句末有标点（不是没标点的流水文字）。
    expect(result.current.finalTranscript).toBe('当前的项目是openmotion。');
    expect(result.current.transcript).toBe('当前的项目是openmotion。');
    expect(result.current.isProcessing).toBe(false);
    expect(result.current.notice).toContain('录音较长');
  });

  it('F2 ⭐ 整段重转写**失败** ⇒ 兜底文本顶上来，错误照常上抛', async () => {
    const result = await recordOneSegment('我们先去吃饭。');
    expect(result.current.transcript).toBe('我们先去吃饭');

    transcribeMock.mockRejectedValueOnce(new Error('本地模型在处理音频时连接中断'));
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();

    // ⭐ 整段重转写确实试过了（调用 2 次）…
    expect(transcribeMock).toHaveBeenCalledTimes(2);
    // ⭐ …但用户的话没丢，句末标点也补上了。
    expect(result.current.finalTranscript).toBe('我们先去吃饭。');
    expect(result.current.transcript).toBe('我们先去吃饭。');
    // ⭐ 错误不吞（用户知道发生过降级）。
    expect(result.current.error).toBeTruthy();
    expect(result.current.notice).toContain('实时识别文本');
    expect(result.current.isProcessing).toBe(false);
  });

  it('F3 ⭐ 没有任何实时分段时失败 ⇒ 不凭空造文本', async () => {
    transcribeMock.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));
    await act(async () => {
      await result.current.startListening();
    });
    await recordFor(1200);
    // 不说话 ⇒ 没有实时分段；直接完成 ⇒ 整段重转写失败。
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();

    expect(transcribeMock).toHaveBeenCalledTimes(1);
    expect(result.current.finalTranscript).toBe('');
    expect(result.current.transcript).toBe('');
    expect(result.current.error).toBeTruthy();
  });

  it('F4 ⭐ 未超闸门 ⇒ 整段重转写照常发生（闸门不误伤正常语音）', async () => {
    const result = await recordOneSegment('当前的项目是openmotion。');
    transcribeMock.mockResolvedValueOnce('当前的项目是openmotion，这个声音的识别是有问题的。');
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();

    expect(transcribeMock).toHaveBeenCalledTimes(2);
    expect(result.current.finalTranscript).toBe(
      '当前的项目是openmotion，这个声音的识别是有问题的。',
    );
  });
});
