import { invoke } from './tauri';
import { withLocalEndpoint } from './http/localEndpoint';

// ───────────────────────────────────────────────
// CosyVoice async job-based API wrapper
// CosyVoice uses /soundTts and /soundClone endpoints
// which return a jobId; the result must be polled via /query.
// ───────────────────────────────────────────────

export interface TtsJobRequest {
  text: string;
  speaker: string;
  speed?: number;
  seed?: number;
}

export interface CloneJobRequest {
  text: string;
  promptAudio: string; // file path on server
  promptText: string;
  speed?: number;
  seed?: number;
  crossLingual?: boolean;
}

export interface JobResponse {
  code: number;
  msg: string;
  data: {
    jobId: number;
  };
}

export interface QueryResponse {
  code: number;
  msg: string;
  data: {
    status: 'running' | 'success' | 'fail';
    data?: {
      filePath?: string;
      msg?: string;
    };
  };
}

export interface CosyVoiceTtsResult {
  audioData: Uint8Array;
  filePath: string;
}

export interface SynthesizeOptions {
  /** AbortSignal to cancel the polling loop */
  signal?: AbortSignal;
  /** Called on every poll tick with elapsed ms and current status */
  onProgress?: (elapsedMs: number, status: string) => void;
}

// ───────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────

async function pollJob(
  baseUrl: string,
  jobId: number | string,
  maxTimeoutMs: number,
  options: SynthesizeOptions = {}
): Promise<CosyVoiceTtsResult> {
  const { signal, onProgress } = options;
  const queryUrl = `${baseUrl.replace(/\/$/, '')}/query`;
  const pollInterval = 1000;
  const start = Date.now();
  /** 服务器无响应的超时阈值 — 超过此时间未收到任何响应则判定为连接断开 */
  const STALE_RESPONSE_TIMEOUT = 60_000; // 60s
  /** 绝对硬限制 — 任务持续超过此时间无论是否 running 都会超时（安全网） */
  const absoluteDeadline = start + Math.max(maxTimeoutMs, 1_800_000); // 至少 30 分钟
  let lastStatus: string | undefined;
  let lastBody: string | undefined;
  let lastResponseTs = Date.now();

  while (true) {
    if (signal?.aborted) {
      throw new Error('用户取消');
    }

    // 安全网：绝对硬限制（极少触发）
    if (Date.now() >= absoluteDeadline) {
      throw new Error(
        `Job timed out after ${Math.round(absoluteDeadline - start)}ms (last status: ${lastStatus ?? 'unknown'}, last response: ${lastBody ?? 'N/A'})`
      );
    }

    // · 只要服务器持续返回正常响应，就不会超时 ·
    // 仅在连续 STALE_RESPONSE_TIMEOUT 毫秒无响应时才报连接断开
    if (Date.now() - lastResponseTs > STALE_RESPONSE_TIMEOUT) {
      throw new Error(
        `连接中断：已连续 ${STALE_RESPONSE_TIMEOUT / 1000}s 未收到服务器响应（上次状态: ${lastStatus ?? 'unknown'}）`
      );
    }

    const queryResult = await invoke<{ status: number; body: string }>('proxy_http_request', {
      req: withLocalEndpoint({
        url: queryUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        bodyJson: { jobId: String(jobId) },
      }),
    });

    // 收到任何响应都重置"无响应"计时器
    lastResponseTs = Date.now();

    if (queryResult.status >= 400) {
      throw new Error(`Job query failed: ${queryResult.status}`);
    }

    const queryData = JSON.parse(queryResult.body) as QueryResponse;
    lastBody = queryResult.body;

    if (queryData.code !== 0) {
      throw new Error(`Job query rejected: ${queryData.msg}`);
    }

    const job = queryData.data;
    lastStatus = job.status;
    const elapsed = Date.now() - start;

    onProgress?.(elapsed, job.status);

    if (job.status === 'success') {
      const filePath = job.data?.filePath;
      if (!filePath) {
        throw new Error('Job succeeded but no filePath returned');
      }

      const base64 = await invoke<string>('read_file_bytes_unrestricted', { path: filePath });
      const binaryString = atob(base64);
      const audioBytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        audioBytes[i] = binaryString.charCodeAt(i);
      }

      return {
        audioData: audioBytes,
        filePath,
      };
    }

    if (job.status === 'fail') {
      const failMsg = (job as any).msg || job.data?.msg || JSON.stringify(job);
      throw new Error(`Job failed: ${failMsg}`);
    }

    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }
}

// ───────────────────────────────────────────────
// Public API
// ───────────────────────────────────────────────

/**
 * Submit a TTS job to CosyVoice and wait for completion.
 */
export async function synthesizeCosyVoiceTTS(
  baseUrl: string,
  req: TtsJobRequest,
  timeoutMs: number = 300_000,
  options: SynthesizeOptions = {}
): Promise<CosyVoiceTtsResult> {
  const url = `${baseUrl.replace(/\/$/, '')}/soundTts`;

  // 1. Submit job
  const submitResult = await invoke<{ status: number; body: string }>('proxy_http_request', {
    req: withLocalEndpoint({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      bodyJson: {
        text: req.text,
        speaker: req.speaker,
        speed: req.speed ?? 1.0,
        seed: req.seed ?? 0,
        param: {},
      },
    }),
  });

  if (submitResult.status >= 400) {
    throw new Error(`TTS job submission failed: ${submitResult.status} ${submitResult.body}`);
  }

  const submitData = JSON.parse(submitResult.body) as JobResponse;
  if (submitData.code !== 0) {
    throw new Error(`TTS job submission rejected: ${submitData.msg}`);
  }

  const jobId = submitData.data.jobId;

  // 2. Poll for result
  return pollJob(baseUrl, jobId, timeoutMs, options);
}

/**
 * Submit a voice clone job to CosyVoice and wait for completion.
 */
export async function synthesizeCosyVoiceClone(
  baseUrl: string,
  req: CloneJobRequest,
  timeoutMs: number = 300_000,
  options: SynthesizeOptions = {}
): Promise<CosyVoiceTtsResult> {
  const url = `${baseUrl.replace(/\/$/, '')}/soundClone`;

  const submitResult = await invoke<{ status: number; body: string }>('proxy_http_request', {
    req: withLocalEndpoint({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      bodyJson: {
        text: req.text,
        promptAudio: req.promptAudio,
        promptText: req.promptText,
        speed: req.speed ?? 1.0,
        seed: req.seed ?? 0,
        param: {
          CrossLingual: req.crossLingual ?? false,
        },
      },
    }),
  });

  if (submitResult.status >= 400) {
    throw new Error(`Clone job submission failed: ${submitResult.status} ${submitResult.body}`);
  }

  const submitData = JSON.parse(submitResult.body) as JobResponse;
  if (submitData.code !== 0) {
    throw new Error(`Clone job submission rejected: ${submitData.msg}`);
  }

  const jobId = submitData.data.jobId;

  // Poll for result
  return pollJob(baseUrl, jobId, timeoutMs, options);
}
