/**
 * htmlModel.ts —— HTML 产物的**可视化编辑模型**（纯函数，零 DOM 副作用）。
 *
 * ## 为什么是「模型 + 纯函数」而不是直接操作 iframe
 *
 * 预览页是 sidecar 提供的**跨源文档**（`/api/preview/<token>/<rel>`），
 * 宿主 CSP 又是 `script-src 'self'` ⇒ **前端没有任何办法往预览页里注入
 * 脚本**（`srcDoc` / `blob:` 都会被 CSP 拦掉）。
 *
 * ⇒ 所以「可视化编辑」走**解析 → 编辑 → 回写源码**这条路：
 *   1. 读文件源码（`read_text_file`）；
 *   2. `DOMParser` 解析成模型（页面设置 + 可编辑元素清单）；
 *   3. 用户改 ⇒ 改内存里的 `Document` ⇒ 序列化回源码 ⇒ 写盘；
 *   4. 预览 iframe 加个 cache-buster 重新加载 ⇒ 立刻看到效果。
 *
 * ## ⭐ 关键约束：**只在真的改了才序列化**
 *
 * `DOMParser` + `outerHTML` 会做规范化（补 `<html>/<head>/<body>`、
 * 闭合自闭合标签、实体重编码）⇒ **原样读进来再原样写回去也会产生巨大 diff**。
 * ⇒ 序列化只在**用户真的改了某个元素**之后才发生，且尽量保留：
 *   - `<!DOCTYPE …>`（原样回填）；
 *   - 「片段文件」（源码里没有 `<html>`）⇒ 只回写 `<body>` 的内容。
 */

/** 可编辑元素的种类。 */
export type HtmlEditableKind = 'page' | 'text' | 'image' | 'video';

export interface HtmlEditableItem {
  /** 元素路径（从 `documentElement` 起的子节点下标序列，如 `"0.2.1"`）。 */
  path: string;
  /**
   * ⭐ **活的元素引用**。
   *
   * 为什么不能只靠 path：给图片「加链接」会**在它外面包一层 `<a>`**
   * ⇒ 位置路径立刻失效（`body > img` 变成 `body > a > img`）
   * ⇒ 后面每一次编辑都会打到错的元素上。
   *
   * 而我们**从不重新解析**（改的是同一个 `Document`）⇒ 元素引用始终有效。
   */
  el: Element;
  kind: HtmlEditableKind;
  /** 小写标签名。 */
  tag: string;
  /** 列表里显示的名字。 */
  label: string;
  /** `text` 的正文。 */
  text?: string;
  /** `image` / `video` 的资源地址。 */
  src?: string;
  /** 链接地址（图片/视频所在 `<a>` 的 href）。 */
  href?: string;
  /** 宽度（px）—— 来自 `width` 属性或 `style.width`。 */
  width?: number;
  /** 高度（px）。 */
  height?: number;
  /** 字号（`style.font-size`）。 */
  fontSize?: string;
  /** 视频封面。 */
  poster?: string;
}

export interface HtmlPageSettings {
  /** 页面背景色（`body` 的 background-color）。 */
  background: string;
  /** 页面文字颜色。 */
  color: string;
}

export interface HtmlModel {
  /** 可编辑元素（按文档顺序）。 */
  items: HtmlEditableItem[];
  /** 页面级设置。 */
  page: HtmlPageSettings;
}

/** 不参与编辑的标签（脚本/样式/元信息…）。 */
const SKIP_TAGS = new Set([
  'script',
  'style',
  'head',
  'meta',
  'link',
  'title',
  'noscript',
  'template',
  'base',
]);

/** 解析结果：`doc` 是活的文档（编辑就改它），`model` 是可编辑清单。 */
export interface HtmlParseResult {
  doc: Document;
  model: HtmlModel;
  /** 原样保留的 doctype（回写时用）。 */
  doctype: string;
  /** 源码里有没有 `<html>`（没有 ⇒ 这是「片段」，回写时只写 body 内容）。 */
  isFragment: boolean;
}

/** 取出源码里的 doctype（原样字符串，回写时逐字放回）。 */
export function extractDoctype(html: string): string {
  const m = /^\s*(<!doctype[^>]*>)/i.exec(html);
  return m ? m[1] : '';
}

/** 源码是不是「完整文档」（有 `<html`）。 */
export function isFullDocument(html: string): boolean {
  return /<html[\s>]/i.test(html);
}

