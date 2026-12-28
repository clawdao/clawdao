/**
 * visualEditorMode.ts —— 「这份 HTML 该用哪个可视化编辑器」的**唯一判据**（fix-48）。
 *
 * ## 分治
 *
 * | 文档类型 | 编辑器 | 理由 |
 * |---|---|---|
 * | **deck**（有 `.slide`） | **画布编辑**（slide-editor） | 能直接在页面上点选 / 拖动 / 改字 |
 * | 普通 HTML | 属性检视面板（fix-47） | slide-editor 没有 `.slide` 就**什么也编辑不了** |
 *
 * ⭐ 判据读**源文件**（不是文件名、不是扩展名）⇒ 与用户看到的内容一致。
 */

import { invoke } from '../../services/tauri';
import { isDeckHtml } from './deckDetect';

/** 用哪种可视化编辑器。 */
export type VisualEditorMode = 'canvas' | 'inspector';

/**
 * 判定并返回编辑器模式。
 *
 * ⭐ 读不到源文件（web 形态可能不支持原生读取）⇒ **退回 `inspector`**
 *   （保守：属性检视面板对普通 HTML 一定能用，画布编辑器对非 deck 一定不能用）。
 */
export async function resolveVisualEditorMode(
  rootPath: string,
  filePath: string,
): Promise<VisualEditorMode> {
  try {
    const html = await invoke<string>('read_text_file', { root: rootPath, path: filePath });
    if (typeof html === 'string' && isDeckHtml(html)) return 'canvas';
  } catch (err) {
    console.warn('[visualEditorMode] 读源文件失败，退回属性检视面板:', err);
  }
  return 'inspector';
}
