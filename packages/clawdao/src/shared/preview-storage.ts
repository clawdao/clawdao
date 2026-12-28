/**
 * shared/preview-storage.ts —— HTML 预览的 **存储兜底**（沙箱契约的一部分）
 *
 * ## 为什么需要它
 *
 * 文件管理器的 HTML 预览 iframe 是
 * `sandbox="allow-scripts …"`（**故意不给 `allow-same-origin`**，见
 * `packages/web/src/components/FileManager/HtmlBrowseView.tsx`）⇒ 预览文档处于
 * **不透明源（opaque origin）** ⇒ 访问 `localStorage` / `sessionStorage`
 * **直接抛 `SecurityError`**。
 *
 * ⇒ 只要页面在**渲染路径**上碰一下 localStorage（极常见：记住用户选择、缓存配置），
 *   **整页渲染就崩**：列表永远是 0、状态栏停在「正在读取…」。
 *   （2026-12-02 用户实测：`limschain-monitor.html` 在 ClawDao 文件浏览器里没数据，
 *   同一份文件在 Chrome 里正常 ⇒ 差别就在这个沙箱契约上。）
 *
 * ## 为什么不加 `allow-same-origin`
 *
 * 加了它，预览页就与 sidecar **同源** ⇒ 能读到 gateway 的会话 cookie
 * ⇒ 等于把 gateway 控制权交给任意 HTML（`HtmlBrowseView` 注释里写明这条边界）。
 * ⇒ **保持不透明源**，改为注入一段**兜底**：真存储不可用时给一个内存版。
 *
 * ## 契约（下面逐条守住）
 *
 * 1. **只在真存储抛异常时才替换** —— 普通 http 预览（Chrome / python http.server）
 *    的行为**完全不变**；
 * 2. 内存版**不持久化**（刷新即丢）—— 但比整页崩掉好得多；
 * 3. 注入在**文档最前面** ⇒ 页面自己的脚本跑之前就已装好（页面可能在
 *    `DOMContentLoaded` 之前就读 localStorage）；
 * 4. 注入只发生在**预览响应**里 ⇒ 磁盘上的源文件始终干净；
 * 5. 带标记属性 ⇒ 宿主导出时按标记**精确剔除**（见 `exportSanitizer.ts`）。
 *
 * @module shared/preview-storage
 */

/** 注入脚本在标签上打的标记（宿主导出时按它精确剔除 ⇒ 不污染用户源文件）。 */
export const PREVIEW_STORAGE_SHIM_MARKER_ATTR = 'data-clawdao-storage';

/**
 * 注入到 HTML 预览里的存储兜底脚本正文。
 *
 * ⚠️ **必须极简且全程 try/catch**：它跑在用户自己的 HTML 里，
 *    任何异常都不许影响页面（与 `preview-zoom.ts` 的 relay 同一条纪律）。
 * ⚠️ 用 `var` / 函数表达式：注入点是任意用户 HTML（可能处在严格模式上下文里）。
 */
export const PREVIEW_STORAGE_SHIM_SCRIPT = `(function(){try{
  var mem=function(){var m=Object.create(null);return{
    getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},
    setItem:function(k,v){m[String(k)]=String(v)},
    removeItem:function(k){delete m[String(k)]},
    clear:function(){m=Object.create(null)},
    key:function(i){var ks=Object.keys(m);return i>=0&&i<ks.length?ks[i]:null},
    get length(){return Object.keys(m).length}
  };};
  var patch=function(name){
    try{ var real=window[name]; real.getItem('__clawdao_probe__'); return; }catch(_){}
    var fake=mem();
    try{ Object.defineProperty(window,name,{configurable:true,get:function(){return fake;}}); }catch(_){}
  };
  patch('localStorage'); patch('sessionStorage');
}catch(_){}})();`;

/**
 * 把存储兜底脚本注入 HTML —— **插在文档最前面**（`<head>` 开头 / `<html>` 开头 /
 * doctype 之后 / 都没有就放最前），保证它**先于页面自己的脚本**执行。
 *
 * ⚠️ 注入发生在**预览响应**里 ⇒ 磁盘上的源文件始终是干净的。
 * ⚠️ **绝不能插在 doctype 之前** ⇒ 那会让文档退化成 quirks mode（布局全变）。
 *
 * @param html 原始 HTML
 * @returns 注入了兜底脚本的 HTML
 */
export function injectPreviewStorageShim(html: string): string {
  if (!html) return html;
  const tag = `<script ${PREVIEW_STORAGE_SHIM_MARKER_ATTR}="1">${PREVIEW_STORAGE_SHIM_SCRIPT}</script>`;
  const insertAt = (at: number): string => `${html.slice(0, at)}${tag}${html.slice(at)}`;

  // ① `<head>` 开头 —— 最常见。
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return insertAt(head.index + head[0].length);
  // ② `<html>` 开头（没有显式 `<head>` 时，解析器会把它放进**隐含 head**）。
  const htmlTag = /<html\b[^>]*>/i.exec(html);
  if (htmlTag) return insertAt(htmlTag.index + htmlTag[0].length);
  // ③ doctype **之后**（⚠️ 放前面会退化成 quirks mode）。
  const doctype = /<!doctype\b[^>]*>/i.exec(html);
  if (doctype) return insertAt(doctype.index + doctype[0].length);
  // ④ 片段（连 doctype 都没有）⇒ 放最前面。
  return `${tag}${html}`;
}
