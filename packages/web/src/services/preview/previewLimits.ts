/**
 * previewLimits.ts —— v1.0.37 / plan 148：**大文件预览闸门**的单一真值。
 *
 * ## 背景（真机取证 2026-11-24）
 *
 * 用户打开一份 **2.3MB 的单行 JSON**（`base_full_v1.json`）⇒ 桌面端**整个卡死**。
 *
 * 取证方式：把真实文档喂给 **WKWebView**（= 桌面端真实运行时），量到可见的时间：
 *
 * | 内容体积 | 挂载 | 到可见（paint） |
 * |---|---|---|
 * | 64KB | 19ms | 65ms |
 * | 256KB | 22ms | 282ms |
 * | 512KB | 26ms | 1.06s |
 * | 1MB | 31ms | 3.77s |
 * | **2.3MB（真实文件）** | 37ms | **19.1s** |
 *
 * ⚠️ ⚠️ **同一份文档在 Chromium 里只要 383ms** ⇒ 差距 **50 倍**，
 *   且全部落在 **WebKit 对超长单行的排版/绘制**上。
 *   ⇒ ⭐ **阈值必须按 WKWebView 定，不能按 Chromium 定** ——
 *     否则就是「量具与被测对象不同口径」（本仓已踩同款坑 3 次）。
 *
 * ## 为什么是「不读」而不是「读完再判断」
 *
 * 卡死发生在**渲染**（CodeMirror 把文档铺进 WebKit 的排版引擎），
 * 不是发生在传输 ⇒ 只要**不把超限内容交给编辑器**，就完全不会卡。
 * ⇒ 闸门放在**读之前**（`PreviewPanel` 拿目录列表里的 `size` 先判）⇒ 零 I/O。
 *
 * ## 为什么还要留一条「只看开头」
 *
 * 闸门只做「不让它卡死」；用户往往只是想**看一眼**这个文件。
 * ⇒ 超限时允许读**开头一段**（`read_text_file` 的 `maxBytes`），
 *   并且该模式**只读**（截断内容绝不能被自动保存回文件）。
 */

/**
 * 预览编辑器能安全挂载的文本上限（字节）。
 *
 * ⭐ 256KB 的取值依据（WKWebView 实测）：282ms 到可见 —— 打开一个文件
 *   的心理预期是「瞬时」，而 512KB 已经掉到 1.06s（开始像卡了）。
 *   ⇒ 取 256KB：**最坏 282ms，永远不会到"卡死"那一档**。
 */
export const PREVIEW_TEXT_MAX_BYTES = 256 * 1024;

/**
 * 超限时「只看开头」读取的字节数。
 *
 * 64KB 实测 **65ms** 到可见 ⇒ 点了就出，体感是"秒开"。
 */
export const PREVIEW_HEAD_BYTES = 64 * 1024;

/**
 * 这个体积能不能直接挂进预览编辑器。
 *
 * ⚠️ `size <= 0`（拿不到真实体积）视为**能**——
 *   目录列表理论上带 `size`；万一没有（老数据 / 竞态），
 *   **宁可读一次再判**（读本身不卡，卡的是渲染），
 *   由调用方在拿到内容后按**实际字节数**再判一次。
 */
export function isPreviewTextTooLarge(sizeBytes: number): boolean {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return false;
  return sizeBytes > PREVIEW_TEXT_MAX_BYTES;
}

/**
 * 字符串的 **UTF-8 字节数**（与磁盘 `size` 同一口径）。
 *
 * ⚠️ 不能用 `str.length`（UTF-16 码元数）：中文/emoji 会把字节数
 *   少算最多 3 倍 ⇒ 闸门会放进 3 倍大的内容。
 */
export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  // TextEncoder 一次编码 ⇒ 拿到的就是字节数（不是码元数）。
  return new TextEncoder().encode(text).length;
}
