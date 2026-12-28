/**
 * services/voice/__tests__/omniDuplexStageFeed.test.ts —— 全双工下行音频「第二个出口」
 * （舞台接线，plan 197 A4）的行为测试。
 *
 * 保护三条：
 *  1. 每块**通过静音门控**的下行音频都会喂给舞台桥（含 sampleRate=24k）——口型不断粮；
 *  2. 被 `interrupt()` 静音掉的迟到音频**不喂**（与扬声器同一口径，旧声音不会又长在嘴上）；
 *  3. 阶段信号 + 生命周期：speaking ⇒ setSpeaking(true)、聆听 ⇒ false，start ⇒ begin、stop ⇒ end。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { float32ToBase64, OMNI_OUTPUT_SAMPLE_RATE } from '../omniPcm';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string, public protocols?: string | string[]) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  emit(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

const h = vi.hoisted(() => {
  class FakeMicCapture {
    constructor(public options: { onChunk: (chunk: Float32Array) => void }) {}
    setHandlers(onChunk: (chunk: Float32Array) => void) { this.options.onChunk = onChunk; }
    async start() {}
    stop() {}
  }
  class FakeStreamPlayer {
    enqueue(_samples: Float32Array) {}
    stop() {}
  }
  const bridge = {
    begin: vi.fn(),
    end: vi.fn(),
    setSpeaking: vi.fn(),
    setSubtitle: vi.fn(),
    feedAudio: vi.fn(),
  };
  return { FakeMicCapture, FakeStreamPlayer, bridge };
});

vi.mock('../omniAudio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../omniAudio')>();
  return { ...actual, OmniMicCapture: h.FakeMicCapture, OmniStreamPlayer: h.FakeStreamPlayer };
});

vi.mock('../omniStageBridge', () => ({ omniStageBridge: h.bridge }));

import { createOmniDuplexSession } from '../omniDuplex';

beforeEach(() => {
  FakeWebSocket.instances = [];
  Object.values(h.bridge).forEach((fn) => fn.mockClear());
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

describe('全双工下行音频 → 舞台接线（A4）', () => {
  it('start ⇒ begin，stop ⇒ end（舞台接管 / 交还跟会话同生共死）', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', { onState: () => {} });
    expect(h.bridge.begin).not.toHaveBeenCalled();
    await session.start();
    expect(h.bridge.begin).toHaveBeenCalledTimes(1);
    session.stop();
    expect(h.bridge.end).toHaveBeenCalledTimes(1);
  });

  it('每块下行音频都喂给桥（24 kHz），且阶段切到 speaking', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', { onState: () => {} });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    const pcm = new Float32Array([0.5, -0.5, 0.25]);
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      audio: float32ToBase64(pcm),
    });

    expect(h.bridge.feedAudio).toHaveBeenCalledTimes(1);
    const [fed, rate] = h.bridge.feedAudio.mock.calls[0];
    expect(rate).toBe(OMNI_OUTPUT_SAMPLE_RATE);
    expect(Array.from(fed as Float32Array)).toEqual(Array.from(pcm));
    expect(h.bridge.setSpeaking).toHaveBeenCalledWith(true);
    session.stop();
  });

  it('被打断后的迟到音频不喂舞台（与扬声器同一口径）', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    // 第一轮：带 response_id
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      response_id: 'r1',
      audio: float32ToBase64(new Float32Array([0.5, 0.5])),
    });
    expect(h.bridge.feedAudio).toHaveBeenCalledTimes(1);

    await session.interrupt(); // 用户开口打断 ⇒ 静音当前回合
    // 旧回合的迟到音频（同 response_id）不许再喂口型
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      response_id: 'r1',
      audio: float32ToBase64(new Float32Array([0.5, 0.5])),
    });
    expect(h.bridge.feedAudio).toHaveBeenCalledTimes(1);

    // 新回合的音频照常喂
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      response_id: 'r2',
      audio: float32ToBase64(new Float32Array([0.25, 0.25])),
    });
    expect(h.bridge.feedAudio).toHaveBeenCalledTimes(2);
    session.stop();
  });

  it('聆听 / 空闲阶段把 speaking 关掉（图片形象动效随之停）', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', { onState: () => {} });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    expect(h.bridge.setSpeaking).toHaveBeenLastCalledWith(false);

    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      audio: float32ToBase64(new Float32Array([0.5])),
    });
    expect(h.bridge.setSpeaking).toHaveBeenLastCalledWith(true);

    ws.emit({ type: 'response.output.delta', kind: 'listen' });
    expect(h.bridge.setSpeaking).toHaveBeenLastCalledWith(false);
    session.stop();
    expect(h.bridge.setSpeaking).toHaveBeenLastCalledWith(false);
  });

  it('桥抛错不影响语音链路（音频照播，状态照常进入 speaking）', async () => {
    h.bridge.feedAudio.mockImplementation(() => {
      throw new Error('stage exploded');
    });
    const states: string[] = [];
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: (s) => states.push(s),
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      audio: float32ToBase64(new Float32Array([0.5])),
    });
    expect(session.getState()).toBe('speaking');
    expect(states).toContain('speaking');
    session.stop();
  });
});
