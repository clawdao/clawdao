import type { ModelEntry } from './llm';
import { resolveEntryApiKey } from './llm';
import { invoke } from './tauri';
import { withLocalEndpoint } from './http/localEndpoint';

export interface AsrSegment {
  start: number;
  end: number;
  text: string;
}

export interface AsrExecutionInput {
  selectedEntry: ModelEntry;
  audioFile: Uint8Array;
  audioFileName?: string;
  language: string;
  instancePort?: number;
}

export interface AsrExecutionResult {
  text: string;
  segments?: AsrSegment[];
}

function isApiEntry(entry: ModelEntry): boolean {
  return entry.category === 'api' || entry.category === 'cloud' || entry.category === 'remote';
}

function normalizeAsrResult(data: any): AsrExecutionResult {
  return {
    text: data.text || data.result || '',
    segments: data.segments || data.chunks,
  };
}

export async function runAsrExecution(input: AsrExecutionInput): Promise<AsrExecutionResult> {
  const { selectedEntry, audioFile, audioFileName, language, instancePort } = input;

  if (isApiEntry(selectedEntry)) {
    // D-1 (Plan 037 v3 §3.2) — apiKey from auth.json cache, legacy
    // entry field only as fallback.
    const apiKey = resolveEntryApiKey(selectedEntry);
    if (!apiKey) {
      throw new Error('API 模型需要配置 API Key，请在「设置 → 模型管理」中添加');
    }

    const baseUrl = selectedEntry.baseUrl?.replace(/\/+$/, '') || 'https://api.openai.com';
    const model = selectedEntry.defaultModel || selectedEntry.models?.[0] || 'whisper-1';

    const formData = new FormData();
    const audioBlob = new Blob([audioFile.buffer as ArrayBuffer], { type: 'audio/wav' });
    formData.append('file', audioBlob, audioFileName || 'audio.wav');
    formData.append('model', model);
    if (language && language !== 'auto') formData.append('language', language);

    const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API 请求失败 (HTTP ${response.status}): ${errorText.slice(0, 200)}`);
    }

    return normalizeAsrResult(await response.json());
  }

  if (!instancePort) {
    if (selectedEntry.category === 'local') {
      throw new Error('本地模型未启动，请先点击上方的「启动服务」按钮启动模型');
    }
    throw new Error('模型实例未就绪（无可用端口）');
  }

  const baseUrl = `http://127.0.0.1:${instancePort}`;
  const proxyResult = await invoke<{ status: number; body: string }>('proxy_http_request', {
    req: withLocalEndpoint({
      url: `${baseUrl.replace(/\/$/, '')}/asr`,
      method: 'POST',
      headers: {},
      formFields: [
        ['language', language],
      ],
      fileField: {
        fieldName: 'audio',
        fileName: audioFileName || 'audio.wav',
        contentType: 'audio/wav',
        data: Array.from(audioFile),
      },
    }),
  });

  if (proxyResult.status >= 400) {
    throw new Error(`ASR 请求失败 (HTTP ${proxyResult.status}): ${proxyResult.body.slice(0, 200)}`);
  }

  return normalizeAsrResult(JSON.parse(proxyResult.body));
}
