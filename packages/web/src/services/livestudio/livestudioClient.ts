/**
 * v1.0.26 — clawdao-live-studio 薄壳 client（ADR-028）。
 *
 * ClawDao 消费但不拥有 B2 舞台 / C3 录播：渲染层经 HTTP 直连
 * live-studio（CSP connect-src 已放行 http://localhost:* / 127.0.0.1:*），
 * liveact-server 对接、WebCodecs 渲染、ffmpeg 合成全部归属 live-studio。
 *
 * 与 live-studio 仓 clients/http-client.ts 保持同构；接口变更先改 live-studio。
 *
 * ⭐ 2026-12-26 —— 桌面端（Tauri）走 **Tauri HTTP Proxy**（`invoke('proxy_http_request')`），
 *   不再用浏览器 `fetch()` 直打 `127.0.0.1:18794`：
 *   1. live-studio 是**外部应用**（默认未启动）⇒ 浏览器直连必然在 WebView 控制台
 *      刷一串红字 `Failed to load resource: Could not connect to the server`；
 *      走代理后连接失败只是一条命令报错（由调用方显式降级），不污染控制台；
 *   2. 本地进程 HTTP 桥接一律走 Tauri HTTP Proxy（global-dev-rules §8）。
 *   浏览器形态（无 Tauri）保持原 `fetch` 实现。
 */

import { invoke, isTauriMode } from '../tauri';
import { withLocalEndpoint } from '../http/localEndpoint';

export interface LiveStudioHealth {
  ok: boolean;
  service: string;
  version: string;
  uptime_s: number;
  liveact_reachable: boolean;
  video_factory_reachable: boolean;
}

export interface StageInfo {
  reachable: boolean;
  liveact: {
    backend: string;
    version: string;
    gpu: boolean;
    max_resolution?: string;
    supports_viseme: boolean;
  } | null;
  local_gpu: { tier: 'nvidia' | 'apple' | 'none'; name?: string; detail?: string };
  error?: string;
}

export interface StageVideoChunk {
  session_id: string;
  seq: number;
  frame_base64: string;
  mime_type: string;
  width: number;
  height: number;
  is_keyframe: boolean;
}

export interface RecordingItem {
  recording_id: string;
  session_id: string;
  employee_id?: string;
  trigger: 'manual' | 'auto';
  started_at: string;
  ended_at?: string;
  duration_ms?: number;
  files: { mp4?: string; srt?: string; json?: string };
  status: 'recording' | 'composing' | 'completed' | 'failed';
  error?: string;
  file_url?: string;
}

export const DEFAULT_LIVE_STUDIO_URL = 'http://127.0.0.1:18794';

let baseUrl = DEFAULT_LIVE_STUDIO_URL;

export function setLiveStudioBaseUrl(url: string): void {
  baseUrl = url.replace(/\/+$/, '');
}

export function getLiveStudioBaseUrl(): string {
  return baseUrl;
}

interface ProxyHttpResponse {
  status: number;
  body: string;
}

/** Tauri 代理分支：与本文件原来的 `getJson` / `sendJson` 返回同一类型、抛同形错误。 */
async function requestViaProxy<T>(
  method: string,
  url: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const base = body === undefined ? { url, method } : { url, method, bodyJson: body };
  let res: ProxyHttpResponse;
  try {
    res = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: withLocalEndpoint(base as { url: string }),
    });
  } catch (e) {
    // 连接被拒 / 超时（live-studio 未启动）：只归约为一句可读原因，不刷网络错误。
    throw new Error(e instanceof Error ? e.message : String(e));
  }
  let data: (T & { error?: string }) | null = null;
  try {
    data = JSON.parse(res.body) as (T & { error?: string }) | null;
  } catch {
    data = null;
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(data?.error ?? `live-studio ${path} failed: ${res.status}`);
  }
  if (data === null) throw new Error(`live-studio ${path} returned an unparsable body`);
  return data as T;
}

async function getJson<T>(path: string): Promise<T> {
  if (isTauriMode()) {
    return requestViaProxy<T>('GET', `${baseUrl}${path}`, path);
  }
  const res = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10_000) });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `live-studio ${path} failed: ${res.status}`);
  return data as T;
}

async function sendJson<T>(method: string, path: string, body: unknown): Promise<T> {
  if (isTauriMode()) {
    return requestViaProxy<T>(method, `${baseUrl}${path}`, path, body);
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `live-studio ${path} failed: ${res.status}`);
  return data as T;
}

// ——— 健康 ———

export function liveStudioHealth(): Promise<LiveStudioHealth> {
  return getJson('/health');
}

// ——— B2 舞台 ———

export function stageInfo(): Promise<StageInfo> {
  return getJson('/api/v1/stage/info');
}

export function stageSetAvatar(
  sessionId: string,
  photoBase64: string,
  mimeType: string,
  avatarId?: string,
): Promise<{ session_id: string; avatar: { avatar_id: string; width: number; height: number } }> {
  return sendJson('POST', '/api/v1/stage/avatar', {
    session_id: sessionId,
    photo_base64: photoBase64,
    mime_type: mimeType,
    avatar_id: avatarId,
  });
}

export async function stagePushAudio(
  sessionId: string,
  pcmBase64: string,
  sampleRate = 16000,
  attachViseme = true,
): Promise<StageVideoChunk[]> {
  const r = await sendJson<{ chunks: StageVideoChunk[] }>('POST', '/api/v1/stage/audio', {
    session_id: sessionId,
    pcm_base64: pcmBase64,
    sample_rate: sampleRate,
    attach_viseme: attachViseme,
  });
  return r.chunks;
}

export function stageReset(sessionId: string): Promise<{ ok: boolean }> {
  return sendJson('POST', '/api/v1/stage/reset', { session_id: sessionId });
}

// ——— C3 录播 ———

export function listRecordings(): Promise<{ workspace: string; recordings: RecordingItem[] }> {
  return getJson('/api/v1/recordings');
}

export function startRecording(
  sessionId: string,
  opts: { employee_id?: string; attempt_count?: number } = {},
): Promise<RecordingItem> {
  return sendJson('POST', '/api/v1/recordings/start', { session_id: sessionId, ...opts });
}

export function stopRecording(recordingId: string): Promise<RecordingItem> {
  return sendJson('POST', '/api/v1/recordings/stop', { recording_id: recordingId });
}

export function setAutoRecordingDisabled(
  sessionId: string,
  disabled: boolean,
): Promise<{ ok: boolean; auto_disabled: boolean }> {
  return sendJson('POST', '/api/v1/recordings/auto-config', {
    session_id: sessionId,
    auto_disabled: disabled,
  });
}

export function getWorkspace(): Promise<{ workspace: string }> {
  return getJson('/api/v1/recordings/workspace');
}

export function setWorkspace(workspace: string): Promise<{ ok: boolean; workspace: string }> {
  return sendJson('PUT', '/api/v1/recordings/workspace', { workspace });
}

/** PCM Int16 → base64（与 live-studio stage/audio 契约一致） */
export function pcmInt16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(bin);
}
