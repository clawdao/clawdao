/**
 * services/chat/attachmentPrompt.ts — plan 20 follow-up + v1.0.29 fix
 *
 * Render uploaded chat attachments as a plain-text suffix that the
 * LLM can read inline. Shared by the CEO Chat panel (`useCeoChat`
 * → `ceo-chat-service.ts`) and the multi-agent SessionPanel
 * (`SessionPanel/index.tsx`), both of which used to silently drop
 * uploads on the floor when forwarding the typed text to the model.
 *
 * Render rules (kept small on purpose — most LLM context budgets top
 * out at ~8K chars for a turn):
 *   - text/* + non-empty data → `[文件: name]\n\`\`\`\n<content (≤4k chars)>\n\`\`\``
 *   - image  →  图片本体走 content block 通道（`attachmentsToContentBlocks`），
 *     LLM 直接看图；桌面形态下另外把 data URL 解码写到
 *     `<projectCwd>/.clawdao-uploads/<id>.<ext>`，prompt 里附上落盘路径作备用信息。
 *     （v1.0.39 / plan 189 之前这里是「请用 read 工具查看」—— 见下方注释。）
 *     Web 模式或保存失败时降级:`![name](data:image/...;base64,...)`。
 *     之前只发 `[图片附件: name（未内联）]` 占位符,LLM 100% 看不到图
 *     → 回复 "你只发了文件名"。
 *   - any other mime → `[附件: name (mime)]`
 *
 * ponytail: 4000-char cap mirrors the original implementation. 图片 data URL
 * 不截断 (整体保留),但 LLM 端有自己的 token 上限,极端大图会被那边截断。
 */
import { invoke, invokeNative, isTauriMode } from '../tauri';
import type { Attachment } from '../../hooks/useAttachmentPicker';

/** Hard cap on inline text content per attachment. */
export const ATTACHMENT_TEXT_MAX_CHARS = 4000;

/**
 * ⭐⭐⭐ v1.0.34 / plan 105 —— **内联图片 data URL 的字符上限**。
 *
 * 真机 2026-11-10 10:22：一张 **578 KB** 的图 ⇒ base64 ≈ **771 KB**
 * ⇒ 整段进了 prompt 正文 ⇒ 侧写记到 `promptChars=788833`
 * ⇒ sidecar 把它写进会话 JSONL（861KB 文件）⇒ **之后每一轮**的上下文
 * 都背着这块 ⇒ 越用越慢 ⇒ 重复派发时直接**卡死**。
 *
 * ⇒ 现在：**图片本体走 content block 通道**（`attachmentsToContentBlocks`），
 *   正文里**不再重复内联** base64；只有**极小**的图（≤ 本上限）才内联，
 *   免得某些不吃 content block 的模型完全看不到图。
 */
export const ATTACHMENT_IMAGE_INLINE_MAX_CHARS = 8192;

/** 内联被跳过时留下的说明（模型能看懂「图在别处」）。 */
export const ATTACHMENT_IMAGE_NOT_INLINED_NOTE =
  '[图片附件：{name}（正文未内联图片数据 —— 图片随本消息以图片内容块发送；落盘路径：{path}）]';

/**
 * v1.0.29 fix — pi-ai `image` content block shape accepted by
 * `session.prompt(text, { images })`. `data` is the raw base64 payload
 * (no `data:` URI prefix); `mimeType` is e.g. `image/png`.
 *
 * v1.0.30 — re-export 自 `services/llm/contentBlock.ts`（onion 真值源）。
 * 调用方继续用 `PiImageContentBlock` 这个旧名是为了保持 git blame
 * 连续性；底层与 `ImageContentBlock` 是同一份 schema。
 */
export type PiImageContentBlock = import('../llm/contentBlock').ImageContentBlock;

import { attachmentToContentBlock } from '../llm/contentBlock';

/**
 * v1.0.29 fix — convert user-attached images (stored as `data:image/*;base64,…`
 * data URLs) into pi-ai `image` content blocks so the LLM receives the actual
 * picture, not a "saved to path, please read" hint whose success depends on the
 * `read` tool and the model's `input` capabilities. Non-images / malformed
 * data URLs are skipped.
 *
 * v1.0.30 — 实现下沉到 `attachmentToContentBlock()`，本函数仅保留
 * "只取 image" 的旧 filter 语义,作为向后兼容 wrapper。新代码应直接用
 * `attachmentsToContentBlocks()`（同时含 text/*）。
 */
