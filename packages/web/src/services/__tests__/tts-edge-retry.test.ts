/**
 * services/__tests__/tts-edge-retry.test.ts —— Edge TTS 瞬态重试 + 共享解码上下文
 * （plan 197 §29，2026-12-26 用户真机取证）。
 *
 * 钉住两条契约：
 *  1. `tungstenite … Connection reset by peer (os error 54)` 这类**瞬态**失败
 *     ⇒ 重试一次后成功（不降级、不丢句）；
 *  2. 多次合成**共享**同一个 AudioContext —— 修复前每句 `new AudioContext()` 且
 *     从不 close，浏览器 6 个上限一到，回复后半段就没声音（「语音不完整」的
 *     另一大根因）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { synthesize, getSharedDecodeContext, resetSharedDecodeContextForTests } from '../tts';

const invokeMock = vi.fn();
vi.mock('../tauri', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  decodeAudioData(_buf: ArrayBuffer): Promise<AudioBuffer> {
    return Promise.resolve({ duration: 0.5 } as unknown as AudioBuffer);
  }
}

const EDGE_OPTS = { provider: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural' } as const;
// 最小合法响应（base64 任意字节即可，解码由 FakeAudioContext 接管）。
const OK_RESPONSE = { audioBase64: btoa('fake-audio'), audioFormat: 'audio-24khz' };
const RESET_ERROR = new Error(
  'Synthesis failed: tungstenite error: IO error: Connection reset by peer (os error 54)',
);

describe('tts —— Edge TTS 瞬态重试（§29）', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    FakeAudioContext.instances = [];
    (globalThis as any).AudioContext = FakeAudioContext;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('⭐⭐ 第一次 Connection reset ⇒ 自动重试一次后成功（不丢句）', async () => {
    invokeMock
      .mockRejectedValueOnce(RESET_ERROR)
      .mockResolvedValueOnce(OK_RESPONSE);

    const pending = synthesize('你好', EDGE_OPTS);
    await vi.advanceTimersByTimeAsync(500); // 越过 400ms 重试延迟
    const buffer = await pending;

    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(buffer).toBeTruthy();
  });

  it('⭐ 两次都失败 ⇒ 抛出最后一次的错误（由 audio-player 降级兜底）', async () => {
    invokeMock.mockRejectedValue(RESET_ERROR);
    const pending = synthesize('你好', EDGE_OPTS);
    pending.catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).rejects.toThrow('Connection reset by peer');
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});

describe('tts —— 共享解码 AudioContext（§29）', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(OK_RESPONSE);
    FakeAudioContext.instances = [];
    resetSharedDecodeContextForTests();
    (globalThis as any).AudioContext = FakeAudioContext;
  });

  it('⭐⭐ 多次合成只建一个 AudioContext（修复前每句新建 ⇒ 播到第 7 句没声）', async () => {
    await synthesize('第一句', EDGE_OPTS);
    await synthesize('第二句', EDGE_OPTS);
    await synthesize('第三句', EDGE_OPTS);
    expect(FakeAudioContext.instances.length).toBe(1);
    expect(getSharedDecodeContext()).toBe(FakeAudioContext.instances[0]);
  });
});
