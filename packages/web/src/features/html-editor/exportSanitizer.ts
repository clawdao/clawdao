/**
 * exportSanitizer.ts —— 宿主侧把「编辑器产物」洗成**可以写回源文件**的 HTML。
 *
 * ## 为什么必须洗
 *
 * slide-editor 的 `exportClean()` 有两个会**污染用户源文件**的行为
 * （都不是 bug，是它自己的产品形态决定的）：
 *
 * 1. ⭐ **无条件给多页 deck 追加一段 nav script**
 *    （内容含 `window.showSlide = showSlide` + 注释 `Make showSlide available globally`）。
 *    用户的 v3 deck **自带一套翻页脚本** ⇒ 两套并存 ⇒ **一次按键翻两页**。
 * 2. ⭐ **只剔除内联脚本**（按 `textContent` 匹配 `__openclawEditor` 等）
 *    ⇒ 我们注入的 `<script src="...">`（`textContent` 是**空串**）会**漏进导出结果**
 *    ⇒ 用户的源文件里会留下一条指向预览地址的死链（令牌过期后 403）。
 *
 * ⇒ 这一层**只做剔除**，其余字节**原样保留**。
 *
 * ## 判定为什么用「特征串」而不是「位置」
 *
 * 上游的 nav script 是**追加**在 `<body>` 末尾的 ⇒ 按位置删会误伤用户自己
 * 写在 body 末尾的脚本 ⇒ 必须按**内容特征**删。
 *
 * ⭐ 特征串用的是上游那段脚本里**唯一**的两句注释/赋值：
 * `window.showSlide = showSlide`（赋值）+ `Make showSlide available globally`（注释）。
 * 两个都命中才删 ⇒ 用户自己写的、只用了 `showSlide` 的脚本**不受影响**。
 */

import { PREVIEW_STORAGE_SHIM_MARKER_ATTR } from '@clawdao/clawdao/shared/preview-storage';

/** 我们给注入脚本打的标记（sidecar 注入时写上）。 */
export const EDITOR_SCRIPT_MARKER_ATTR = 'data-clawdao-editor';

/**
 * ⭐ v1.0.34 / plan 121 —— **缩放中继脚本**的标记。
 *
 * sidecar 在 HTML 预览响应里注入了一段 ctrl+滚轮中继脚本（跨源 iframe 的 wheel
 * 到不了父页 ⇒ 必须靠它上报）⇒ 它**只该活在预览里**，导出时必须按标记剔掉。
 */
export const ZOOM_SCRIPT_MARKER_ATTR = 'data-clawdao-zoom';

/** 上游注入的 nav script 的两个特征（**必须同时命中**才判定为「上游注入」）。 */
const NAV_SCRIPT_MARKERS = ['window.showSlide = showSlide', 'Make showSlide available globally'];

/** `<script …>…</script>`（含属性）。 */
const SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

/** 自闭合的 `<script src="…" />`（HTML 里不合法，但上游的序列化可能产出）。 */
const SELF_CLOSING_SCRIPT_RE = /<script\b([^>]*?)\/>/gi;

/** ⭐ fix-49：行内改字时我们给元素加的 class（导出时必须摘掉）。 */
const EDITING_CLASS = 'clawdao-editing';

/** ⭐ fix-49：我们自己的 UI（覆盖层 / 操作条 / 样式）打的标记。 */
const CANVAS_UI_ATTR = 'data-clawdao-ui';

/** `<style … data-clawdao-ui …>…</style>`（样式块里没有嵌套标签 ⇒ 正则安全）。 */
const CANVAS_UI_STYLE_RE = /<style\b[^>]*\sdata-clawdao-ui(?:=|\s)[^>]*>[\s\S]*?<\/style\s*>/gi;

/** `<div …>` 开标签。 */
const DIV_OPEN_RE = /<div\b[^>]*>/gi;

/** `</div>` 闭标签。 */
const DIV_CLOSE_RE = /<\/div\s*>/gi;

/** `class="…"` 属性。 */
const CLASS_ATTR_RE = /\sclass="([^"]*)"/gi;

/**
 * 摘掉元素上的 `clawdao-editing` class（只动这一个 class，其余原样保留）。
 *
 * ⭐ 它是**编辑器产物**，留在用户源文件里会让元素多一条没意义的样式钩子。
 */
export function stripEditingClass(html: string): string {
  if (!html) return html;
  return html.replace(CLASS_ATTR_RE, (full, value: string) => {
    const kept = value
      .split(/\s+/)
      .filter((c) => c && c !== EDITING_CLASS)
      .join(' ');
    if (kept === value) return full;
    return kept ? ` class="${kept}"` : '';
  });
}

/**
 * 摘掉带 `data-clawdao-ui` 的元素（我们的覆盖层 / 操作条 / 样式）。
 *
 * ⭐ **不用正则硬啃嵌套**：覆盖层里有子 div（轮廓 + 8 个手柄）⇒
 *   正则的「非贪婪匹配到第一个 `</div>`」会只摘一半、剩下的残留在用户文件里。
 *   ⇒ 这里**数标签配对**找到真正的结束位置，其余字节**原样保留**。
 *
 * ⭐ 用户自己的 HTML 不可能带 `data-clawdao-ui` ⇒ 判定是**精确**的。
 */
