/**
 * hooks/useAttachmentPicker.ts — v1.0.28-pi plan 20 stage 6 +
 * v1.0.30 onion 扩展（folder 递归 enumerate）+
 * v1.0.29 fix-01 / ADR-039 W3（内部拖拽 `addInternalAttachments`）。
 *
 * Shared attachment-picker state + browser / Tauri pickers. Originally
 * split between `CeoChat.handlePickFiles` (Tauri dialog branch) and
 * `CeoChat.readFileForAttachment` (browser FileReader branch); now
 * unified here so both the CEO Chat panel and the multi-agent
 * SessionPanel get identical attachment UX (Plan 20 §12.3.6).
 *
 * v1.0.30 — `pickFolder()` 加 folder 支持。Folder 不走单独的 schema,
 * 而是递归 enumerate 把 sub-file 当 `Attachment` 加进同一 list,
 * 让所有 path 走 onion L2 翻译点 `attachmentToContentBlock()`:
 *   - image  → ContentBlock.image (裸 base64) → provider 看到图
 *   - text   → ContentBlock.text → provider 看到正文
 *   - binary → null content block → 旧"写盘 + read 工具"fallback
 * 这样 folder 跟单文件在 wire format 上完全一致,§10 单一机制不破。
 *
 * ponytail: image / text / binary branches copy the exact data
 * transforms from the original sites — no behavioural change, just a
 * `useState` boundary around them.
 *
 * ⭐ v1.0.39 / plan 182 —— 附件**状态**与**暂存**已分层：
 *   · 本文件 = 「怎么选 / 怎么读」（唯一入口）；
 *   · `useAttachmentDraft.ts` = 「暂存」（状态 + 存储：按会话分桶 / 挂载复原 / 变更即落盘）；
 *   · `useChatDraft.ts` = 「命名空间根」（`clawdao:ceo-chat:` 只拼那一次，与文字草稿共用）。
 *   传 `draftScope`（会话 id）才启用暂存；不传 = 纯内存（老行为）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauriMode } from '../services/tauri';
import { useAttachmentDraft } from './useAttachmentDraft';
import { invoke } from '@/services/tauri';
import { allowFsScope, parentDir } from '../services/fsScope';
import { showAppToast } from '../services/toast';
import type { ClawDaoDragPayload } from '../services/appDock/dragPayload';

/**
 * 拖拽 payload 里的 `path` 是**相对**工作区根的（`list_directory` 就返回
 * 相对路径，见 `src-tauri/src/commands/fs.rs`），而 `@tauri-apps/plugin-fs`
 * 的 `readFile` 只认绝对路径。payload 里的 `rootPath` 正是为这一步准备的。
 */
function joinRoot(root: string, rel: string): string {
  if (rel === '.' || rel === '') return root;
  if (rel.startsWith('/')) return rel;
  return `${root.replace(/\/+$/, '')}/${rel}`;
}

/**
 * 文件夹只发**一条**文本附件：绝对路径 + 顶层条目数，AI 拿到"操作这个
 * 文件夹"的抓手（在里头建文件、按需列目录读子文件）。
 *
 * 早先是"句柄 + 递归展开的每个子文件正文"一起塞进去，拖一个多层的文件夹
 * 进来就是满屏附件：既淹了输入框，也把上下文喂爆，而 AI 真要读哪个文件时
 * 依旧得自己去拿。所以这里**不再递归** —— 让它按需用文件工具去列。
 *
 * 只做一次 `list_directory` 数顶层条目：给个规模感觉，顺带确认这个目录
 * 真的读得到（拖拽 payload 里的路径是相对的，数不出来说明对不上）。
 *
 * 走 `text/plain` → `attachmentToContentBlock()`（onion L2 唯一翻译点），
 * 不引入新 schema。
 */
