/**
 * 统一媒体 ingest 类型定义
 * 被 bilibiliIngest、creatorWorkflow 等模块共享
 */

/**
 * 字幕片段（与 ASR 输出格式一致）
 */
export interface MediaIngestSubtitleSegment {
  start: number;
  end: number;
  text: string;
}

/**
 * 媒体 ingest 结果
 *
 * 用于统一处理 Bilibili URL（subtitle-first）和直接媒体 URL
 */
export interface MediaIngestResult {
  sourceUrl: string;
  /** 平台标识，undefined 表示未知/直接媒体 */
  platform?: 'bilibili' | 'direct' | 'generic';
  /** 视频标题（如果有元信息） */
  title?: string;
  /** 字幕片段数组（秒级时间戳），优先从平台抓取，失败则留空由 ASR 补充 */
  subtitles?: MediaIngestSubtitleSegment[];
  /** 纯文本字幕（用于 LLM 改写） */
  subtitleText?: string;
  /** 媒体直接地址（如果可获取） */
  mediaUrl?: string;
  /** 是否需要下载后才可用于 ASR/视频生成 */
  needsDownload: boolean;
}

import { isBilibiliUrl, ingestBilibiliSubtitleFirst } from './bilibiliIngest';
// ⭐ plan 076 S1.10：toolbox 整体删除，端点并入 sidecar。
//   `proxy_http_request_binary`（Rust `commands/system.rs:483`）的等价物
//   现在是 sidecar 的 `/api/proxy/fetch-binary`。
//   ⚠️ **必须用 `fetchWithAuth`** —— sidecar 路由有 `authMiddleware`，
//   而当年那个 toolbox **没有鉴权** ⇒ 这一步同时是**安全收紧**。
import { fetchWithAuth } from './http/gatewayService';

export interface IngestedMedia {
  url: string;
  fileName: string;
  contentType: string;
  data: Uint8Array;
}

function inferFileName(url: string, contentType: string): string {
  try {
    const parsed = new URL(url);
    const lastSegment = parsed.pathname.split('/').filter(Boolean).pop();
    if (lastSegment && lastSegment.includes('.')) return decodeURIComponent(lastSegment);
  } catch {
    // Fall through to content-type inference.
  }

  const extension = contentType.includes('mpeg') || contentType.includes('mp3')
    ? 'mp3'
    : contentType.includes('mp4')
      ? 'mp4'
      : contentType.includes('wav')
        ? 'wav'
        : contentType.includes('webm')
          ? 'webm'
          : 'bin';
  return `remote-media.${extension}`;
}

export async function inspectMediaUrl(url: string): Promise<MediaIngestResult> {
  const trimmed = url.trim();
  if (isBilibiliUrl(trimmed)) {
    return ingestBilibiliSubtitleFirst(trimmed);
  }
  return {
    sourceUrl: trimmed,
    platform: 'direct',
    mediaUrl: trimmed,
    needsDownload: true,
  };
}

export async function ingestMediaUrl(url: string): Promise<IngestedMedia> {
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    throw new Error('请输入有效的媒体 URL（以 http:// 或 https:// 开头）');
  }

  const result = await fetchWithAuth('/api/proxy/fetch-binary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: trimmed, method: 'GET', headers: {} }),
  }).then(async (r) => ({
    status: r.status,
    data: await r.json().catch(() => ({})),
  }));

  if (result.status >= 400) {
    throw new Error(`媒体 URL 抓取失败 (HTTP ${result.status})`);
  }

  // 后端返回 base64 编码的字节
  const data = new Uint8Array(
    atob(result.data.body || '').split('').map((c) => c.charCodeAt(0))
  );
  if (data.byteLength === 0) {
    throw new Error('媒体 URL 返回空内容');
  }

  const pathContentType = trimmed.toLowerCase().endsWith('.mp3')
    ? 'audio/mpeg'
    : trimmed.toLowerCase().endsWith('.wav')
      ? 'audio/wav'
      : trimmed.toLowerCase().endsWith('.m4a')
        ? 'audio/mp4'
        : trimmed.toLowerCase().endsWith('.mp4')
          ? 'video/mp4'
          : 'application/octet-stream';

  return {
    url: trimmed,
    fileName: inferFileName(trimmed, pathContentType),
    contentType: pathContentType,
    data,
  };
}
