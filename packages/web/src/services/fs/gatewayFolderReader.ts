/**
 * services/fs/gatewayFolderReader.ts —— 浏览器形态的「递归读文件夹」。
 *
 * ⭐ 为什么需要它（v1.0.33 fix-15）：
 *
 *   `useAttachmentPicker.pickFolder()` 以前在浏览器形态直接回一句
 *   「浏览器暂不支持选文件夹」⇒ **这个结论是错的**：
 *   gateway / sidecar 就跑在**同一台机器**上，而
 *   `list_directory` / `read_text_file` / `read_file_binary` 全是
 *   **gateway 托管命令**（浏览器形态可达）⇒ 浏览器完全能把一个目录
 *   递归读成附件。
 *
 *   实测（2026-10-22）：`POST /api/tauri/list_directory {path:'C:\\Users\\devuser'}`
 *   → 200，48 个子目录（绝对路径）。
 *
 * ## 与 Tauri 版的语义对齐
 *
 * | 维度 | Tauri 版（`@tauri-apps/plugin-fs`） | 本文件（gateway） |
 * |---|---|---|
 * | 递归 | BFS | BFS（同样） |
 * | 深度上限 | `maxDepth`（默认 6） | 同 |
 * | 文件数上限 | `maxFiles`（默认 200） | 同 |
 * | 噪音跳过 | `node_modules` / `.git` / 各类缓存目录 | 同（同一份名单） |
 * | 图片 | `readFile` → base64 data URL | `read_file_binary` → base64 data URL |
 * | 文本 | `readFile` → UTF-8 | `read_text_file` → UTF-8 |
 * | 二进制 | 空内容（走旧「写盘 + read 工具」兜底） | 同 |
 *
 * ⭐ 附件的 **wire format 完全一致** ⇒ `attachmentToContentBlock()`
 *   （onion L2 唯一翻译点）不用改，两种形态产出同一种 Attachment。
 */
import { invoke } from '../tauri';
import { joinDirectoryPath } from './directoryPicker';
import type { Attachment } from '../../hooks/useAttachmentPicker';

/** `list_directory` 的返回项（sidecar `FsEntry`，snake_case）。 */
interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  extension: string | null;
}

/** 与 Tauri 版 `FOLDER_SKIP_NAMES` **同一份**噪音名单。 */
const SKIP_NAMES = new Set([
  'node_modules', '.git', '.svn', '.hg',
  '.DS_Store', 'Thumbs.db', '__pycache__',
  '.next', '.nuxt', '.cache', '.turbo', '.parcel-cache',
  'dist', 'build', 'target', '.venv', 'venv', '.idea', '.vscode',
]);

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const TEXT_EXT_RE = /\.(txt|md|markdown|json|ya?ml|log|csv|tsv|xml|html|css|js|ts|tsx|jsx|py|rs|go|java|c|cpp|h|hpp|sh|sql|ini|toml)$/i;

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_FILES = 200;

function newAttachmentId(): string {
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 读单个文件 → 附件（图片走 base64，文本走 UTF-8，二进制只留元信息）。 */
async function readGatewayFileAsAttachment(
  root: string,
  fileName: string,
): Promise<Attachment> {
  // ⭐ 用 `{ root, path }`（fs 族的契约形状）⇒ 顺带拿到 sidecar 的越界防护。
  if (IMAGE_EXT_RE.test(fileName)) {
    const base64 = await invoke<string>('read_file_binary', { root, path: fileName });
    const ext = fileName.split('.').pop()?.toLowerCase() || 'png';
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    return {
      id: newAttachmentId(),
      name: fileName,
      mime,
      size: base64.length,
      data: `data:${mime};base64,${base64}`,
      isImage: true,
    };
  }
  if (TEXT_EXT_RE.test(fileName)) {
    const text = await invoke<string>('read_text_file', { root, path: fileName });
    return {
      id: newAttachmentId(),
      name: fileName,
      mime: 'text/plain',
      size: text.length,
      data: text,
      isImage: false,
    };
  }
  return {
    id: newAttachmentId(),
    name: fileName,
    mime: 'application/octet-stream',
    size: 0,
    data: '',
    isImage: false,
  };
}

/**
 * 递归把一个目录读成附件数组（浏览器形态专用）。
 *
 * @param folderPath 目录的**绝对路径**（目录浏览器给的）
 */
export async function readGatewayFolderAsAttachments(
  folderPath: string,
  options: { maxDepth?: number; maxFiles?: number } = {},
): Promise<Attachment[]> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const out: Attachment[] = [];

  // BFS（与 Tauri 版一致）—— 用队列而不是递归，避免深目录爆栈。
  const queue: Array<{ path: string; depth: number }> = [{ path: folderPath, depth: 0 }];

  while (queue.length > 0) {
    if (out.length >= maxFiles) break;
    const { path: dirPath, depth } = queue.shift()!;
    if (depth > maxDepth) continue;

    let entries: FsEntry[];
    try {
      // ⭐ `{ root, path: '.' }` —— fs 族契约形状（顺带拿越界防护）。
      const result = await invoke<FsEntry[]>('list_directory', { root: dirPath, path: '.' });
      entries = Array.isArray(result) ? result : [];
    } catch (err) {
      console.warn('[gatewayFolderReader] list_directory failed:', dirPath, err);
      continue;
    }

    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (SKIP_NAMES.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.env') continue;

      const childPath = joinDirectoryPath(dirPath, entry.name);
      if (entry.is_dir) {
        if (depth < maxDepth) queue.push({ path: childPath, depth: depth + 1 });
        continue;
      }
      try {
        out.push(await readGatewayFileAsAttachment(dirPath, entry.name));
      } catch (err) {
        console.warn('[gatewayFolderReader] skip unreadable file:', childPath, err);
      }
    }
  }

  if (out.length >= maxFiles) {
    console.warn(
      `[gatewayFolderReader] folder truncated at ${maxFiles} files (maxDepth=${maxDepth}).`,
    );
  }
  return out;
}