async function folderHandleAttachment(p: ClawDaoDragPayload): Promise<Attachment> {
  const abs = joinRoot(p.rootPath, p.path);
  const entries = await invoke<Array<{ is_dir: boolean }>>('list_directory', {
    root: p.rootPath,
    path: p.path,
  }).catch(() => [] as Array<{ is_dir: boolean }>);
  const total = entries.length;
  const lines = [
    `[文件夹] ${p.name}`,
    `绝对路径: ${abs}`,
    `顶层条目: ${total}${total > 0 ? '' : '（空文件夹，或路径读不到）'}`,
    '',
    '需要里面的内容时，直接用文件工具在该路径下列目录、按需读取子文件。',
  ];
  return {
    id: `att-folder-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: `${p.name}（文件夹）`,
    mime: 'text/plain',
    size: abs.length,
    data: lines.join('\n'),
    isImage: false,
  };
}

// ponytail: Text files match the original Tauri dialog extension filter
// (a curated set of common LLM-friendly text formats). Adding more
// means a new plan — the existing set covers everything the LLM
// actually ingests in this app.
const TEXT_EXT_RE = /\.(txt|md|markdown|json|ya?ml|log|csv|tsv|xml|html|css|js|ts|tsx|jsx|py|rs|go|java|c|cpp|h|hpp|sh|sql|ini|toml)$/i;

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Image: `data:image/...;base64,...`. Text: raw UTF-8. Binary: empty. */
  data: string;
  isImage: boolean;
}

/** Read a browser `File` into an `Attachment` (image = data URL, text = UTF-8). */
function readFileForAttachment(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const isImage = file.type.startsWith('image/');
    const isText = file.type.startsWith('text/') || TEXT_EXT_RE.test(file.name);
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    if (isImage) {
      reader.onload = () =>
        resolve({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          mime: file.type || 'image/*',
          size: file.size,
          data: typeof reader.result === 'string' ? reader.result : '',
          isImage: true,
        });
      reader.readAsDataURL(file);
    } else if (isText) {
      reader.onload = () =>
        resolve({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          mime: file.type || 'text/plain',
          size: file.size,
          data: typeof reader.result === 'string' ? reader.result : '',
          isImage: false,
        });
      reader.readAsText(file);
    } else {
      resolve({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        data: '',
        isImage: false,
      });
    }
  });
}

/** ponytail: Tauri dialog branch — Uint8Array → base64 → data URL. */
async function readTauriFileAsAttachment(path: string): Promise<Attachment> {
  const fileName = path.split('/').pop() || path.split('\\').pop() || 'file';
  const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(fileName);
  // v1.0.30 收尾 — 先把文件所在目录补进 `tauri-plugin-fs` scope。静态
  // `fs:scope` 白名单不含用户自己的项目目录，readFile 会被 ACL 静默
  // 拒掉（catch 里只 warn，用户看到的就是「拖进去啥也没有」）。见
  // services/fsScope.ts。
  await allowFsScope(parentDir(path));
  const { readFile } = await import('@tauri-apps/plugin-fs');
  if (isImage) {
    const bytes = (await readFile(path)) as Uint8Array;
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    const base64 = btoa(binary);
    const ext = fileName.split('.').pop()?.toLowerCase() || 'png';
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    return {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: fileName,
      mime,
      size: bytes.byteLength,
      data: `data:${mime};base64,${base64}`,
      isImage: true,
    };
  }
  // Text branch — fall back to metadata-only on decode failure.
  let text = '';
  try {
    text = new TextDecoder('utf-8').decode((await readFile(path)) as Uint8Array);
  } catch {
    text = '';
  }
  return {
    id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: fileName,
    mime: text ? 'text/plain' : 'application/octet-stream',
    size: 0,
    data: text,
    isImage: false,
  };
}

/**
 * v1.0.30 — Tauri folder branch。递归 readdir 把 sub-file 当 attachment。
 * 受 `maxDepth` / `maxFiles` 双上限保护,防止误选根目录炸内存。
 *
 * 不引入新 schema：sub-file 仍走 `readTauriFileAsAttachment` → `Attachment` →
 * `attachmentToContentBlock()` (onion L2 唯一翻译点)。folder 跟单文件
 * 在 wire format 上完全一致 (§10 单一机制)。
 *
 * 跳过 node_modules / .git / .DS_Store / dotfiles 等噪音。
 */
const FOLDER_SKIP_NAMES = new Set([
  'node_modules', '.git', '.svn', '.hg',
  '.DS_Store', 'Thumbs.db', '__pycache__',
  '.next', '.nuxt', '.cache', '.turbo', '.parcel-cache',
  'dist', 'build', 'target', '.venv', 'venv', '.idea', '.vscode',
]);

const DEFAULT_FOLDER_MAX_DEPTH = 6;
const DEFAULT_FOLDER_MAX_FILES = 200;

async function readTauriFolderAsAttachments(
  folderPath: string,
  options: { maxDepth?: number; maxFiles?: number } = {},
): Promise<Attachment[]> {
  const maxDepth = options.maxDepth ?? DEFAULT_FOLDER_MAX_DEPTH;
  const maxFiles = options.maxFiles ?? DEFAULT_FOLDER_MAX_FILES;
  const out: Attachment[] = [];
  let truncated = false;

  // 同 `readTauriFileAsAttachment`：`pickFolder` 选的是系统里任意目录，
  // 静态 `fs:scope` 白名单多半不覆盖，先补 scope 再 readDir。
  await allowFsScope(folderPath);

  // BFS to enforce global file cap (not per-subtree)
  const queue: { path: string; depth: number }[] = [{ path: folderPath, depth: 0 }];

  const { readDir, stat } = await import('@tauri-apps/plugin-fs');

  while (queue.length > 0) {
    if (out.length >= maxFiles) { truncated = true; break; }
    const { path: dirPath, depth } = queue.shift()!;
    if (depth > maxDepth) continue;

    let entries: Array<{ name: string; isDirectory: boolean; isFile: boolean; isSymlink?: boolean }>;
    try {
      // readDir returns DirEntry[]: { name, isDirectory, isFile, isSymlink }
      // (Tauri v2 plugin-fs adds isSymlink; older typings only have the
      // first three — use a permissive local type and let runtime decide.)
      entries = (await readDir(dirPath)) as Array<{
        name: string; isDirectory: boolean; isFile: boolean; isSymlink?: boolean;
      }>;
    } catch (err) {
      console.warn('[useAttachmentPicker] readDir failed:', dirPath, err);
      continue;
    }

    for (const entry of entries) {
      if (out.length >= maxFiles) { truncated = true; break; }
      if (FOLDER_SKIP_NAMES.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.env') continue;

      const childPath = `${dirPath}/${entry.name}`;
      let isFile = entry.isFile;
      let isDirectory = entry.isDirectory;
      // Symlink: stat to resolve
      if (entry.isSymlink) {
        try {
          const meta = await stat(childPath);
          isFile = meta.isFile;
          isDirectory = meta.isDirectory;
        } catch {
          continue;
        }
      }

      if (isDirectory) {
        if (depth < maxDepth) queue.push({ path: childPath, depth: depth + 1 });
        continue;
      }
      if (!isFile) continue;

      try {
        const att = await readTauriFileAsAttachment(childPath);
        out.push(att);
      } catch (err) {
        console.warn('[useAttachmentPicker] skip unreadable file:', childPath, err);
      }
    }
  }

  if (truncated) {
    console.warn(
      `[useAttachmentPicker] folder truncated at ${maxFiles} files (maxDepth=${maxDepth}). ` +
      'Pick a smaller folder or raise maxFiles.',
    );
  }
  return out;
}

export interface UseAttachmentPickerOptions {
  accept?: string;
  maxSize?: number;
  /** Folder picker cap (default 200 files / 6 levels deep). */
  folderMaxFiles?: number;
  folderMaxDepth?: number;
  onError?: (msg: string) => void;
  /**
   * ⭐ v1.0.39 / plan 182 —— **暂存作用域**（会话 id）。
   *
   * 传了就启用「附件暂存」：附件随会话保留（切窗口 / 切应用 / 切会话再回来
   * 都还在），语义与文字草稿完全一致 —— 用户批注：「如果切换其他窗口，
   * 图片就丢失了，期望像文字那样始终保留」。
   *
   * - 传 `null` = 「还没会话 id」⇒ 落默认桶（与文字草稿同义）；
   * - 不传（`undefined`）= 纯内存（老行为）⇒ 其它调用点零影响。
   */
  draftScope?: string | null;
}

export function useAttachmentPicker(options: UseAttachmentPickerOptions = {}) {
  // ⭐ v1.0.39 / plan 182 —— 附件状态与**持久化**都归 `useAttachmentDraft`
  // （命名空间根在 `useChatDraft.ts`，与文字草稿同一个 `clawdao:ceo-chat:`）。
  const { attachments, setAttachments } = useAttachmentDraft(options.draftScope);
  const [isPicking, setIsPicking] = useState(false);
  // Browser fallback: hidden <input type="file"> mounted by the hook.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const accept = options.accept ?? 'image/*,.txt,.md,.markdown,.json,.csv,.log,.xml,.html,.css,.js,.ts,.tsx,.jsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.sh,.sql,.ini,.toml,.yaml,.yml';

  // ⭐ v1.0.33 fix-15 —— 失败**必须**有用户可见反馈。
  //   以前所有失败路径都写成 `options.onError?.(...)` —— 而两个真实调用点
  //   （`stage/components/ceo-chat.tsx` / `components/SessionPanel/index.tsx`）
  //   **都没传 onError** ⇒ 那条可选调用整个是哑的 ⇒
  //   「文件夹内没有可识别的文件」「文件夹选择失败」这类失败对用户
  //   **完全不可见** ⇒ 表现为「点了没反应」。
  //   现在：调用方传了就用调用方的；没传就走全局 toast（唯一出口）。
  const reportError = useCallback(
    (msg: string) => {
      if (options.onError) {
        options.onError(msg);
      } else {
        showAppToast(msg, 'error');
      }
    },
    [options.onError],
  );

  const addAttachments = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setIsPicking(true);
    try {
      const next: Attachment[] = [];
      for (const file of list) {
        try {
          next.push(await readFileForAttachment(file));
        } catch (err) {
          reportError(`无法读取 ${file.name}`);
          console.warn('[useAttachmentPicker] read failed:', file.name, err);
        }
      }
      if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
    } finally {
      setIsPicking(false);
    }
  }, [options]);

  /**
   * v1.0.29 (W3) — Internal drag entry point. Accepts a
   * `ClawDaoDragPayload[]` from `FileList` and normalises each
   * entry to an `Attachment`:
   *
   *   - file → `readTauriFileAsAttachment(path)` (same Tauri
   *     command as the dialog branch).
   *   - directory → exactly ONE `folderHandleAttachment` chip
   *     (absolute path + top-level entry count). Sub-files are
   *     NOT expanded: the AI pulls what it needs with its file
   *     tools. A recursive expand made a single drag of a deep
   *     folder flood the input with one chip per file.
   *
   * Dedup is by payload `path` — the same entry dragged twice
   * within one call attaches once.
   */
  const addInternalAttachments = useCallback(
    async (payloads: import('../services/appDock/dragPayload').ClawDaoDragPayload[]) => {
      if (!payloads || payloads.length === 0) return;
      setIsPicking(true);
      try {
        const next: Attachment[] = [];
        const seen = new Set<string>();

        for (const p of payloads) {
          if (seen.has(p.path)) continue;
          seen.add(p.path);
          try {
            if (p.isDir) {
              // 文件夹只交出一条句柄附件 —— 不再把子文件正文摊进来。
              next.push(await folderHandleAttachment(p));
            } else {
              next.push(await readTauriFileAsAttachment(joinRoot(p.rootPath, p.path)));
            }
          } catch (err) {
            reportError(p.isDir ? `无法读取文件夹 ${p.name}` : `无法读取 ${p.name}`);
            console.warn('[useAttachmentPicker] internal read failed:', p.path, err);
          }
        }
        if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
      } finally {
        setIsPicking(false);
      }
    },
    [options],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clearAttachments = useCallback(() => setAttachments([]), []);

  const pickFiles = useCallback(async () => {
    try {
      setIsPicking(true);
      if (isTauriMode()) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({
          multiple: true,
          filters: [
            { name: '支持的文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'txt', 'md', 'json', 'csv', 'log'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        });
        if (!selected) return;
        const paths = Array.isArray(selected) ? selected : [selected];
        const next: Attachment[] = [];
        for (const p of paths) {
          try {
            next.push(await readTauriFileAsAttachment(p));
          } catch (err) {
            reportError(`无法读取 ${p}`);
            console.warn('[useAttachmentPicker] tauri read failed:', p, err);
          }
        }
        if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
      } else {
        // Browser fallback — trigger hidden file input.
        fileInputRef.current?.click();
      }
    } catch (err) {
      reportError('文件选择失败');
      console.warn('[useAttachmentPicker] pickFiles failed:', err);
    } finally {
      setIsPicking(false);
    }
  }, [options]);

  const handleBrowserChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files && files.length > 0) await addAttachments(files);
      // Reset so the same file can be re-selected later.
      e.target.value = '';
    },
    [addAttachments],
  );

  /**
   * v1.0.30 — pick a folder, recurse into it, attach every readable file.
   *
   * ⭐ v1.0.33 fix-15 —— 浏览器形态**不是**「不支持选文件夹」：
   *   旧实现直接 `reportError('浏览器暂不支持选文件夹')` ⇒ 那个结论是错的
   *   （gateway 与浏览器**同机** ⇒ `list_directory` 能拿到绝对路径，
   *    `read_text_file` / `read_file_binary` 能读内容）。
   *   现在两种形态**同一条流程**：
   *   1. 选目录 —— 统一走**单一出口** `pickDirectory()`
   *      （桌面端 = Tauri 原生 dialog；浏览器端 = 目录浏览器）
   *   2. 读文件 —— 桌面端 `@tauri-apps/plugin-fs`；浏览器端 gateway 命令
   *   产出的 Attachment **wire format 完全一致**
   *   （都过 `attachmentToContentBlock()` 这一个翻译点）。
   */
  const pickFolder = useCallback(async () => {
    setIsPicking(true);
    try {
      const { pickDirectory } = await import('../services/fs/directoryPicker');
      // `pickDirectory` 失败自己会 toast（不会静默），取消则返回 null。
      const selected = await pickDirectory({ title: '选择文件夹' });
      if (!selected) return;
      const limits = {
        maxDepth: options.folderMaxDepth,
        maxFiles: options.folderMaxFiles,
      };
      const next = isTauriMode()
        ? await readTauriFolderAsAttachments(selected, limits)
        : await (await import('../services/fs/gatewayFolderReader')).readGatewayFolderAsAttachments(
            selected,
            limits,
          );
      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next]);
      } else {
        reportError('文件夹内没有可识别的文件');
      }
    } catch (err) {
      reportError('文件夹选择失败');
      console.warn('[useAttachmentPicker] pickFolder failed:', err);
    } finally {
      setIsPicking(false);
    }
  }, [options, reportError]);

  // ponytail: plan 20 follow-up — 这条是 `dragDropEnabled: true` 时代的产物。
  //
  // 当时的理由:Tauri 2 的 webview 默认开着 `dragDropEnabled`,在 OS 层截住文件
  // 拖拽、只发 `onDragDropEvent`,DOM 的 `drop` 根本不触发,于是"拖文件到输入框"
  // 在生产包里毫无反应。这条订阅把落下的路径走 `readTauriFileAsAttachment`,
  // 和 DOM 那条路汇到同一个 attachment store。
  //
  // v1.0.29.48:tauri.conf.json 已改成 `dragDropEnabled: false`(原因见该文件注释:
  // 开着的话连**应用内**拖拽一起被吞,wry 的 `perform_drag_operation` 在 listener
  // 返回 true 时不会 fallback 给 WebKit),所以这个 handler 现在收不到事件 ——
  // 文件拖拽统一走 ChatShell 的 DOM 路径(`addAttachments(FileList)`,和粘贴
  // 截图同一条)。**保留而不删**,是给"哪天又需要 OS 级拖拽"留的后路:届时把
  // 配置改回 true,这条路立刻复活,不至于两头空。
  useEffect(() => {
    if (!isTauriMode()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const webview = getCurrentWebview();
        unlisten = await webview.onDragDropEvent(async (event) => {
          if (cancelled) return;
          // ponytail: DragDropEvent is a discriminated union — TS
          // narrows `paths` automatically on `type === 'drop'`.
          if (event.payload.type !== 'drop') return;
          const paths = event.payload.paths;
          if (paths.length === 0) return;
          const next: Attachment[] = [];
          for (const p of paths) {
            try {
              next.push(await readTauriFileAsAttachment(p));
            } catch (err) {
              reportError(`无法读取 ${p}`);
              console.warn('[useAttachmentPicker] tauri drop read failed:', p, err);
            }
          }
          if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
        });
      } catch (err) {
        console.warn('[useAttachmentPicker] onDragDropEvent subscribe failed:', err);
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
    // ponytail: subscribe once per mount; options is intentionally
    // omitted from deps because onError is expected to be stable.
  }, []);

  return {
    attachments,
    addAttachments,
    /**
     * v1.0.29 (fix-01 / ADR-039 / W3) — Internal drag entry point.
     * Accepts the `application/x-clawdao-file` payload
     * (`ClawDaoDragPayload[]`) from the dock's file tree / list.
     * Each payload is normalised:
     *   - file → `Attachment` (via `readTauriFileAsAttachment`)
     *   - directory → ONE chip carrying the absolute path, so the
     *                 AI can operate on the folder with its file
     *                 tools instead of being handed every child body.
     */
    addInternalAttachments,
    removeAttachment,
    clearAttachments,
    pickFiles,
    pickFolder,
    handleBrowserChange,
    isPicking,
    fileInputRef,
    accept,
  };
}

export default useAttachmentPicker;