/** 数字属性（`width="600"`）。 */
function numAttr(el: Element, name: string): number | undefined {
  const raw = el.getAttribute(name);
  if (raw == null) return undefined;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** `style.width` 里的 px 值（`50%` / `auto` 这类返回 undefined）。 */
function pxStyle(el: Element, prop: string): number | undefined {
  const raw = (el as HTMLElement).style?.getPropertyValue(prop);
  if (!raw) return undefined;
  const m = /^(-?[\d.]+)px$/.exec(raw.trim());
  if (!m) return undefined;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

/** 当前宽度：属性优先，其次内联 px 样式。 */
export function currentWidth(el: Element): number | undefined {
  return numAttr(el, 'width') ?? pxStyle(el, 'width');
}

/** 当前高度。 */
export function currentHeight(el: Element): number | undefined {
  return numAttr(el, 'height') ?? pxStyle(el, 'height');
}

/** 最近的祖先 `<a>`（图片/视频的「链接」通常在这个祖先上）。 */
function closestAnchor(el: Element): Element | null {
  const parent = el.parentElement;
  return parent && parent.tagName.toLowerCase() === 'a' ? parent : null;
}

/** 视频的地址：`src` 属性优先，否则第一个 `<source src>`。 */
function videoSrc(el: Element): string | undefined {
  const direct = el.getAttribute('src');
  if (direct) return direct;
  const source = el.querySelector('source[src]');
  return source ? source.getAttribute('src') ?? undefined : undefined;
}

/** 收集可编辑元素（文档顺序）。 */
function collect(doc: Document): HtmlEditableItem[] {
  const items: HtmlEditableItem[] = [];

  const walk = (el: Element, prefix: string) => {
    const children = Array.from(el.children);
    children.forEach((child, index) => {
      const path = prefix ? `${prefix}.${index}` : String(index);
      const tag = child.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag)) return;

      if (tag === 'img') {
        const alt = child.getAttribute('alt') ?? '';
        items.push({
          path,
          el: child,
          kind: 'image',
          tag,
          label: alt || child.getAttribute('src') || '图片',
          src: child.getAttribute('src') ?? undefined,
          href: closestAnchor(child)?.getAttribute('href') ?? undefined,
          width: currentWidth(child),
          height: currentHeight(child),
        });
      } else if (tag === 'video') {
        items.push({
          path,
          el: child,
          kind: 'video',
          tag,
          label: child.getAttribute('title') || videoSrc(child) || '视频',
          src: videoSrc(child),
          href: closestAnchor(child)?.getAttribute('href') ?? undefined,
          poster: child.getAttribute('poster') ?? undefined,
          width: currentWidth(child),
          height: currentHeight(child),
        });
      } else if (child.children.length === 0) {
        // ⭐ 只有「叶子元素」才当作文本块 —— 含子元素的容器改了会毁掉结构。
        const text = (child.textContent ?? '').trim();
        if (text) {
          items.push({
            path,
            el: child,
            kind: 'text',
            tag,
            label: text.length > 18 ? `${text.slice(0, 18)}…` : text,
            text,
            fontSize: (child as HTMLElement).style?.getPropertyValue('font-size') || undefined,
          });
        }
      }
      walk(child, path);
    });
  };

  walk(doc.documentElement, '');
  return items;
}

/**
 * 颜色归一化：`rgb(16, 32, 48)` ⇒ `#102030`。
 *
 * ⭐ 为什么必须归一：`DOMParser` 会把 `#102030` 解析成 `rgb(16, 32, 48)`
 *   ⇒ 取色器（`<input type=color>` 只认 `#rrggbb`）会显示成黑色。
 */
export function normalizeColor(raw: string | null | undefined): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [, r, g, b] = value.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i)!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  const m = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (m) {
    const parts = (m[1] ?? '').split(',').map((p) => Number.parseFloat(p.trim()));
    const [r, g, b] = parts;
    if ([r, g, b].every((n) => Number.isFinite(n))) {
      const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
      return `#${hex(r)}${hex(g)}${hex(b)}`;
    }
  }
  return value;
}

/** 页面级设置（背景色 / 文字色）。 */
export function readPageSettings(doc: Document): HtmlPageSettings {
  const body = doc.body;
  const html = doc.documentElement;
  const background =
    body?.style?.getPropertyValue('background-color') ||
    body?.getAttribute('bgcolor') ||
    html?.style?.getPropertyValue('background-color') ||
    '';
  const color = body?.style?.getPropertyValue('color') || '';
  return {
    background: normalizeColor(background),
    color: normalizeColor(color),
  };
}

/** 由**活的文档**重建模型（编辑之后调用）。 */
export function buildModel(doc: Document): HtmlModel {
  return { items: collect(doc), page: readPageSettings(doc) };
}

