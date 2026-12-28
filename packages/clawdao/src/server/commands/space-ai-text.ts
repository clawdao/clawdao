/**
 * `space-ai-text` —— **空间文件「短摘录」的唯一读取实现**（plan 166 W2-3）。
 *
 * ## 为什么单独一个模块
 *
 * L2（分类）与 L4（整理）都要给模型喂「这个文件大概讲什么」，而且**都不许灌全文**。
 * 两边各写一份「读文件 → 剥 frontmatter → 去掉标题行 → 压平空白 → 截断」，
 * 就会有两套口径（截断长度、扩展名白名单、读不到时怎么办各不一样），
 * 而且**永远不会变红** —— 这正是「单一机制」要禁的东西。
 *
 * ## ⚠️ 三条规矩
 *
 * 1. **只对纯文本扩展名取摘录**：DOCX / PDF 的正文要走抽取，本模块不碰 ⇒ 返回空串
 *    （与 W2-6 的既有行为一致，L2/L4 都不因此阻塞）。
 * 2. **读不到就返回空串**（被删 / 权限 / 竞态）—— 不让一个坏文件把整次运行炸掉。
 * 3. **调用方自己定截断长度**（L2 与 L4 的预算不同；deep 更宽）。
 *
 * @module server/commands/space-ai-text
 */

import { readFileSync } from 'fs';
import { basename, extname } from 'path';

import { resolvePath } from './fs-path';
import type { SpaceIndexRow } from './space-links';

/**
 * 文件的显示标题：**第一个标题行**，没有就用文件名（L2 / L4 共用同一口径）。
 */
export function deriveSpaceFileTitle(row: Pick<SpaceIndexRow, 'filePath' | 'headings'>): string {
  return row.headings[0]?.text?.trim() || basename(row.filePath);
}

/** 只对这些扩展名取摘录（其余 ⇒ 空串，见模块头规矩 1）。 */
const TEXT_EXTENSIONS: readonly string[] = ['.md', '.markdown', '.txt', '.csv'];

/**
 * 读一个空间文件的**开头一段**（剥掉 frontmatter 与标题行、压平空白、截断）。
 *
 * @param root     空间根（绝对路径）
 * @param relPath  相对空间根的路径
 * @param maxChars 截断长度（调用方的预算）
 */
export function readSpaceFileExcerpt(root: string, relPath: string, maxChars: number): string {
  if (!TEXT_EXTENSIONS.includes(extname(relPath).toLowerCase())) return '';
  let abs: string;
  try {
    abs = resolvePath(root, relPath);
  } catch {
    return ''; // 越界 / 非法路径 ⇒ 当作没有摘录
  }
  let raw: string;
  try {
    raw = readFileSync(abs, 'utf-8');
  } catch {
    return ''; // 读不到（被删 / 权限）⇒ 不阻塞整次运行
  }
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/^#.*$/gm, ' ');
  return body.replace(/\s+/g, ' ').trim().slice(0, maxChars);
}