export function stripCanvasUi(html: string): string {
  if (!html) return html;
  let out = html.replace(CANVAS_UI_STYLE_RE, '');

  let cursor = 0;
  let result = '';
  DIV_OPEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DIV_OPEN_RE.exec(out)) !== null) {
    const start = match.index;
    const tag = match[0];
    if (!new RegExp(CANVAS_UI_ATTR, 'i').test(tag)) continue; // 不是我们的 ⇒ 跳过
    // 找到配对的结束标签（数嵌套深度）。
    let depth = 1;
    let scan = start + tag.length;
    let end = -1;
    while (scan < out.length && depth > 0) {
      const close = out.indexOf('</div', scan);
      if (close < 0) break;
      const open = out.indexOf('<div', scan);
      if (open >= 0 && open < close) {
        depth += 1;
        scan = open + 4;
        continue;
      }
      depth -= 1;
      const closeEnd = out.indexOf('>', close);
      if (closeEnd < 0) break;
      end = closeEnd + 1;
      scan = end;
    }
    if (end < 0) break; // 配不上 ⇒ 后面不再处理（宁可少摘也不要误伤）
    result += out.slice(cursor, start);
    cursor = end;
    DIV_OPEN_RE.lastIndex = end;
  }
  result += out.slice(cursor);
  return result;
}

/**
 * 判定一个 `<script>` 是不是「编辑器带来的」。
 *
 * @param attrs 标签上的属性串（不含 `<script` 与 `>`）。
 * @param body  标签正文（内联脚本的内容）。
 */
export function isEditorScript(attrs: string, body: string): boolean {
  // ① 我们自己注入的（带标记属性）—— 哪怕 `body` 是空的（`<script src>`）也要删。
  if (new RegExp(EDITOR_SCRIPT_MARKER_ATTR, 'i').test(attrs)) return true;
  // ①' 缩放中继脚本（plan 121）—— 同样只该活在预览里。
  if (new RegExp(ZOOM_SCRIPT_MARKER_ATTR, 'i').test(attrs)) return true;
  // ①'' 存储兜底脚本（不透明源里 localStorage 会抛）—— 同样只该活在预览里。
  if (new RegExp(PREVIEW_STORAGE_SHIM_MARKER_ATTR, 'i').test(attrs)) return true;
  // ② 上游注入的 nav script（两个特征都要命中）。
  const hitAll = NAV_SCRIPT_MARKERS.every((m) => body.includes(m));
  if (hitAll) return true;
  // ③ 内联的编辑器引导脚本（上游自己会删，这里再兜一层）。
  if (body.includes('__openclawEditor')) return true;
  return false;
}

/**
 * 剔除编辑器产物里的脚本标签 + 我们的画布 UI。
 *
 * ⭐ **只删脚本标签本身**（含正文）⇒ 其余内容（CSS、body class、内联样式…）原样保留。
 */
export function stripEditorArtifacts(html: string): string {
  if (!html) return html;
  let out = html.replace(SCRIPT_BLOCK_RE, (full, attrs: string, body: string) =>
    isEditorScript(attrs ?? '', body ?? '') ? '' : full,
  );
  out = out.replace(SELF_CLOSING_SCRIPT_RE, (full, attrs: string) =>
    isEditorScript(attrs ?? '', '') ? '' : full,
  );
  out = stripCanvasUi(out);
  return stripEditingClass(out);
}

/** 清洗结果的明细（给 UI / 测试看）。 */
export interface EditorArtifactReport {
  /** 剔除的脚本块数量。 */
  removed: number;
  /** 是否检出「上游注入的 nav script」。 */
  hasInjectedNavScript: boolean;
  /** 剔除的画布 UI 节点数量（覆盖层 / 操作条 / 样式）。 */
  removedUi: number;
}

/**
 * 清洗 + 出报告（UI 用它告诉用户「已剔除 N 处编辑器脚本」）。
 */
export function sanitizeExportedHtml(html: string): { html: string; report: EditorArtifactReport } {
  let removed = 0;
  const hasInjectedNavScript = NAV_SCRIPT_MARKERS.every((m) => html.includes(m));

  let out = html.replace(SCRIPT_BLOCK_RE, (full, attrs: string, body: string) => {
    if (!isEditorScript(attrs ?? '', body ?? '')) return full;
    removed += 1;
    return '';
  });
  out = out.replace(SELF_CLOSING_SCRIPT_RE, (full, attrs: string) => {
    if (!isEditorScript(attrs ?? '', '')) return full;
    removed += 1;
    return '';
  });
  const beforeUi = countCanvasUi(out);
  out = stripCanvasUi(out);
  const removedUi = beforeUi - countCanvasUi(out);
  out = stripEditingClass(out);

  return { html: out, report: { removed, hasInjectedNavScript, removedUi } };
}

/** 数一数还剩几个「我们的 UI 节点」（给报告用）。 */
function countCanvasUi(html: string): number {
  if (!html) return 0;
  const matches = html.match(new RegExp(CANVAS_UI_ATTR, 'gi'));
  return matches ? matches.length : 0;
}
