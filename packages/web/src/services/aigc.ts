import { invoke } from './tauri';
import type { PinoLogLine } from '@clawdao/shared-utils';
import { withLocalEndpoint } from './http/localEndpoint';

export interface ModelPackage {
  id: string;
  name: string;
  version: string;
  title: string;
  description: string;
  path: string;
  functions: string[];
  config: {
    name: string;
    version: string;
    title: string;
    description: string;
    entry: string;
    deviceDescription?: string;
    platformName?: string;
    platformArch?: string;
    easyServer?: {
      entry: string;
      entryArgs: string[];
      envs: string[];
    };
    functions: string[];
    settings?: Array<{
      name: string;
      type: string;
      title: string;
      default?: string;
      placeholder?: string;
    }>;
  };
}

export interface ModelInstance {
  id: string;
  name: string;
  status: 'idle' | 'starting' | 'running' | 'ready' | 'activating' | 'running-task' | 'stopping' | 'error' | 'stopped';
  pid?: number;
  port?: number;
  logPath?: string;
  startedAt?: string;
  healthCheckedAt?: string;
}

// ───────────────────────────────────────────────
// Video 本地模型推理调用
// ───────────────────────────────────────────────

export interface TTSRequest {
  text: string;
  speaker?: string;
  speed?: number;
  language?: string;
}

export interface TTSResponse {
  audioUrl: string;
  duration?: number;
  sampleRate?: number;
}

/**
 * 调用本地 TTS 模型服务进行语音合成
 * @param baseUrl 本地模型服务地址，如 http://127.0.0.1:40000
 */
export async function synthesizeTTS(
  baseUrl: string,
  req: TTSRequest
): Promise<TTSResponse> {
  const url = `${baseUrl.replace(/\/$/, '')}/tts`;

  const result = await invoke<{ status: number; body: string }>('proxy_http_request', {
    req: withLocalEndpoint({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      bodyJson: req,
    }),
  });

  if (result.status >= 400) {
    throw new Error(`TTS request failed: ${result.status} ${result.body}`);
  }

  const data = JSON.parse(result.body);
  return {
    audioUrl: data.audio_url || data.audioUrl || data.url,
    duration: data.duration,
    sampleRate: data.sample_rate || data.sampleRate,
  };
}

/**
 * 调用本地 TTS 模型服务进行语音克隆（参考音频模式）
 */
export async function cloneVoice(
  baseUrl: string,
  text: string,
  referenceAudio: Uint8Array,
  referenceText?: string
): Promise<TTSResponse> {
  const url = `${baseUrl.replace(/\/$/, '')}/voice_clone`;

  const result = await invoke<{ status: number; body: string }>('proxy_http_request', {
    req: withLocalEndpoint({
      url,
      method: 'POST',
      headers: {},
      formFields: [
        ['text', text],
        ...(referenceText ? [['reference_text', referenceText]] : []),
      ],
      fileField: {
        fieldName: 'reference_audio',
        fileName: 'reference.wav',
        contentType: 'audio/wav',
        data: Array.from(referenceAudio),
      },
    }),
  });

  if (result.status >= 400) {
    throw new Error(`Voice clone request failed: ${result.status} ${result.body}`);
  }

  const data = JSON.parse(result.body);
  return {
    audioUrl: data.audio_url || data.audioUrl || data.url,
    duration: data.duration,
    sampleRate: data.sample_rate || data.sampleRate,
  };
}

/**
 * 扫描模型目录
 */
export async function scanModels(): Promise<ModelPackage[]> {
  return invoke<ModelPackage[]>('aigc_scan_models');
}

/**
 * 启动模型服务
 */
export async function startModel(pkg: ModelPackage): Promise<ModelInstance> {
  return invoke<ModelInstance>('aigc_start_model', { package: pkg });
}

/**
 * 停止模型服务
 */
export async function stopModel(id: string): Promise<void> {
  return invoke('aigc_stop_model', { id });
}

/**
 * 获取模型实例状态
 */
export async function getModelStatus(id: string): Promise<ModelInstance | null> {
  return invoke<ModelInstance | null>('aigc_get_model_status', { id });
}

/**
 * 列出所有模型实例
 */
export async function listInstances(): Promise<ModelInstance[]> {
  return invoke<ModelInstance[]>('aigc_list_instances');
}

/**
 * 获取模型服务日志（结构化 JSON）
 */
export async function getModelLogs(id: string, lines: number = 100): Promise<PinoLogLine[]> {
  return invoke<PinoLogLine[]>('aigc_get_logs', { id, lines });
}

/**
 * 健康检查模型服务
 */
export async function healthCheckModel(id: string): Promise<boolean> {
  return invoke<boolean>('aigc_health_check', { id });
}
