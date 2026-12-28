/**
 * skillSourceReader.ts —— 「把本地文件夹 / 技能包读成技能文件清单」的 IO 层。
 *
 * ## 为什么走 `invoke` 而不是 `@tauri-apps/plugin-fs`
 *
 * `list_directory` / `read_text_file` / `read_file_binary` 全是 **gateway 托管命令**
 * ⇒ 桌面端与浏览器端**同一条代码路径**（浏览器端靠会话 cookie 打到同机的 sidecar，
 * 实测 `list_directory` 能返回本机目录的绝对路径 —— 见
 * `services/fs/directoryPicker.ts` 头部注释）。用原生 plugin-fs 就只剩桌面端可用。
 *
 * ## 与 `services/fs/gatewayFolderReader.ts` 的关系
 *
 * 那个文件把目录读成**聊天附件**（图片 → base64 data URL、二进制 → 空内容），
 * 语义与这里不同（这里要的是「技能文件正文」：文本文件全文 + 二进制只记录跳过）。
 * ⇒ 不合并，但**跳过名单与遍历口径保持一致**（BFS、深度上限、噪音目录）。
 *
 * ⚠️ 所有读取都用 `{ root: 当前目录, path: 文件名 }` 这个契约形状 ——
 *   sidecar 的 `resolvePath` 会断言目标落在 root 之内（越界防护），
 *   这是白拿的一道安全边界，别改成传绝对路径。
 */

import { invoke } from '../tauri';
import { joinDirectoryPath, parentDirectoryPath } from '../fs/pathUtils';
import {
  isNoisePath,
  looksLikeTextFile,
  normalizeRelPath,
  type SkillSourceFile,
} from './skillInstallPlan';

/** `list_directory` 的返回项（sidecar `FsEntry`，**snake_case**）。 */
interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  extension: string | null;
}

export interface ReadFolderResult {
  /** 相对**被选目录**的路径清单（`posix` 分隔符）。 */
  files: SkillSourceFile[];
  /** 读到了但没装进来的东西 + 原因（给用户看的）。 */
  skipped: string[];
}

export interface ReadFolderOptions {
  /** 最大深度（默认 6，与 `gatewayFolderReader` 对齐）。 */
  maxDepth?: number;
  /** 最多读多少个文件（默认 300 —— 技能不该有上千个文件）。 */
  maxFiles?: number;
  /** 最多读多少 KB 单个文件（默认 1024 KB）。 */
  maxFileKb?: number;
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_FILES = 300;
const DEFAULT_MAX_FILE_KB = 1024;

/** 列一个目录（`{root: dir, path: '.'}` ⇒ sidecar 解析成 dir 自身）。 */
async function listDirectory(dir: string): Promise<FsEntry[]> {
  const result = await invoke<FsEntry[]>('list_directory', { root: dir, path: '.' });
  return Array.isArray(result) ? result : [];
}

/** 读一个文本文件（相对它所在的目录，白拿 root 越界防护）。 */
async function readTextFile(dir: string, name: string): Promise<string> {
  return invoke<string>('read_text_file', { root: dir, path: name });
}

/**
 * 递归把一个目录读成技能文件清单（路径相对被选目录）。
 *
 * 读不到的子目录 / 文件**不中断整个安装**（记进 `skipped` 并在 UI 里如实列出），
 * 但「一个文件都没读到」由调用方判定为失败 —— 静默装个空技能比报错更糟。
 */
export async function readSkillFilesFromFolder(
  folderPath: string,
  options: ReadFolderOptions = {},
): Promise<ReadFolderResult> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileKb = options.maxFileKb ?? DEFAULT_MAX_FILE_KB;
  const maxBytes = maxFileKb * 1024;

  const files: SkillSourceFile[] = [];
  const skipped: string[] = [];

  // BFS（与 gatewayFolderReader 同一口径）—— 队列而不是递归，避免深目录爆栈。
  const queue: Array<{ dir: string; relDir: string; depth: number }> = [
    { dir: folderPath, relDir: '', depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: FsEntry[];
    try {
      entries = await listDirectory(current.dir);
    } catch (err) {
      skipped.push(`${current.relDir || '.'}（目录读取失败：${errorText(err)}）`);
      continue;
    }

    for (const entry of entries) {
      const relPath = current.relDir ? `${current.relDir}/${entry.name}` : entry.name;
      if (isNoisePath(relPath)) continue;

      if (entry.is_dir) {
        if (current.depth >= maxDepth) {
          skipped.push(`${relPath}（超过 ${maxDepth} 层，未展开）`);
          continue;
        }
        queue.push({
          dir: joinDirectoryPath(current.dir, entry.name),
          relDir: relPath,
          depth: current.depth + 1,
        });
        continue;
      }

      if (files.length >= maxFiles) {
        skipped.push(`${relPath}（超过 ${maxFiles} 个文件上限）`);
        continue;
      }
      if (!looksLikeTextFile(relPath)) {
        skipped.push(`${relPath}（二进制文件，技能安装只搬文本文件）`);
        continue;
      }
      if (typeof entry.size === 'number' && entry.size > maxBytes) {
        skipped.push(`${relPath}（${Math.round(entry.size / 1024)} KB，超过单文件上限 ${maxFileKb} KB）`);
        continue;
      }

      try {
        const content = await readTextFile(current.dir, entry.name);
        files.push({ path: normalizeRelPath(relPath), content: String(content ?? '') });
      } catch (err) {
        skipped.push(`${relPath}（读取失败：${errorText(err)}）`);
      }
    }
  }

  return { files, skipped };
}

/**
 * 读一个**绝对路径文件**的字节（base64 → `Uint8Array`）。
 *
 * 用于 `.zip`：sidecar 只有 `read_file_binary`（返回 base64），没有「解压」命令，
 * 所以解压在渲染层做（见 `skillZipReader.ts`）。
 */
export async function readFileBytes(absPath: string): Promise<Uint8Array> {
  const parent = parentDirectoryPath(absPath);
  if (!parent) throw new Error(`无法解析文件所在目录：${absPath}`);
  // `{ root: 父目录, path: 文件名 }` —— fs 族契约形状（白拿 root 越界防护）。
  const name = absPath.slice(parent.length).replace(/^[\\/]+/, '');
  if (!name) throw new Error(`无法解析文件名：${absPath}`);
  const base64 = await invoke<string>('read_file_binary', { root: parent, path: name });
  return decodeBase64(String(base64 ?? ''));
}

/** base64 → 字节（`atob` 在浏览器 / WebView / Node 18+ 都有）。 */
export function decodeBase64(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
