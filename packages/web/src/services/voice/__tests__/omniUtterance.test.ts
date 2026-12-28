/**
 * services/voice/__tests__/omniUtterance.test.ts —— 全双工「用户说的话」分句 / 转写前置。
 *
 * 守的是「全双工里用户说的指令要能进当前 CEO 会话」这条契约的确定性部分：
 *  - 同一路麦克风 PCM 按电平切句（持续发声才算开口，静音才算说完）；
 *  - 模型播报期间与之后一段回声冷却内**不**收集（否则把自己播报转写进会话）；
 *  - WAV 编码能被整段转写接口读懂；
 *  - 当前 provider 能不能做整段转写（`web-speech-api` 只能流式 ⇒ 不发起）。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  canTranscribeUtterance,
  createOmniUtteranceSegmenter,
  encodeWavPcm16,
  OMNI_UTTERANCE_ECHO_GUARD_MS,
  OMNI_UTTERANCE_RMS,
  OMNI_UTTERANCE_SILENCE_MS,
  OMNI_UTTERANCE_SPEECH_HOLD_MS,
} from '../omniUtterance';
import { OMNI_INPUT_SAMPLE_RATE } from '../omniPcm';

const CHUNK_SAMPLES = Math.round((OMNI_INPUT_SAMPLE_RATE * 20) / 1000); // 20 ms
const CHUNK_MS = 20;

function chunk(value: number): Float32Array {
  return new Float32Array(CHUNK_SAMPLES).fill(value);
}

const loud = () => chunk(OMNI_UTTERANCE_RMS * 4);
const quiet = () => chunk(0);

describe('encodeWavPcm16 —— float32 PCM → 16-bit 单声道 WAV', () => {
  it('写对 RIFF/WAVE 头与 PCM16 采样值', async () => {
    const blob = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1]), 16000);
    expect(blob.type).toBe('audio/wav');
    const buf = await blob.arrayBuffer();
    const view = new DataView(buf);
    const ascii = (offset: number, len: number) =>
      String.fromCharCode(...Array.from({ length: len }, (_, i) => view.getUint8(offset + i)));
    expect(ascii(0, 4)).toBe('RIFF');
    expect(ascii(8, 4)).toBe('WAVE');
    expect(ascii(36, 4)).toBe('data');
    expect(view.getUint32(4, true)).toBe(36 + 4 * 2);
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(4 * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 32767));
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 32768));
    expect(view.getInt16(50, true)).toBe(32767);
  });

  it('超出 [-1,1] 的样本钳位（不溢出成噪声）', async () => {
    const blob = encodeWavPcm16(new Float32Array([2, -2]), 16000);
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
  });
});

describe('canTranscribeUtterance —— 哪些 provider 能对整段音频转写', () => {
  it('本地 / 云端三类为 true；流式（web-speech-api）与缺省为 false', () => {
    expect(canTranscribeUtterance('funasr-local')).toBe(true);
    expect(canTranscribeUtterance('openai')).toBe(true);
    expect(canTranscribeUtterance('openai-compatible')).toBe(true);
    expect(canTranscribeUtterance('web-speech-api')).toBe(false);
    expect(canTranscribeUtterance(undefined)).toBe(false);
  });
});

describe('createOmniUtteranceSegmenter —— 按电平切出用户说的一句话', () => {
  it('持续发声 + 静音收尾 ⇒ 交出一句（含开口后的语音样本）', () => {
    const onUtterance = vi.fn();
    const seg = createOmniUtteranceSegmenter({ onUtterance });

    // 环境噪声（远低于门槛）⇒ 不开口
    for (let i = 0; i < 20; i++) seg.push(quiet());
    expect(seg.isCapturing()).toBe(false);

    const speechChunks = Math.ceil(500 / CHUNK_MS);
    for (let i = 0; i < speechChunks; i++) seg.push(loud());
    expect(seg.isCapturing()).toBe(true);
    expect(onUtterance).not.toHaveBeenCalled(); // 还没静音 ⇒ 没说完

    const silenceChunks = Math.ceil(OMNI_UTTERANCE_SILENCE_MS / CHUNK_MS) + 1;
    for (let i = 0; i < silenceChunks; i++) seg.push(quiet());
    expect(onUtterance).toHaveBeenCalledTimes(1);
    const pcm = onUtterance.mock.calls[0][0] as Float32Array;
    // 500ms 语音 + 静音尾巴（静音也算进这一段，转写端据此断句）
    expect(pcm.length).toBeGreaterThanOrEqual(speechChunks * CHUNK_SAMPLES);
    expect(seg.isCapturing()).toBe(false);
  });

  it('单帧噪声开口不足 hold 不算开口；太短的句子（< minMs）不交出', () => {
    const onUtterance = vi.fn();
    const seg = createOmniUtteranceSegmenter({
      onUtterance,
      speechHoldMs: OMNI_UTTERANCE_SPEECH_HOLD_MS,
      minMs: 1000, // 把 min 抬高：一句 300ms 的语音必须被丢弃
    });
    seg.push(loud());
    seg.push(quiet());
    expect(seg.isCapturing()).toBe(false);

    for (let i = 0; i < 15; i++) seg.push(loud()); // 300ms
    for (let i = 0; i < Math.ceil(OMNI_UTTERANCE_SILENCE_MS / CHUNK_MS) + 1; i++) seg.push(quiet());
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('⭐ 模型播报期间不收集；停止播报后还有回声冷却（不把自己念的转写进会话）', () => {
    const onUtterance = vi.fn();
    const seg = createOmniUtteranceSegmenter({ onUtterance });

    seg.setModelSpeaking(true);
    for (let i = 0; i < 60; i++) seg.push(loud()); // 播报里的回声
    expect(seg.isCapturing()).toBe(false);

    seg.setModelSpeaking(false);
    const guardChunks = Math.ceil(OMNI_UTTERANCE_ECHO_GUARD_MS / CHUNK_MS) - 1;
    for (let i = 0; i < guardChunks; i++) seg.push(loud()); // 冷却期内的尾音
    expect(seg.isCapturing()).toBe(false);
    expect(onUtterance).not.toHaveBeenCalled();

    // 冷却过去后真人开口 ⇒ 正常成句
    for (let i = 0; i < 30; i++) seg.push(loud());
    for (let i = 0; i < Math.ceil(OMNI_UTTERANCE_SILENCE_MS / CHUNK_MS) + 1; i++) seg.push(quiet());
    expect(onUtterance).toHaveBeenCalledTimes(1);
  });

  it('单句到达 maxMs 强制切出（不会一直攒着）', () => {
    const onUtterance = vi.fn();
    const seg = createOmniUtteranceSegmenter({ onUtterance, maxMs: 500 });
    for (let i = 0; i < 60; i++) seg.push(loud()); // 1.2s 连续说话
    expect(onUtterance.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('reset() 丢弃当前句子', () => {
    const onUtterance = vi.fn();
    const seg = createOmniUtteranceSegmenter({ onUtterance });
    for (let i = 0; i < 30; i++) seg.push(loud());
    expect(seg.isCapturing()).toBe(true);
    seg.reset();
    expect(seg.isCapturing()).toBe(false);
    for (let i = 0; i < Math.ceil(OMNI_UTTERANCE_SILENCE_MS / CHUNK_MS) + 1; i++) seg.push(quiet());
    expect(onUtterance).not.toHaveBeenCalled();
  });
});
