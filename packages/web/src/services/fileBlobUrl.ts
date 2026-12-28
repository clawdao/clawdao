/**
 * fileBlobUrl.ts
 *
 * 将本地文件系统路径转换为浏览器可访问的 blob URL。
 *
 * Tauri v2 的 `convertFileSrc` + `assetProtocol` 在 macOS 上存在已知的
 * scope 解析问题，对绝对路径频繁返回 403。此工具通过 `@tauri-apps/plugin-fs`
 * 的 `readFile` 将文件读入内存后创建 blob URL，完全绕过 asset 协议限制。
 *
 * 适用场景：音频、图片、小体积本地文件。大视频/3D 模型建议仍尝试 `convertFileSrc`
 * 或流式方案，避免内存占用。
 */
import { invoke } from './tauri';

const AUDIO_MIME_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.weba': 'audio/webm',
};

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
};

const VIDEO_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
};

function getMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  const ext = Object.keys(AUDIO_MIME_TYPES).find((e) => lower.endsWith(e));
  if (ext) return AUDIO_MIME_TYPES[ext];
  const imgExt = Object.keys(IMAGE_MIME_TYPES).find((e) => lower.endsWith(e));
  if (imgExt) return IMAGE_MIME_TYPES[imgExt];
  const vidExt = Object.keys(VIDEO_MIME_TYPES).find((e) => lower.endsWith(e));
  if (vidExt) return VIDEO_MIME_TYPES[vidExt];
  return 'application/octet-stream';
}

/** 活跃 blob URL → 原始文件路径 的映射，用于调试和去重 */
const activeUrls = new Map<string, string>();

/**
 * 读取本地文件并创建 blob URL。
 * @param filePath 本地绝对路径
 * @returns blob URL（需调用方在适当时机 revoke）
 */
export async function readFileToBlobUrl(filePath: string): Promise<string> {
  const base64 = await invoke<string>('read_file_bytes_unrestricted', { path: filePath });
  // Decode base64 to Uint8Array
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: getMimeType(filePath) });
  const url = URL.createObjectURL(blob);
  activeUrls.set(url, filePath);
  return url;
}

/**
 * 释放由 `readFileToBlobUrl` 创建的 blob URL。
 * 安全：若传入的是外部 URL（非 blob:），则静默忽略。
 */
export function revokeBlobUrl(url: string | undefined | null): void {
  if (!url || !url.startsWith('blob:')) return;
  URL.revokeObjectURL(url);
  activeUrls.delete(url);
}

/** 调试：打印当前活跃的 blob URL 列表 */
export function listActiveBlobUrls(): { url: string; path: string }[] {
  return Array.from(activeUrls.entries()).map(([url, path]) => ({ url, path }));
}
