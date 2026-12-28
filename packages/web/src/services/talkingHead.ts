import { invoke } from './tauri';
import type { ModelEntry } from './llm';
import { resolveEntryApiKey } from './llm';
import { withLocalEndpoint } from './http/localEndpoint';

// ── Types ──

export type VideoModelType = 'wav2lip' | 'musetalk' | 'latentsync' | 'flashhead';

export interface VideoGenRequest {
  modelType: VideoModelType;
  imagePath: string;
  audioPath: string;
  params?: Record<string, unknown>;
}

export interface VideoGenResponse {
  videoUrl: string;
  duration?: number;
  resolution?: string;
}

interface ProxyFileField {
  fieldName: string;
  fileName: string;
  contentType: string;
  /** Let Rust read the file from disk (avoids large binary IPC payloads) */
  filePath: string;
}

interface ProxyHttpRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  bodyJson?: Record<string, unknown>;
  formFields?: [string, string][];
  fileField?: ProxyFileField;
  /**
   * ⭐ v1.0.34 ——「本地端点」标记（由 `withLocalEndpoint` **自动**注入）。
   *
   * `true` ⇒ sidecar 只额外放行 loopback（本地模型端点）；
   * 云元数据与私网 LAN IP 照旧拒绝；公网 URL 拿不到这个标记。
   */
  localEndpoint?: boolean;
}

// ── Hailuo polling constants ──

/** Interval between hailuo status polls (5 seconds) */
export const HAILUO_POLL_INTERVAL_MS = 5000;
/** Total timeout for hailuo polling (5 minutes) */
export const HAILUO_POLL_TIMEOUT_MS = 300_000;

interface ProxyHttpResponse {
  status: number;
  body: string;
}

/**
 * Perform a CORS-free HTTP GET request via the Tauri Rust HTTP proxy.
 *
 * Local model bridges run on dynamic ports (e.g., 40007). Using browser
 * `fetch()` from the Vite dev server (port 6001) is blocked by CORS
 * because these bridges don't send `Access-Control-Allow-Origin` headers.
 *
 * This function routes the request through the Tauri backend (`proxy_http_request`
 * IPC command), which is not subject to browser CORS. The Rust proxy reads the
 * response and returns it as a structured `{ status, body }` object.
 *
 * Returns `null` on transient errors (network hiccup, model not started) so
 * callers can implement polling/retry loops without try/catch noise.
 */