export function attachmentImageBlocks(
  attachments?: Attachment[],
): PiImageContentBlock[] {
  if (!attachments || attachments.length === 0) return [];
  const out: PiImageContentBlock[] = [];
  for (const att of attachments) {
    const block = attachmentToContentBlock(att);
    if (block?.type === 'image') out.push(block);
  }
  return out;
}

/**
 * ⭐⭐⭐ v1.0.34 / plan 105 W6 —— **落盘走 IPC 通道**（不再挤 WKWebView 连接池）。
 *
 * ## 为什么要改通道（真机 2026-11-10 10:22 的根因）
 *
 * 原实现走 `invoke('save_data_url_file')` ⇒ **渲染进程的 `fetch`**
 * ⇒ 与 SSE 长连接**共用 WKWebView 每主机 6 条连接池**
 * ⇒ 长跑进程里连接池占满 ⇒ `fetch` **排队等一个永远不来的 socket**
 * ⇒ 20s 超时 ⇒ 落盘失败 ⇒ FE 降级成「base64 内联进正文」
 * ⇒ **788,833 字符**的 prompt ⇒ 7 条并发回合把 sidecar 压死。
 *
 * ⭐ 同一时刻的 prompt 之所以**成功**，是因为它走 `gateway_prompt`
 *   （**Rust 原生 IPC**，Rust 有自己的连接池 ⇒ SSE 挤不到）。
 *
 * ⇒ 所以修法：**让落盘也走 IPC**（`gateway_upload_file`）。
 *
 * ## 两条路径的分工
 *
 * | 路径 | 何时用 | 说明 |
 * |---|---|---|
 * | **IPC**（`invokeNative('gateway_upload_file')`） | 桌面形态（首选） | 绕开渲染进程连接池 |
 * | **HTTP**（`invoke('save_data_url_file')`） | 浏览器形态 / IPC 不可用 | 浏览器形态**没有**原生 IPC ⇒ 只能走 HTTP |
 *
 * ⚠️ **IPC 不可用时必须回落**（老版本桌面端 / web dev 模式）⇒
 *   否则图片落盘功能**整个消失**（比慢一点严重得多）。
 *
 * ⚠️ **IPC 失败**（网络/超时）⇒ 也回落 HTTP ⇒ 再失败才降级到 data URL。
 */
export async function saveDataUrlFileViaIpc(
  root: string,
  relPath: string,
  dataUrl: string,
): Promise<boolean> {
  if (!isTauriMode()) return false;
  try {
    await invokeNative<string>('gateway_upload_file', {
      path: '/api/upload/data-url-file',
      body: JSON.stringify({ root, path: relPath, dataUrl }),
    });
    return true;
  } catch (err) {
    // ⭐ 不当作致命错误：回落 HTTP（浏览器形态本来就只有这一条路）。
    console.warn('[attachmentPrompt] gateway_upload_file unavailable, falling back to HTTP:', err);
    return false;
  }
}

/**
 * v1.0.29 fix: Tauri 模式下,把图片 data URL 解码写到 projectCwd 的
 * `.clawdao-uploads/` 子目录。返回 att.id → 绝对路径 的 map,供
 * `buildAttachmentPromptSuffix` 在 prompt 里给 LLM 指路。
 *
 * Web 模式 / Tauri 模式但保存失败 → 该 att 不在 map 里,prompt 退到
 * markdown data URL 路径。
 *
 * 调用者:CEO chat (`useCeoChat.send` → `processUserInput` 之前)、
 * SessionPanel (`handleSendMessage` 之前)。两个调用点都拿得到 projectCwd
 * (CEO 通过 `resolveSessionCwd`,SessionPanel 通过 `effectiveSession.cwd`)。
 */
export async function saveImageAttachmentsToProject(
  attachments: Attachment[] | undefined,
  projectCwd: string,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!attachments || attachments.length === 0) return map;
  if (!isTauriMode() || !projectCwd) return map;

  for (const att of attachments) {
    if (!att.isImage || !att.data) continue;
    const ext = (att.name.split('.').pop() || 'png').toLowerCase();
    const safeId = att.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
    const relPath = `.clawdao-uploads/${safeId}.${ext}`;
    try {
      // ⭐ 首选 IPC（绕开连接池）⇒ 失败再回落 HTTP。
      const savedViaIpc = await saveDataUrlFileViaIpc(projectCwd, relPath, att.data);
      if (!savedViaIpc) {
        await invoke('save_data_url_file', {
          root: projectCwd,
          path: relPath,
          dataUrl: att.data,
        });
      }
      map.set(att.id, relPath);
      console.log('[attachmentPrompt] saved image to project cwd', {
        name: att.name,
        path: relPath,
        via: savedViaIpc ? 'ipc' : 'http',
      });
    } catch (err) {
      console.warn('[attachmentPrompt] save_data_url_file failed, falling back to data URL', att.name, err);
    }
  }
  return map;
}