/** 解析 HTML 源码 ⇒ 模型。 */
export function parseHtml(html: string): HtmlParseResult {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return {
    doc,
    model: buildModel(doc),
    doctype: extractDoctype(html),
    isFragment: !isFullDocument(html),
  };
}

/** 按路径找到元素（路径 = 从 documentElement 起的子节点下标序列）。 */
export function resolveByPath(doc: Document, path: string): Element | null {
  const segments = path.split('.').filter((s) => s.length > 0);
  if (segments.length === 0) return null;
  let node: Element | null = doc.documentElement;
  for (const raw of segments) {
    const index = Number.parseInt(raw, 10);
    if (!Number.isFinite(index) || !node) return null;
    const child: Element | undefined = node.children[index];
    if (!child) return null;
    node = child;
  }
  return node;
}

/**
 * ⭐ 所有编辑函数都以**元素引用**为目标（不是路径）。
 *
 * 理由见 `HtmlEditableItem.el` 的注释：包一层 `<a>` 会让位置路径失效，
 * 而元素引用在同一个 `Document` 里始终有效。
 */

/** 改文本块的正文。 */
export function setElementText(el: Element | null, text: string): void {
  if (el) el.textContent = text;
}

/** 改属性（空串 ⇒ 删属性）。 */
export function setElementAttribute(
  el: Element | null,
  name: string,
  value: string,
): void {
  if (!el) return;
  if (value === '') el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** 改内联样式（`prop` 用 CSS 驼峰或短横线皆可）。 */
export function setElementStyle(
  el: Element | null,
  prop: string,
  value: string,
): void {
  if (!el) return;
  const style = (el as HTMLElement).style;
  if (!style) return;
  if (value === '') style.removeProperty(prop);
  else style.setProperty(prop, value);
}

/**
 * 改尺寸（图片/视频的「缩放」）。
 *
 * ⭐ 只写 `width` / `height` **属性**，**不动**内联 `style.width`：
 *   写属性才能保住作者写的 `max-width:100%` 之类的响应式规则。
 *
 * ⭐ 三态语义：
 *   - `undefined` ⇒ **不动**这一维；
 *   - `null`      ⇒ **删掉**这个属性（回到自适应）；
 *   - 数字        ⇒ 设成这个值（px）。
 */
export function setElementSize(
  el: Element | null,
  width?: number | null,
  height?: number | null,
): void {
  if (!el) return;
  if (width !== undefined) {
    if (width === null) el.removeAttribute('width');
    else if (Number.isFinite(width) && width > 0) {
      el.setAttribute('width', String(Math.round(width)));
    }
  }
  if (height !== undefined) {
    if (height === null) el.removeAttribute('height');
    else if (Number.isFinite(height) && height > 0) {
      el.setAttribute('height', String(Math.round(height)));
    }
  }
}

/**
 * 给图片/视频设置链接。
 *
 * - 已经在 `<a>` 里 ⇒ 改那个 `<a>` 的 `href`；
 * - 不在 ⇒ **包一层** `<a href>`（标准做法，保留原元素与它的兄弟顺序）。
 */
export function setElementLink(el: Element | null, href: string): void {
  if (!el) return;
  const anchor = closestAnchor(el);
  if (anchor) {
    if (href === '') anchor.removeAttribute('href');
    else anchor.setAttribute('href', href);
    return;
  }
  const parent = el.parentElement;
  if (!parent) return;
  if (href === '') return;
  const link = el.ownerDocument.createElement('a');
  link.setAttribute('href', href);
  parent.insertBefore(link, el);
  link.appendChild(el);
}

/** 改页面背景色 / 文字色（作用在 `<body>` 上）。 */
export function setPageStyle(
  body: HTMLElement | null | undefined,
  prop: 'background-color' | 'color',
  value: string,
): void {
  if (!body) return;
  const style = body.style;
  if (!style) return;
  if (value === '') style.removeProperty(prop);
  else style.setProperty(prop, value);
}

/**
 * 序列化回源码。
 *
 * - 完整文档 ⇒ `doctype + <html>…</html>`；
 * - 片段 ⇒ 只写 `<body>` 的内容（**不**给用户凭空套上 `<html><body>`）。
 */
export function serializeHtml(result: HtmlParseResult): string {
  const { doc, doctype, isFragment } = result;
  if (isFragment) {
    return doc.body?.innerHTML ?? '';
  }
  const html = doc.documentElement.outerHTML;
  return doctype ? `${doctype}\n${html}` : html;
}
