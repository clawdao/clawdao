import { synthesizeTTS, cloneVoice } from './aigc';
import { synthesizeCosyVoiceTTS } from './cosyvoice';
import { getWavDurationFromBytes } from './audioUtils';

export interface TtsExecutionInput {
  baseUrl: string;
  mode: 'synthesize' | 'clone';
  text: string;
  speaker?: string;
  speed?: number;
  seed?: number;
  isCosyVoice?: boolean;
  referenceAudio?: Uint8Array | null;
  referenceText?: string;
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number, status: string) => void;
}

export interface TtsExecutionResult {
  audioUrl: string;
  audioBlob?: Blob;
  duration?: number;
  sampleRate?: number;
}

export async function runTtsExecution(input: TtsExecutionInput): Promise<TtsExecutionResult> {
  const text = input.text.trim();
  if (!text) throw new Error('请输入文本');

  if (input.isCosyVoice) {
    if (input.mode === 'clone') {
      if (!input.referenceAudio) throw new Error('请上传参考音频');
      throw new Error('声音克隆功能暂不支持 CosyVoice，请使用其他模型');
    }

    const result = await synthesizeCosyVoiceTTS(
      input.baseUrl,
      {
        text,
        speaker: input.speaker || '中文女',
        speed: input.speed ?? 1,
        seed: input.seed ?? 0,
      },
      300_000,
      {
        signal: input.signal,
        onProgress: input.onProgress,
      },
    );
    const audioBlob = new Blob([result.audioData as BlobPart], { type: 'audio/wav' });
    const duration = getWavDurationFromBytes(
      result.audioData instanceof Uint8Array ? result.audioData : new Uint8Array(result.audioData),
    );
    return {
      audioUrl: URL.createObjectURL(audioBlob),
      audioBlob,
      duration,
    };
  }

  const result = input.mode === 'synthesize'
    ? await synthesizeTTS(input.baseUrl, {
        text,
        ...(input.speaker ? { speaker: input.speaker } : {}),
        ...(input.speed !== undefined && input.speed !== 1.0 ? { speed: input.speed } : {}),
      })
    : await cloneVoice(
        input.baseUrl,
        text,
        input.referenceAudio!,
        input.referenceText || undefined,
      );

  if (!result.audioUrl) {
    throw new Error('模型未返回音频地址');
  }

  return {
    audioUrl: result.audioUrl.startsWith('http')
      ? result.audioUrl
      : `${input.baseUrl}${result.audioUrl.startsWith('/') ? '' : '/'}${result.audioUrl}`,
    duration: result.duration,
    sampleRate: result.sampleRate,
  };
}