/**
 * ponytail: zero-alloc fast path. Empty / undefined attachments → ''.
 * The caller checks for '' before concatenating to avoid trailing
 * newlines in the user prompt.
 *
 * `savedImagePaths` 由 `saveImageAttachmentsToProject` 产生;key 是
 * att.id,value 是 `<projectCwd>/.clawdao-uploads/<id>.<ext>` 相对路径。
 * 命中时给 LLM 路径 + read 工具提示,没命中回落到 markdown data URL。
 */
export function buildAttachmentPromptSuffix(
  attachments?: Attachment[],
  savedImagePaths?: Map<string, string>,
): string {
  if (!attachments || attachments.length === 0) return '';
  const parts: string[] = [];
  for (const att of attachments) {
    if (att.isImage) {
      const savedRelPath = savedImagePaths?.get(att.id);
      if (savedRelPath) {
        // 最佳路径:图片本体已作为图片内容块随消息发出 —— 让 LLM **直接看**，
        // 落盘路径只是备用信息。
        // ⭐ v1.0.39 / plan 189：过去这里写的是「请用 read 工具查看」，等于让
        //   能直接看图的模型多绕一轮工具调用；而 read 走的是同一个图片处理引擎，
        //   引擎坏掉时两条路一起失败，模型却会以为是「图太大」。
        parts.push(`[图片附件: ${att.name}，已保存到: ${savedRelPath}，图片已随本消息发送，直接查看即可，无需用 read 工具读取]`);
        continue;
      }
      if (att.data && att.data.length <= ATTACHMENT_IMAGE_INLINE_MAX_CHARS) {
        // Tauri 模式但保存失败 / Web 模式:markdown data URL fallback。
        // 多模态 LLM (Claude 3 / GPT-4V) 会解析,其他模型当噪音忽略。
        // ⭐ plan 105 —— **只有极小的图才内联**（大图内联 = 每轮背着几百 KB）。
        parts.push(`![${att.name}](${att.data})`);
      } else if (att.data) {
        // ⭐⭐⭐ plan 105 —— 大图：**不再**把 base64 塞进正文。
        // 图片本体走 content block 通道（`attachmentsToContentBlocks`），
        // 正文里只留一句说明 —— 否则一张 578KB 的图会把 prompt 撑到
        // 78 万字符（真机 2026-11-10 的 `promptChars=788833`）。
        parts.push(
          ATTACHMENT_IMAGE_NOT_INLINED_NOTE
            .replace('{name}', att.name)
            .replace('{path}', '（落盘失败）'),
        );
      } else {
        // 没 data (Tauri 某些场景 data 为空):纯占位符,跟原来一样。
        parts.push(`[图片附件: ${att.name}（未内联；如需分析可用 Pi 原生工具读图）]`);
      }
      continue;
    }
    if (att.mime.startsWith('text/') && att.data) {
      const snippet = att.data.length > ATTACHMENT_TEXT_MAX_CHARS
        ? `${att.data.slice(0, ATTACHMENT_TEXT_MAX_CHARS)}\n...（内容已截断）`
        : att.data;
      parts.push(`[文件: ${att.name}]\n\`\`\`\n${snippet}\n\`\`\``);
      continue;
    }
    parts.push(`[附件: ${att.name} (${att.mime})]`);
  }
  return parts.join('\n\n');
}

/**
 * ponytail: one-call helper for the common "fold attachments into the
 * outgoing user text" pattern. Returns the original text unchanged
 * when there's nothing to attach — saves the caller an `if` branch
 * in every send path.
 */
export function withAttachmentPromptSuffix(
  text: string,
  attachments?: Attachment[],
  savedImagePaths?: Map<string, string>,
): string {
  const suffix = buildAttachmentPromptSuffix(attachments, savedImagePaths);
  return suffix ? `${text}\n\n${suffix}` : text;
}
