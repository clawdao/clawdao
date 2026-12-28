// @vitest-environment jsdom
/**
 * useSTT.autoFinish.test.ts —— 对话 / 对讲机模式「停顿即说完」（2026-12-25 用户真机反馈）
 *
 * 用户批注：「应该我一停顿，你就能直接回答才算是直接对话」；2026-12-26 再批注
 * 「断句太差，没有拿到完整信息就发送了」⇒ 停顿先进入 1200ms 续说确认窗口，
 * 期间重新开口 / 出现 interim 就取消，确认期满才发送（plan 197 §27）。
 * 钉住两条 provider 路径的同一契约：
 *   1. 传 `onSpeechDone` ⇒ 停顿（VAD 静音 / Web Speech final）进入确认窗口，**确认期满**
 *      触发一次；本地路径**不**切最后一段（整段重转写随后接管）；
 *   2. 不传 `onSpeechDone` ⇒ 听写 / 员工会话等既有调用方行为完全不变。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSTT } from '../useSTT';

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

// ── 本地路径假麦克风 / 假录音器 ────────────────────────────────────────────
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
  createMediaStreamSource() { return { connect: () => {} }; }
  createAnalyser() { return this.analyser; }
  close() { this.state = 'closed'; return Promise.resolve(); }
}
class FakeTrack { stop() {} }
class FakeStream {
  track = new FakeTrack();
  getTracks() { return [this.track] as any; }
}
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((e: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(public stream: any, public opts: any) { FakeMediaRecorder.instances.push(this); }
  static isTypeSupported() { return true; }
  start() {
    this.state = 'recording';
    this.timer = setInterval(() => this.ondataavailable?.({ data: new Blob(['x']) }), 100);
  }
  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.onstop?.();
  }
}
let rafCallback: FrameRequestCallback | null = null;
function pumpFrame() {
  const cb = rafCallback;
  rafCallback = null;
  cb?.(0);
}
async function flushAsync(rounds = 20) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

// ── Web Speech 假识别器 ───────────────────────────────────────────────────
class FakeRecognition {
  static last: FakeRecognition | null = null;
  onstart: (() => void) | null = null;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { FakeRecognition.last = this; }
  start() { this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}
// ⭐ 桩必须是可 `new` 的类：stt.ts 的 createWebSpeechRecognition 走
//    `new SpeechRecognitionAPI()`，而 vitest 的 vi.fn(箭头) 不可构造。
class SpeechRecognitionStub extends FakeRecognition {}

const LOCAL_OPTIONS = {
  provider: 'funasr-local',
  localUrl: 'http://127.0.0.1:10095',
  language: 'zh-CN',
  segmentSilenceMs: 900,
  turnEndConfirmMs: 1200,
};
const WEB_OPTIONS = { provider: 'web-speech-api', language: 'zh-CN' };

beforeEach(() => {
  vi.useFakeTimers();
  analyserLevel = 0;
  rafCallback = null;
  FakeMediaRecorder.instances = [];
  FakeRecognition.last = null;
  transcribeMock.mockReset();
  transcribeMock.mockResolvedValue('整段识别结果。');

  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafCallback = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { rafCallback = null; });
  vi.stubGlobal('SpeechRecognition', SpeechRecognitionStub);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => new FakeStream() as any) },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSTT —— 停顿即说完（对话模式，两段式确认）', () => {
  it('本地路径 ⭐ VAD 静音 900ms 只进入确认，1200ms 后续说确认期满才触发一次', async () => {
    const onSpeechDone = vi.fn();
    const { result } = renderHook(() => useSTT({ ...LOCAL_OPTIONS, onSpeechDone } as any));

    await act(async () => { await result.current.startListening(); });
    await act(async () => { vi.advanceTimersByTime(1000); });

    // 说一句再安静下来
    analyserLevel = 1;
    await act(async () => { pumpFrame(); pumpFrame(); });
    analyserLevel = 0;
    await act(async () => { pumpFrame(); });
    await act(async () => { vi.advanceTimersByTime(950); });
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();

    // 950ms 推进里前 900ms 是 VAD 静音、后 50ms 已进入确认窗口
    await act(async () => { vi.advanceTimersByTime(1149); });
    expect(onSpeechDone).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    await flushAsync();

    expect(onSpeechDone).toHaveBeenCalledTimes(1);
    // 对话模式停顿后直接结束，不切最后一段转写（整段重转写随后接管）
    expect(transcribeMock).not.toHaveBeenCalled();
  });

  it('本地路径 ⭐⭐ 停顿后确认窗口内重新开口 ⇒ 取消发送，继续同一回合', async () => {
    const onSpeechDone = vi.fn();
    const { result } = renderHook(() => useSTT({ ...LOCAL_OPTIONS, onSpeechDone } as any));

    await act(async () => { await result.current.startListening(); });
    await act(async () => { vi.advanceTimersByTime(1000); });

    // 第一句 + 900ms 停顿（进入确认窗口）
    analyserLevel = 1;
    await act(async () => { pumpFrame(); pumpFrame(); });
    analyserLevel = 0;
    await act(async () => { pumpFrame(); });
    await act(async () => { vi.advanceTimersByTime(950); });
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();

    // 确认窗口内用户续说 ⇒ 取消待发送
    analyserLevel = 1;
    await act(async () => { pumpFrame(); pumpFrame(); });
    analyserLevel = 0;
    await act(async () => { pumpFrame(); });
    await act(async () => { vi.advanceTimersByTime(400); });
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();

    // 第二句后再次停顿满 900 + 1200 ⇒ 才发送一次
    await act(async () => { vi.advanceTimersByTime(550); });
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();
    // 950ms 推进里前 900ms 是 VAD 静音、后 50ms 已进入确认窗口
    await act(async () => { vi.advanceTimersByTime(1149); });
    expect(onSpeechDone).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    await flushAsync();
    expect(onSpeechDone).toHaveBeenCalledTimes(1);
  });

  it('本地路径 ⭐⭐ 确认窗口内续说并持续说话 ⇒ 绝不误发（量具校验：仅靠 onPause 重计时不够）', async () => {
    const onSpeechDone = vi.fn();
    const { result } = renderHook(() => useSTT({ ...LOCAL_OPTIONS, onSpeechDone } as any));

    await act(async () => { await result.current.startListening(); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    analyserLevel = 1;
    await act(async () => { pumpFrame(); pumpFrame(); });
    analyserLevel = 0;
    await act(async () => { pumpFrame(); });
    await act(async () => { vi.advanceTimersByTime(950); });
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();

    // 重新开口并持续说 2000ms（超过 1200ms 确认窗口，期间不应触发发送）
    analyserLevel = 1;
    for (let i = 0; i < 20; i++) {
      await act(async () => { vi.advanceTimersByTime(100); pumpFrame(); });
    }
    await flushAsync();
    expect(onSpeechDone).not.toHaveBeenCalled();
    expect(result.current.isListening).toBe(true);
  });

  it('本地路径 ⭐ 不传 onSpeechDone ⇒ 静音只切段出字，不自动结束（听写行为不变）', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => { await result.current.startListening(); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    analyserLevel = 1;
    await act(async () => { pumpFrame(); pumpFrame(); });
    analyserLevel = 0;
    await act(async () => { pumpFrame(); });
    await act(async () => { vi.advanceTimersByTime(950); });
    await flushAsync();

    expect(transcribeMock).toHaveBeenCalledTimes(1);
    expect(result.current.isListening).toBe(true);
  });

  it('Web Speech ⭐ final 后确认期满触发一次；期间 interim 取消；不传则不触发', async () => {
    const onSpeechDone = vi.fn();
    const { result } = renderHook(() => useSTT({ ...WEB_OPTIONS, turnEndConfirmMs: 1200, onSpeechDone } as any));

    await act(async () => { await result.current.startListening(); });
    const rec = FakeRecognition.last!;
    await act(async () => {
      rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: '扫描项目' }, isFinal: true }] });
      vi.advanceTimersByTime(600);
    });
    expect(onSpeechDone).not.toHaveBeenCalled();
    // 用户还在说（interim）⇒ 取消
    await act(async () => {
      rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: '并且' }, isFinal: false }] });
      vi.advanceTimersByTime(1500);
    });
    expect(onSpeechDone).not.toHaveBeenCalled();
    // 新 final + 确认期满 ⇒ 只触发一次
    await act(async () => {
      rec.onresult?.({ resultIndex: 0, results: [
        { 0: { transcript: '扫描项目' }, isFinal: true },
        { 0: { transcript: '并且介绍一下' }, isFinal: true },
      ] });
      vi.advanceTimersByTime(1200);
    });
    expect(onSpeechDone).toHaveBeenCalledTimes(1);
    expect(result.current.transcript).toContain('扫描项目');

    const { result: dictation } = renderHook(() => useSTT(WEB_OPTIONS as any));
    await act(async () => { await dictation.current.startListening(); });
    const rec2 = FakeRecognition.last!;
    await act(async () => {
      rec2.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: '你好' }, isFinal: true }] });
      vi.advanceTimersByTime(2000);
    });
    expect(onSpeechDone).toHaveBeenCalledTimes(1);
  });
});
