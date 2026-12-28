import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64ToFloat32, float32ToBase64, pcmRms, OMNI_INPUT_SAMPLE_RATE } from '../omniPcm';
import { resampleTo16k, splitPcmChunks, OMNI_CAPTURE_CHUNK_SAMPLES } from '../omniAudio';
import {
  createOmniDuplexSession,
  OMNI_BARGE_IN_RMS,
  OMNI_BARGE_IN_WARMUP_MS,
  OMNI_LATE_AUDIO_MUTE_MS,
} from '../omniDuplex';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  constructor(public url: string, public protocols?: string | string[]) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: string) { this.sent.push(data); }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  emit(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

const h = vi.hoisted(() => {
  const micChunks: Array<(chunk: Float32Array) => void> = [];
  const played: Float32Array[] = [];
  const stats = { playerStops: 0 };
  class FakeMicCapture {
    constructor(public options: { onChunk: (chunk: Float32Array) => void; onLevel?: (l: number) => void }) {
      micChunks.push(options.onChunk);
    }
    setHandlers(onChunk: (chunk: Float32Array) => void, onLevel?: (l: number) => void) {
      this.options.onChunk = onChunk;
      this.options.onLevel = onLevel;
    }
    async start() {}
    stop() {}
  }
  class FakeStreamPlayer {
    enqueue(samples: Float32Array) { played.push(samples); }
    stop() { stats.playerStops++; }
  }
  return { micChunks, played, stats, FakeMicCapture, FakeStreamPlayer };
});

vi.mock('../omniAudio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../omniAudio')>();
  return { ...actual, OmniMicCapture: h.FakeMicCapture, OmniStreamPlayer: h.FakeStreamPlayer };
});

