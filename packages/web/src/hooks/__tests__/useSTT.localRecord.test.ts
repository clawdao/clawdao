// @vitest-environment jsdom
/**
 * hooks/__tests__/useSTT.localRecord.test.ts — v1.0.37 / plan 153
 *
 * 守的是**「本地语音识别：边说边出字 + 停止就真停 + 最终文字干净」**三条契约。
 *
 * ⭐ 用户 2026-11-26 的诉求（对照 DeepSeek 的 SenseVoice 体验）：
 *   「可以实时的，**一直说下去**，自动翻译文字并输入到输入框里，
 *   **最后点击提交即可**」
 *
 * ⇒ 本地路径的行为：
 *   ① 录音**不中断**（静音只是切一段，不结束录音）；
 *   ② 静音达到阈值 ⇒ 切一段 ⇒ 立刻转写 ⇒ **实时出字**（拼接规整过）；
 *   ③ 点「✓ 完成」⇒ 停止录音 + **整段重转写** ⇒ 最终文字没有分段造成的假断句；
 *   ④ 停止 ⇒ 麦克风**真的释放**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import { useSTT } from '../useSTT';

// ── mock：转写 + 本地服务探活 ───────────────────────────────────────────────
const transcribeMock = vi.fn(async (_blob: Blob) => '整段识别结果。');
vi.mock('../../services/stt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/stt')>();
  return {
    ...actual,
    // 本地服务「探得通」⇒ 走本地模型路线（不降级到浏览器默认）。
    pingLocalSTTService: async () => true,
    transcribe: (...args: any[]) => transcribeMock(...(args as [Blob])),
  };
});

// useSTT 会 `listen('avatar:speak')`（Tauri 事件）来在 TTS 播放时暂停识别。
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

/** ⭐ 假录音器：**定期**产生 chunk（真实浏览器每 100ms 一个）。 */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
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
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.onstop?.();
  }
}

/** 假 AudioContext —— 可脚本化的电平。 */
let analyserLevel = 0; // 0 = 静音，1 = 大声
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

/** 可手动驱动的 requestAnimationFrame（VAD 的音量采样靠它）。 */
let rafCallback: FrameRequestCallback | null = null;
function pumpFrame() {
  const cb = rafCallback;
  rafCallback = null;
  cb?.(0);
}

/** 冲掉若干个微任务，让异步转写链走完。 */
async function flushAsync(rounds = 25) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** 让录音器攒够音频（每 100ms 一个 chunk）。 */
async function recordFor(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/** 推进 VAD：先「说」一句，再安静下来。 */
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

describe('useSTT —— 本地路径：实时分段出字 + 真停', () => {
  let fakeStream: FakeStream;

  beforeEach(() => {
    vi.useFakeTimers();
    analyserLevel = 0;
    rafCallback = null;
    FakeMediaRecorder.instances = [];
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
      value: {
        getUserMedia: vi.fn(async () => fakeStream as any),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('A ⭐ 监听期间麦克风是**开着**的（录音从 startListening 就开始）', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });

    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
    expect(result.current.isListening).toBe(true);
    expect(result.current.isRecording).toBe(true);
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');
  });

  it('B ⭐ 静音到阈值 ⇒ **切一段并实时出字**，但录音**不中断**', async () => {
    transcribeMock.mockResolvedValue('当前的项目是openmotion。');
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });
    await recordFor(1200);
    await speakThenPause();
    // 静音阈值（默认 1500ms）⇒ 触发「这一段说完了」
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    await flushAsync();

    // ⭐ 实时出字了（段文本已进 transcript）
    expect(transcribeMock).toHaveBeenCalledTimes(1);
    expect(result.current.transcript).toBe('当前的项目是openmotion');
    // ⭐ 但录音**没有**中断、麦克风还开着、状态仍是「聆听中」
    expect(result.current.isListening).toBe(true);
    expect(result.current.isRecording).toBe(true);
    expect(fakeStream.track.stopped).toBe(false);
  });

  it('C ⭐ stopListening ⇒ 麦克风**真的释放**', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });

    await act(async () => {
      result.current.stopListening();
    });

    expect(fakeStream.track.stopped).toBe(true);
    expect(result.current.isListening).toBe(false);
    expect(result.current.isRecording).toBe(false);
    expect(FakeMediaRecorder.instances[0].state).toBe('inactive');
  });

  it('D ⭐ 完成 ⇒ **整段重转写**给出最终文字（替换实时拼接、无假断句）', async () => {
    // 先来一段「实时」结果（带模型自己加的句号）
    transcribeMock.mockResolvedValueOnce('当前的项目是openmotion。');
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
    expect(result.current.transcript).toBe('当前的项目是openmotion');

    // ⭐ 完成时的整段重转写（第二次调用）给出干净的一条
    transcribeMock.mockResolvedValueOnce('当前的项目是openmotion，这个声音的识别是有问题的。');
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();

    expect(transcribeMock).toHaveBeenCalledTimes(2);
    expect(result.current.finalTranscript).toBe('当前的项目是openmotion，这个声音的识别是有问题的。');
    expect(result.current.transcript).toBe('当前的项目是openmotion，这个声音的识别是有问题的。');
    expect(result.current.isProcessing).toBe(false);
  });

  it('E ⭐ 「只有标点」的识别结果被丢弃（SenseVoice 对纯噪声会输出一个句号）', async () => {
    transcribeMock.mockResolvedValue('。');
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

    expect(result.current.transcript).toBe('');
  });

  it('F ⭐ 取消 ⇒ 识别结果被丢弃，输入框不会留下半句话', async () => {
    transcribeMock.mockResolvedValue('不该留下的文字');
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
    expect(result.current.transcript).toBe('不该留下的文字');

    await act(async () => {
      result.current.cancelListening();
    });
    await flushAsync();

    expect(result.current.transcript).toBe('');
    expect(result.current.finalTranscript).toBe('');
    expect(fakeStream.track.stopped).toBe(true);
  });

  it('G ⭐ 新会话干净开始（不会带上一场的文字）', async () => {
    transcribeMock.mockResolvedValueOnce('第一段。').mockResolvedValueOnce('第二段。');
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });
    await act(async () => {
      result.current.stopListening();
    });
    await flushAsync();
    expect(result.current.transcript).toBe('第一段。');

    await act(async () => {
      await result.current.startListening();
    });
    expect(result.current.transcript).toBe('');
    expect(result.current.finalTranscript).toBe('');
  });

  it('H ⭐ 计时器在录音期间走秒', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });
    expect(result.current.elapsedSec).toBe(0);

    await act(async () => {
      vi.advanceTimersByTime(3200);
    });
    expect(result.current.elapsedSec).toBeGreaterThanOrEqual(3);
  });
});