export async function proxyHttpGet<T = any>(url: string): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const result = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: withLocalEndpoint({ url, method: 'GET' }) satisfies ProxyHttpRequest,
    });
    if (result.status >= 200 && result.status < 300) {
      return { ok: true, data: JSON.parse(result.body) as T };
    }
    return {
      ok: false,
      error: `HTTP ${result.status}: ${result.body?.slice(0, 200)}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── API adapter ──

/**
 * Call a video model to generate a talking head video.
 *
 * Uses the Tauri Rust HTTP proxy (invoke) instead of direct browser fetch()
 * to bypass CORS restrictions. The Rust proxy supports multipart form data
 * with file uploads and has a 10-minute timeout for long-running generation.
 *
 * @param modelType - 模型类型：wav2lip, musetalk, latentsync, flashhead
 * @param imagePath - 图片路径或视频路径（视频形象模式）
 * @param audioPath - 音频文件路径
 * @param quality - 质量模式
 * @param baseUrl - 模型服务地址
 * @param extraParams - 额外模型参数
 * @param isVideoAvatar - 是否为视频形象模式（使用 video_reference 而非 image）
 */
export async function callVideoModel(
  modelType: VideoModelType,
  imagePath: string,
  audioPath: string,
  quality: 'draft' | 'normal' | 'high',
  baseUrl?: string,
  extraParams?: Record<string, string>,
  isVideoAvatar = false,
  /** Client-generated task ID for progress polling via /progress endpoint */
  clientTaskId?: string,
): Promise<VideoGenResponse> {
  const base = baseUrl?.replace(/\/$/, '') ?? '';
  const endpoint = clientTaskId
    ? `${base}/video_generate?ctid=${clientTaskId}`
    : `${base}/video_generate`;

  // Build request for Rust proxy — passes the image/video path so Rust reads
  // the file from disk, avoiding large JSON-serialized binary in IPC.
  const formFields: [string, string][] = [
    ['audio_path', audioPath],
    ['quality', quality],
    ['model_type', modelType],
  ];

  // 视频形象模式：添加 video_reference 参数
  if (isVideoAvatar) {
    formFields.push(['video_reference', 'true']);
  }

  // Append extra model params (bbox_shift, inference_steps, etc.)
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      formFields.push([key, value]);
    }
  }

  const req: ProxyHttpRequest = {
    url: endpoint,
    method: 'POST',
    formFields,
    fileField: {
      // Always use 'image' as the multipart field name — the local model
      // bridge validates against 'image' (not 'video') and returns 400
      // "Missing image or audio_path" when the field name differs.
      fieldName: 'image',
      fileName: imagePath.split('/').pop() || (isVideoAvatar ? 'reference.mp4' : 'image.png'),
      contentType: isVideoAvatar ? 'video/mp4' : 'image/png',
      filePath: imagePath,
    },
  };

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      console.log(
        `[callVideoModel] retry ${attempt + 1}/4 after ${attempt * 2}s...`,
      );
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
    try {
      const result = await invoke<ProxyHttpResponse>('proxy_http_request', {
        // ⭐ 本地视频模型（MuseTalk / FeatherTalk）在 127.0.0.1 ⇒ 带「本地端点」标记。
        req: withLocalEndpoint(req),
      });
      lastError = null;

      if (result.status >= 400) {
        let detail = result.body;
        try {
          const bodyJson = JSON.parse(result.body);
          if (bodyJson.error) {
            detail = bodyJson.error;
            const extras: string[] = [];
            if (bodyJson.stderr) extras.push(`[stderr] ${bodyJson.stderr}`);
            if (bodyJson.stdout) extras.push(`[stdout] ${bodyJson.stdout}`);
            if (extras.length) detail += '\n\n' + extras.join('\n');
          }
        } catch {
          // not JSON
        }
        throw new Error(
          `Video generation failed (${result.status}): ${detail}`,
        );
      }

      const data = JSON.parse(result.body);
      return {
        videoUrl: data.video_url || data.videoUrl || data.url,
        duration: data.duration,
        resolution: data.resolution,
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const msg = lastError.message;
      // Retry on connection errors (model still starting up)
      if (
        msg.includes('Connection refused') ||
        msg.includes('HTTP request failed')
      ) {
        continue;
      }
      // All other errors (model errors, bad request, etc.) — don't retry
      throw lastError;
    }
  }

  throw lastError || new Error('Video generation failed after retries');
}

/**
 * Generate a talking head video via remote API.
 */
export async function callRemoteVideoModel(
  baseUrl: string,
  imagePath: string,
  audioPath: string,
  quality: 'standard' | 'high',
): Promise<VideoGenResponse> {
  const endpoint = `${baseUrl.replace(/\/$/, '')}/generate`;

  const { readFile } = await import('@tauri-apps/plugin-fs');
  const imageData = await readFile(imagePath);

  const form = new FormData();
  form.append(
    'image',
    new Blob([imageData], { type: 'image/png' }),
    imagePath.split('/').pop() || 'image.png',
  );
  form.append('audio_path', audioPath);
  form.append('quality', quality);

  let lastError: Error | null = null;
  let response: Response | null = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      console.log(
        `[callRemoteVideoModel] retry ${attempt + 1}/4 after ${attempt * 2}s...`,
      );
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
    try {
      response = await fetch(endpoint, { method: 'POST', body: form });
      lastError = null;
      break;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (lastError.message.includes('Connection refused')) {
        continue;
      }
      throw lastError;
    }
  }

  if (lastError || !response) {
    throw lastError || new Error('Remote video generation failed after retries');
  }

  const bodyText = await response.text();

  if (response.status >= 400) {
    throw new Error(`Remote video generation failed: ${response.status} ${bodyText}`);
  }

  const data = JSON.parse(bodyText);
  return {
    videoUrl: data.video_url || data.videoUrl || data.url,
    duration: data.duration,
    resolution: data.resolution,
  };
}

// ── Local file → base64 data URL helper ──

/**
 * Convert a local file path to a base64 data URL.
 * Uses Tauri's filesystem plugin to read the file from disk and produce a
 * data: URI that MiniMax's API accepts as a first_frame_image value.
 *
 * @param filePath - Absolute path to the image file on disk
 * @returns base64 data URL (e.g. data:image/png;base64,iVBORw0KGgo…)
 */
async function filePathToBase64DataUrl(filePath: string): Promise<string> {
  const { readFile } = await import('@tauri-apps/plugin-fs');

  const uint8 = await readFile(filePath);

  // Detect MIME type from the file extension
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const mime =
    ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' :
    ext === 'webp'                  ? 'image/webp' :
    ext === 'gif'                   ? 'image/gif' :
    ext === 'bmp'                   ? 'image/bmp' :
    /* default */                     'image/png';

  // Chunked conversion avoids stack overflow on large files.
  // Manual for-loop over indices avoids TS2802 (spread on iterable) and is
  // slightly more memory-efficient than Array.from/join.
  let binary = '';
  const CHUNK = 8192;
  for (let i = 0; i < uint8.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, uint8.length);
    for (let j = i; j < end; j++) {
      binary += String.fromCharCode(uint8[j]);
    }
  }
  const base64 = btoa(binary);

  return `data:${mime};base64,${base64}`;
}

/**
 * Call a MiniMax-hailuo video generation model via the Tauri HTTP proxy.
 *
 * Three phases:
 * 1. Submit — POST to /v1/video_generation with prompt and first frame image
 * 2. Poll   — GET /v1/query/video_generation?task_id={id} every 5s until
 *             status is 'Success' (returns file_id) or 'Fail' (throws)
 * 3. Retrieve — GET /v1/files/retrieve?file_id={id} to get the video URL
 *
 * NOTES:
 * - `firstFrameImageUrl` can be: a public URL (https://…), a base64 data URL
 *   (data:image/…;base64,…), or a **local file path**. Local paths are
 *   automatically converted to base64 data URLs inline without an extra
 *   upload step.
 * - Image requirements: JPG/PNG/WebP ≤20 MB, short edge >300 px, aspect
 *   ratio between 2:5 and 5:2.
 *
 * @param entry - The ModelEntry (provides baseUrl, apiKey)
 * @param prompt - Text prompt for what the video should show
 * @param firstFrameImageUrl - URL, data URL, or local file path of the
 *                             first frame image
 * @param params - Additional hailuo-specific parameters (merged into submit
 *                 body — e.g. model, duration, resolution, prompt_optimizer)
 * @returns VideoGenResponse with the video URL
 */
export async function callHailuoVideoModel(
  entry: ModelEntry,
  prompt: string,
  firstFrameImageUrl: string,
  params: Record<string, string> = {},
): Promise<VideoGenResponse> {
  // Normalize the base URL — users may configure the domain root, a base API
  // path, or the full endpoint URL. Strip known suffixes so path appending
  // below always produces the correct URL.
  const rawBase = entry.baseUrl?.replace(/\/$/, '') ?? '';
  const base = rawBase
    .replace(/\/v1\/(video_generation|query\/video_generation|files\/retrieve)$/, '')
    .replace(/\/v1$/, '');
  const apiKey = (resolveEntryApiKey(entry) ?? '').trim();

  if (!apiKey) {
    throw new Error('Hailuo video generation requires an API key');
  }

  // ── Convert local file path to base64 data URL if needed ──
  // MiniMax's API accepts public URLs or base64 data URLs, NOT local file
  // paths. The caller usually passes avatarPath (a local file path), so we
  // convert it automatically before the submit call.
  if (
    firstFrameImageUrl &&
    !firstFrameImageUrl.startsWith('http://') &&
    !firstFrameImageUrl.startsWith('https://') &&
    !firstFrameImageUrl.startsWith('data:')
  ) {
    console.log(`[Hailuo] converting local image to data URL: ${firstFrameImageUrl}`);
    const resolved = await filePathToBase64DataUrl(firstFrameImageUrl);
    firstFrameImageUrl = resolved;
  }

  // ── Phase 1: Submit the video generation task ──

  const submitBody: Record<string, unknown> = {
    model: params.model?.trim() || 'MiniMax-Hailuo-2.3',
    prompt,
  };

  // Include the first frame image if provided.
  // MiniMax I2V API field: first_frame_image accepts public URL or data URL.
  if (firstFrameImageUrl) {
    submitBody.first_frame_image = firstFrameImageUrl;
  }

  // Merge additional hailuo-specific params (e.g., duration, resolution)
  if (params && Object.keys(params).length > 0) {
    for (const [key, value] of Object.entries(params)) {
      submitBody[key] = value;
    }
  }

  const submitResult = await invoke<ProxyHttpResponse>('proxy_http_request', {
    req: withLocalEndpoint({
      url: `${base}/v1/video_generation`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      bodyJson: submitBody,
    }),
  });

  if (submitResult.status >= 400) {
    let detail = submitResult.body;
    try {
      const bodyJson = JSON.parse(submitResult.body);
      if (bodyJson.error) detail = bodyJson.error;
      if (bodyJson.message) detail = bodyJson.message;
    } catch {
      // not JSON
    }
    throw new Error(`Hailuo video submit failed (${submitResult.status}): ${detail}`);
  }

  const submitData = JSON.parse(submitResult.body);

  // Check MiniMax business-level error (base_resp.status_code)
  const baseResp = submitData.base_resp;
  if (baseResp && baseResp.status_code !== undefined && baseResp.status_code !== 0) {
    throw new Error(
      `Hailuo video submit failed (${baseResp.status_code}): ${baseResp.status_msg || 'unknown error'}`,
    );
  }

  const taskId: string | undefined = submitData.task_id;

  if (!taskId) {
    throw new Error(
      `Hailuo video submit response missing task_id: ${submitResult.body}`,
    );
  }

  // ── Phase 2: Poll until complete or timeout ──

  const pollEndpoint = `${base}/v1/query/video_generation`;
  const startTime = Date.now();
  let fileId: string | null = null;

  while (Date.now() - startTime < HAILUO_POLL_TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, HAILUO_POLL_INTERVAL_MS));

    const pollResult = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: withLocalEndpoint({
        url: `${pollEndpoint}?task_id=${encodeURIComponent(taskId)}`,
        method: 'GET',
        headers: { 'Authorization': `Bearer ${apiKey}` },
      }),
    });

    if (pollResult.status >= 400) {
      throw new Error(
        `Hailuo poll failed (${pollResult.status}): ${pollResult.body}`,
      );
    }

    const pollData = JSON.parse(pollResult.body);
    const status: string = pollData.status ?? '';

    if (status === 'Success') {
      fileId = pollData.file_id ?? null;
      break;
    }

    if (status === 'Fail') {
      const errMsg = pollData.error ?? pollData.message ?? 'Unknown error';
      throw new Error(`Hailuo video generation failed: ${errMsg}`);
    }

    // 'Preparing', 'Prepared', 'Processing' — continue polling
  }

  if (!fileId) {
    throw new Error(
      `Hailuo video generation timed out after ${HAILUO_POLL_TIMEOUT_MS / 1000}s`,
    );
  }

  // ── Phase 3: Retrieve the file URL ──
  // MiniMax File API: GET /v1/files/retrieve?file_id={fileId}

  const retrieveResult = await invoke<ProxyHttpResponse>('proxy_http_request', {
    req: withLocalEndpoint({
      url: `${base}/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`,
      method: 'GET',
      headers: { 'Authorization': `Bearer ${apiKey}` },
    }),
  });

  if (retrieveResult.status >= 400) {
    throw new Error(
      `Hailuo file retrieve failed (${retrieveResult.status}): ${retrieveResult.body}`,
    );
  }

  const retrieveData = JSON.parse(retrieveResult.body);
  // MiniMax response: { file: { file_id, download_url, ... }, base_resp: { ... } }
  const videoUrl: string | undefined =
    retrieveData.file?.download_url ||
    retrieveData.download_url ||
    retrieveData.video_url ||
    retrieveData.videoUrl ||
    retrieveData.url;

  if (!videoUrl) {
    throw new Error(
      `Hailuo file retrieve response missing video URL: ${retrieveResult.body}`,
    );
  }

  return {
    videoUrl,
    duration: retrieveData.file?.duration ?? retrieveData.duration,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Plan 13 — Volcengine Ark (Doubao Seedance) video generation dispatcher.
//
// Mirrors callHailuoVideoModel for the Ark API contract:
//   POST {base}/contents/generations/tasks   — submit (returns task_id)
//   GET  {base}/contents/generations/tasks/{task_id}  — poll until succeeded
//   response.content.video_url                — final MP4 URL
//
// To add a new cloud video-gen model, append the model id to the Volcengine
// provider entry in apps/desktop/src/services/llm/catalog.ts — no code
// change needed here.
// ─────────────────────────────────────────────────────────────────────────

/** Default poll interval / total timeout for Volcengine Ark task polling. */
const VOLCENGINE_POLL_INTERVAL_MS = 5_000;
const VOLCENGINE_POLL_TIMEOUT_MS = 25 * 60 * 1000; // 25 min — Seedance can be slow

interface VolcengineTaskResponse {
  id?: string;
  status?: string;
  content?: {
    video_url?: string;
    output?: { video_url?: string };
  };
  video_url?: string;
  output_url?: string;
  output?: { video_url?: string };
}

function extractVideoUrl(task: VolcengineTaskResponse): string | undefined {
  if (task.content) {
    if (typeof task.content === 'object' && task.content.video_url) {
      return task.content.video_url;
    }
    if (Array.isArray(task.content)) {
      for (const item of task.content) {
        if (item && typeof item === 'object' && item.video_url) return item.video_url;
      }
    }
    if (task.content.output?.video_url) return task.content.output.video_url;
  }
  if (task.video_url) return task.video_url;
  if (task.output_url) return task.output_url;
  if (task.output?.video_url) return task.output.video_url;
  return undefined;
}

export async function callVolcengineVideoModel(
  entry: ModelEntry,
  prompt: string,
  firstFrameImageUrl: string,
  params: Record<string, string> = {},
): Promise<VideoGenResponse> {
  const rawBase = entry.baseUrl?.replace(/\/$/, '') ?? '';
  // Ark base URL may be the domain root, the /api/v3 path, or the full
  // endpoint — strip suffixes so path appending below always produces a
  // valid {base}/contents/generations/tasks URL.
  const base = rawBase.replace(/\/contents\/generations\/tasks.*$/, '').replace(/\/api\/v3$/, '');
  const apiKey = (resolveEntryApiKey(entry) ?? '').trim();

  if (!apiKey) {
    throw new Error('Volcengine video generation requires an API key (ARK_API_KEY)');
  }

  // ── Convert local image path to data URL if needed ──
  if (
    firstFrameImageUrl &&
    !firstFrameImageUrl.startsWith('http://') &&
    !firstFrameImageUrl.startsWith('https://') &&
    !firstFrameImageUrl.startsWith('data:')
  ) {
    console.log(`[Volcengine] converting local image to data URL: ${firstFrameImageUrl}`);
    const resolved = await filePathToBase64DataUrl(firstFrameImageUrl);
    firstFrameImageUrl = resolved;
  }

  // ── Build request body ──
  // Plan 13 — model id comes from params.model (selected in UI dropdown) or
  // entry.defaultModel. ratio / duration / resolution are forwarded as-is.
  const modelId = params.model?.trim() || entry.defaultModel || '';
  if (!modelId) {
    throw new Error('Volcengine video generation requires a model id');
  }

  // Ark API accepts either text-only or text+image content.
  const contentArr: Array<Record<string, unknown>> = [{ type: 'text', text: prompt || ' ' }];
  if (firstFrameImageUrl) {
    contentArr.push({
      type: 'image_url',
      image_url: { url: firstFrameImageUrl },
    });
  }

  const submitBody: Record<string, unknown> = {
    model: modelId,
    content: contentArr,
  };
  // Optional forwardable params: ratio, duration, resolution, watermark,
  // seed, generate_audio. Ark accepts these at the top level.
  for (const key of ['ratio', 'duration', 'resolution', 'watermark', 'seed', 'generate_audio']) {
    if (params[key] !== undefined && params[key] !== '') {
      submitBody[key] = key === 'watermark' ? params[key] === 'true' : params[key];
    }
  }

  // ── Phase 1: submit ──
  const submitResult = await invoke<ProxyHttpResponse>('proxy_http_request', {
    req: withLocalEndpoint({
      url: `${base}/contents/generations/tasks`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      bodyJson: submitBody,
    }),
  });

  if (submitResult.status >= 400) {
    let detail = submitResult.body;
    try {
      const bodyJson = JSON.parse(submitResult.body);
      if (bodyJson.error?.message) detail = bodyJson.error.message;
      else if (bodyJson.message) detail = bodyJson.message;
    } catch { /* not JSON */ }
    throw new Error(`Volcengine video submit failed (${submitResult.status}): ${detail}`);
  }

  const submitData = JSON.parse(submitResult.body) as VolcengineTaskResponse;
  const taskId = submitData.id;
  if (!taskId) {
    throw new Error(`Volcengine submit response missing task id: ${submitResult.body}`);
  }

  // ── Phase 2: poll ──
  const startTime = Date.now();
  let lastTask: VolcengineTaskResponse | null = null;
  while (Date.now() - startTime < VOLCENGINE_POLL_TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, VOLCENGINE_POLL_INTERVAL_MS));

    const pollResult = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: withLocalEndpoint({
        url: `${base}/contents/generations/tasks/${encodeURIComponent(taskId)}`,
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      }),
    });

    if (pollResult.status >= 400) {
      throw new Error(`Volcengine poll failed (${pollResult.status}): ${pollResult.body}`);
    }

    lastTask = JSON.parse(pollResult.body) as VolcengineTaskResponse;
    const status = (lastTask.status ?? '').toLowerCase();
    if (status === 'succeeded' || status === 'success' || status === 'completed') {
      break;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
      throw new Error(`Volcengine video task ended with status=${status}: ${pollResult.body}`);
    }
  }

  if (!lastTask) {
    throw new Error('Volcengine poll returned no response');
  }
  const status = (lastTask.status ?? '').toLowerCase();
  if (status !== 'succeeded' && status !== 'success' && status !== 'completed') {
    throw new Error(`Volcengine video generation timed out after ${VOLCENGINE_POLL_TIMEOUT_MS / 1000}s`);
  }

  const videoUrl = extractVideoUrl(lastTask);
  if (!videoUrl) {
    throw new Error(`Volcengine task succeeded but response missing video_url: ${JSON.stringify(lastTask)}`);
  }

  return { videoUrl };
}