beforeEach(() => {
  FakeWebSocket.instances = [];
  h.micChunks.length = 0;
  h.played.length = 0;
  h.stats.playerStops = 0;
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('omniPcm —— float32 PCM 编解码纯函数', () => {
  it('base64 往返保留 float32 数值', () => {
    const src = new Float32Array([0, 0.5, -0.25, 1, -1]);
    const decoded = base64ToFloat32(float32ToBase64(src));
    expect(decoded.length).toBe(src.length);
    for (let i = 0; i < src.length; i++) expect(decoded[i]).toBeCloseTo(src[i], 6);
    expect(pcmRms(src)).toBeGreaterThan(0);
    expect(pcmRms(new Float32Array(10))).toBe(0);
    expect(() => base64ToFloat32(btoa('abc'))).toThrow('不是 4 的倍数');
  });
});

describe('omniAudio —— 重采样与 20ms 切块', () => {
  it('48k → 16k 线性重采样长度正确', () => {
    const input = new Float32Array(480);
    input.fill(0.5);
    const out = resampleTo16k(input, 48000);
    expect(out.length).toBe(160);
    expect(out[0]).toBeCloseTo(0.5, 6);
  });

  it('20ms 块切分保留尾块', () => {
    const input = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES * 2 + 7);
    const { chunks, remainder } = splitPcmChunks(input, OMNI_CAPTURE_CHUNK_SAMPLES);
    expect(chunks.length).toBe(2);
    expect(remainder.length).toBe(7);
  });
});

describe('createOmniDuplexSession —— 全双工协议与打断', () => {
  it('session.init 不传 system_prompt（防止 shared_octx 提示词污染）', async () => {
    const states: string[] = [];
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: (s) => states.push(s),
    });
    await session.start();
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const init = JSON.parse(FakeWebSocket.instances[0].sent[0]);
    expect(init).toEqual({ type: 'session.init', payload: { mode: 'full_duplex', use_tts: true } });
    expect(init.payload.system_prompt).toBeUndefined();
    FakeWebSocket.instances[0].emit({ type: 'session.created' });
    expect(session.getState()).toBe('listening');
    session.stop();
  });

  it('1 秒音频聚合成 input.append，audio delta 流式播放，text delta 回调', async () => {
    const texts: string[] = [];
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
      onText: (t) => texts.push(t),
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });

    const chunk = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.01);
    const onChunk = h.micChunks[0];
    for (let i = 0; i < 49; i++) onChunk(chunk);
    expect(ws.sent).toHaveLength(1); // init
    onChunk(chunk); // 第 50 块 = 恰好 1 秒 → 发第一帧
    expect(ws.sent).toHaveLength(2); // init + 1 秒块
    const append = JSON.parse(ws.sent[1]);
    expect(append.type).toBe('input.append');
    expect(append.input.sample_rate).toBe(OMNI_INPUT_SAMPLE_RATE);
    expect(base64ToFloat32(append.input.audio).length).toBe(OMNI_INPUT_SAMPLE_RATE);

    const audio = new Float32Array([0.1, -0.1, 0.2]);
    ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(audio) });
    ws.emit({ type: 'response.output.delta', kind: 'text', text: '你好' });
    expect(h.played).toHaveLength(1);
    expect(texts).toEqual(['你好']);
    expect(session.getState()).toBe('speaking');
    session.stop();
  });

  it('播报中开口持续 180ms ⇒ 停播但保持同一 WS，迟到旧回合音频被丢弃', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    ws.emit({ type: 'response.output.delta', kind: 'audio', response_id: 'r1', audio: float32ToBase64(new Float32Array([0.2])) });
    expect(session.getState()).toBe('speaking');

    // ⭐ §31 暖机期：先过 OMNI_BARGE_IN_WARMUP_MS（期间只估计回声基线、不判打断）。
    const quiet = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.005);
    for (let i = 0; i < Math.ceil(OMNI_BARGE_IN_WARMUP_MS / 20); i++) h.micChunks[0](quiet);
    expect(h.stats.playerStops).toBe(0);
    const loud = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(OMNI_BARGE_IN_RMS * 2);
    for (let i = 0; i < 9; i++) h.micChunks[0](loud); // 180ms
    expect(h.stats.playerStops).toBe(1);
    expect(ws.closed).toBe(false); // ⭐ 不重连（重连会重置 force_listen=3）
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(session.getState()).toBe('listening');

    // 旧回合迟到的音频不播放；新回合的音频正常播放。
    ws.emit({ type: 'response.output.delta', kind: 'audio', response_id: 'r1', audio: float32ToBase64(new Float32Array([0.2])) });
    expect(h.played).toHaveLength(1);
    ws.emit({ type: 'response.output.delta', kind: 'audio', response_id: 'r2', audio: float32ToBase64(new Float32Array([0.3])) });
    expect(h.played).toHaveLength(2);
    session.stop();
  });

  it('⭐ 用户开口打断（barge-in）通知宿主：本地已停播 ⇒ 宿主不必把接下来的人声当回声', async () => {
    const onBargeIn = vi.fn();
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
      onBargeIn,
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(new Float32Array([0.2])) });

    const quiet = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.005);
    for (let i = 0; i < Math.ceil(OMNI_BARGE_IN_WARMUP_MS / 20); i++) h.micChunks[0](quiet);
    expect(onBargeIn).not.toHaveBeenCalled();

    const loud = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(OMNI_BARGE_IN_RMS * 2);
    for (let i = 0; i < 9; i++) h.micChunks[0](loud);
    expect(onBargeIn).toHaveBeenCalledTimes(1);
    session.stop();
  });

  it('外部预启动的麦克风（micCapture）被会话接管，不重复开麦', async () => {
    const externalMic = new h.FakeMicCapture({ onChunk: () => {} });
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
    }, { micCapture: externalMic });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });

    // 接管后：外部实例的回调被替换为会话的 handleMicChunk（构造时的 no-op 不再生效）。
    expect(h.micChunks).toHaveLength(1); // 只有一个捕获实例 = 不重复开麦
    const chunk = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.01);
    for (let i = 0; i < 50; i++) externalMic.options.onChunk(chunk);
    expect(ws.sent).toHaveLength(2); // init + 1 秒块 ⇒ 回调已接管
    session.stop();
  });

  it('cloud 通道：子协议传 Key、等 queue_done 后 init、点分事件播放、interrupt 发包', async () => {
    const session = createOmniDuplexSession(
      'wss://api.modelbest.cn/v1/realtime?mode=audio&model=MiniCPM-o-4.5-Realtime',
      { onState: () => {} },
      { channel: 'cloud', apiKey: 'test-key' },
    );
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    expect(ws.protocols).toEqual(['map.realtime', 'map-api-key.test-key']);
    expect(ws.sent).toHaveLength(0); // 云端必须等 queue_done

    ws.emit({ type: 'session.queued' });
    expect(ws.sent).toHaveLength(0);
    ws.emit({ type: 'session.queue_done' });
    expect(JSON.parse(ws.sent[0])).toEqual({
      type: 'session.init',
      payload: { config: { tts_enabled: true } },
    });
    ws.emit({ type: 'session.created' });
    ws.emit({ type: 'response.output_audio.delta', audio: float32ToBase64(new Float32Array([0.2])) });
    expect(h.played).toHaveLength(1);
    expect(session.getState()).toBe('speaking');

    await session.interrupt();
    expect(ws.sent).toContain('{"type":"interrupt"}');
    expect(ws.closed).toBe(false);
    session.stop();
  });

  it('⭐⭐ §31 回声基线：外放下模型自己的声音（持续中电平）不会「自己打断自己」，更响的真人仍可打断', async () => {
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });
    ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(new Float32Array([0.2])) });
    expect(session.getState()).toBe('speaking');

    // 扬声器回声进麦克风：0.06 —— 远高于旧的固定门限 0.035，旧实现 180ms 内必自打断。
    const echo = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.06);
    for (let i = 0; i < 150; i++) h.micChunks[0](echo); // 3 秒持续回声
    expect(h.stats.playerStops).toBe(0); // ⭐ 没有自打断
    expect(session.getState()).toBe('speaking');

    // 真人开口（更响）⇒ 9 块（180ms）内打断
    const loud = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.5);
    for (let i = 0; i < 9; i++) h.micChunks[0](loud);
    expect(h.stats.playerStops).toBe(1);
    expect(ws.closed).toBe(false);
    session.stop();
  });

  it('⭐⭐ §31 服务端不带 response_id：打断后迟到音频被时间窗静音，窗口过后恢复播放', async () => {
    const now = vi.spyOn(Date, 'now');
    let t = 1_000_000;
    now.mockImplementation(() => t);
    try {
      const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
        onState: () => {},
      });
      await session.start();
      await Promise.resolve();
      const ws = FakeWebSocket.instances[0];
      ws.emit({ type: 'session.created' });
      ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(new Float32Array([0.2])) });
      expect(h.played).toHaveLength(1);

      await session.interrupt(); // 用户开口打断
      // 旧回合迟到的音频（没有 response_id 可比对）⇒ 不再响起来
      ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(new Float32Array([0.9])) });
      expect(h.played).toHaveLength(1);

      t += OMNI_LATE_AUDIO_MUTE_MS + 1; // 时间窗过去 ⇒ 新回合的音频恢复播放
      ws.emit({ type: 'response.output.delta', kind: 'audio', audio: float32ToBase64(new Float32Array([0.3])) });
      expect(h.played).toHaveLength(2);
      session.stop();
    } finally {
      now.mockRestore();
    }
  });

  it('⭐⭐ §32 转交 CEO：一轮回复说完时给出完整文字；被打断的那一轮不触发；done+listen 只触发一次', async () => {
    const onReplyEnd = vi.fn();
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
      onReplyEnd,
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });

    ws.emit({ type: 'response.output.delta', kind: 'text', text: '抱歉，' });
    ws.emit({ type: 'response.output.delta', kind: 'text', text: '我无法帮你查询实时天气。' });
    expect(onReplyEnd).not.toHaveBeenCalled(); // 没说完不下结论
    ws.emit({ type: 'response.output.delta', kind: 'listen' });
    ws.emit({ type: 'response.done' });
    expect(onReplyEnd).toHaveBeenCalledTimes(1);
    expect(onReplyEnd).toHaveBeenLastCalledWith('抱歉，我无法帮你查询实时天气。');

    // 下一轮：用户开口打断 ⇒ 这一轮不触发
    ws.emit({ type: 'response.output.delta', kind: 'text', text: '我不能替你打开' });
    await session.interrupt();
    ws.emit({ type: 'response.output.delta', kind: 'listen' });
    expect(onReplyEnd).toHaveBeenCalledTimes(1);
    session.stop();
  });

  it('⭐ 同一路麦克风 PCM 有第二个出口（onMicChunk）：宿主据此并行转写用户的话', async () => {
    const chunks: Float32Array[] = [];
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
      onMicChunk: (c) => chunks.push(c),
    });
    await session.start();
    await Promise.resolve();
    FakeWebSocket.instances[0].emit({ type: 'session.created' });

    const chunk = new Float32Array(OMNI_CAPTURE_CHUNK_SAMPLES).fill(0.02);
    h.micChunks[0](chunk);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toBe(chunk);

    session.stop();
    h.micChunks[0](chunk);
    expect(chunks).toHaveLength(1); // 会话已停 ⇒ 不再转发
  });

  it('⭐ §33 被打断那一轮的迟到文本不得混进下一轮（转交判定看的是完整的一轮）', async () => {
    const onReplyEnd = vi.fn();
    const session = createOmniDuplexSession('ws://127.0.0.1:53977/backend', {
      onState: () => {},
      onReplyEnd,
    });
    await session.start();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.emit({ type: 'session.created' });

    // r1 一轮（带 response_id，真机形态未知 ⇒ 带 id 时必须按 id 过滤）
    ws.emit({
      type: 'response.output.delta',
      kind: 'audio',
      response_id: 'r1',
      audio: float32ToBase64(new Float32Array([0.2])),
    });
    ws.emit({ type: 'response.output.delta', kind: 'text', response_id: 'r1', text: '我无法' });
    await session.interrupt();
    // 打断后 r1 的迟到文本（旧回合）
    ws.emit({ type: 'response.output.delta', kind: 'text', response_id: 'r1', text: '帮你打开应用。' });
    // 新回合 r2
    ws.emit({ type: 'response.output.delta', kind: 'text', response_id: 'r2', text: '你好！' });
    ws.emit({ type: 'response.done', response_id: 'r2' });

    expect(onReplyEnd).toHaveBeenCalledTimes(1);
    expect(onReplyEnd).toHaveBeenLastCalledWith('你好！');
    session.stop();
  });
});
