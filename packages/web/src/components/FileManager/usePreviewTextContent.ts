/**
 * usePreviewTextContent.ts —— v1.0.37 / plan 148：**预览文本的加载闸门**。
 *
 * ## 它解决什么
 *
 * 打开一个大文件（真机现场：2.3MB 的单行 JSON）会让桌面端**整个卡死** ——
 * 根因不是「读」慢，而是**渲染慢**：CodeMirror 把整份文档铺进 WebKit 的排版引擎，
 * 2.3MB 的单行文档实测要 **19.1 秒**才可见（同一份文档在 Chromium 只要 383ms）。
 *
 * ⇒ 这个 hook 把「**读之前**就判定」变成一条硬规则：
 *
 * | 情况 | 动作 |
 * |---|---|
 * | 体积 ≤ 256KB | 正常读、正常渲染（**行为不变**） |
 * | 体积 > 256KB | **压根不读**（零 I/O、零渲染）⇒ 返回 `oversized` |
 * | 体积未知（size=0） | 先读，拿到后按**实际字节数**再判一次 ⇒ 兜底 |
 * | 用户点「只看开头」 | 只读前 64KB（`read_text_file` 的 `maxBytes`）⇒ `headOnly` |
 *
 * ## 为什么「只看开头」必须是只读的
 *
 * 截断内容**不是文件内容**。`PreviewPanel` 的自动保存会在编辑后把内容写回文件
 * ⇒ 截断模式下若还能编辑，一次误改就会**把整份文件覆盖成前 64KB**。
 * ⇒ `headOnly` 会被 PreviewPanel 用来：编辑器只读 + **完全不落盘**。
 *
 * ## 单一真值
 *
 * 阈值只在 [`previewLimits.ts`](../../services/preview/previewLimits.ts) 里定义；
 * 后端的限量读在 sidecar 的 `commands/fs.ts`（`read_text_file` 的 `maxBytes`）。
 */
import { useCallback, useEffect, useState } from 'react';

import { invoke } from '../../services/tauri';
import { repairOverEscapedMarkdown } from '../../services/markdown/unescapeOverEscaped';
import {
  isPreviewTextTooLarge,
  PREVIEW_HEAD_BYTES,
  utf8ByteLength,
} from '../../services/preview/previewLimits';

export interface PreviewTextContent {
  /** 交给编辑器的文本（可能是截断后的开头）。 */
  content: string;
  /**
   * 用户编辑后的回写（受控组件要用）。
   * ⭐ 「只看开头」模式下**直接忽略** —— 截断内容不是文件内容。
   */
  updateContent: (next: string) => void;
  /** 正在读。 */
  loading: boolean;
  /** 文件超预算 ⇒ **没有读**，调用方应改显示「文件过大」卡片。 */
  oversized: boolean;
  /** 当前是「只看开头」模式（内容是截断的 ⇒ 调用方必须只读 + 不落盘）。 */
  headOnly: boolean;
  /** 文件体积（字节）—— 用来显示文案。 */
  sizeBytes: number;
  /** 切到「只看开头」。 */
  showHead: () => void;
  /** 退出「只看开头」。 */
  exitHead: () => void;
}

interface Params {
  /** FileManager 的根目录（命令的 `root`）。 */
  rootPath: string;
  /** 相对路径。 */
  path: string | undefined;
  /** 是否走「文本编辑器」这条渲染路径（图片/音视频不走）。 */
  enabled: boolean;
  /** markdown 要先修复过转义的字符。 */
  isMarkdown: boolean;
  /** 目录列表里带的体积（字节）。 */
  sizeBytes: number;
  /** 读之前要做的事（PreviewPanel 用来把待写盘的内容先落盘）。 */
  beforeLoad?: () => void;
}

export function usePreviewTextContent(params: Params): PreviewTextContent {
  const { rootPath, path, enabled, isMarkdown, sizeBytes, beforeLoad } = params;

  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  /**
   * 「只看开头」针对的路径 —— ⭐ 用**路径**而不是布尔量：
   * 换文件时自动失效（新文件不是那个路径）⇒ 不会把上一个文件的截断态带过来。
   */
  const [headPath, setHeadPath] = useState<string | null>(null);
  /** 「读回来才发现太大」针对的路径（同上，按路径记）。 */
  const [tooLargePath, setTooLargePath] = useState<string | null>(null);

  const headOnly = !!path && headPath === path;
  const tooLargeByRead = !!path && tooLargePath === path;
  const oversized = !headOnly && (isPreviewTextTooLarge(sizeBytes) || tooLargeByRead);

  useEffect(() => {
    if (!enabled || !rootPath || !path) return;
    beforeLoad?.();
    let cancelled = false;

    // ⭐⭐ 闸门本体：**超预算 ⇒ 压根不读**。
    //   卡死发生在渲染（WebKit 排版超长单行），不读就完全碰不到它。
    if (isPreviewTextTooLarge(sizeBytes) && !headOnly) {
      setContent('');
      setLoading(false);
      return;
    }

    setLoading(true);
    const maxBytes = headOnly ? PREVIEW_HEAD_BYTES : undefined;
    // ⚠️ `maxBytes` 必须是**静态键**（哪怕值是 undefined）——
    //   用 `{ ...(maxBytes ? { maxBytes } : {}) }` 展开会让
    //   「命令参数契约守卫」（command-arg-contract.test.ts）把整条
    //   `read_text_file` 标成「键静态不可知」⇒ 从此不再对账 ⇒ 覆盖悄悄消失。
    invoke<string>('read_text_file', {
      root: rootPath,
      path,
      maxBytes,
    })
      .then((raw) => {
        if (cancelled) return;
        // 兜底：目录列表里的 `size` 不可信（0 / 读之前文件变大）⇒
        // 按**实际读到的字节数**再判一次（这一步不需要重读）。
        if (!maxBytes && isPreviewTextTooLarge(utf8ByteLength(raw))) {
          setTooLargePath(path);
          setContent('');
          return;
        }
        setContent(isMarkdown ? repairOverEscapedMarkdown(raw) : raw);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('[usePreviewTextContent] Failed to load file:', err);
        setContent('');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rootPath, path, enabled, isMarkdown, sizeBytes, headOnly, beforeLoad]);

  const showHead = useCallback(() => {
    if (path) setHeadPath(path);
  }, [path]);

  const exitHead = useCallback(() => {
    setHeadPath(null);
  }, []);

  /**
   * 用户编辑后的回写。
   *
   * ⭐ 「只看开头」模式下**直接忽略** —— 那一屏是**截断内容**，
   *   把它当成「文件的新内容」回写出去，等于伪造文件。
   */
  const updateContent = useCallback(
    (next: string) => {
      if (headOnly) return;
      setContent(next);
    },
    [headOnly],
  );

  return {
    content,
    updateContent,
    loading,
    oversized,
    headOnly,
    sizeBytes,
    showHead,
    exitHead,
  };
}
