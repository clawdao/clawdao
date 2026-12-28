/**
 * editorScript.ts —— 组装要注入预览文档的「编辑器脚本」（fix-48 / fix-49）。
 *
 * ## 组成
 *
 * ```
 * [vendored bundle]  slide-editor 本体（定义 window.__openclawEditor）
 * [token]            window.__CLAWDAO_EDITOR_TOKEN = "<随机令牌>"
 * [targets]          canvasTargets.js —— 什么可以被抓住
 * [transform]        canvasTransform.js —— 变换怎么落地到 DOM
 * [resize]           canvasResize.js —— **尺寸怎么算**（手柄 / 模式 / 锚点补偿）
 * [overlay]          canvasOverlay.js —— 选中轮廓 + 8 个缩放手柄
 * [layer]            canvasLayer.js —— 交互主体（选中/拖拽/缩放/改字/层级）
 * [panel]            canvasPanel.js —— 选中元素的操作条
 * [glue]             editorGlue.js（切页同步 / 导出拦截 / 消息桥 / 接管交互）
 * ```
 *
 * ⭐ **多段必须在一个文件里**（而不是多个 `<script>`）：
 *   胶水要用到 bundle 定义的 `window.__openclawEditor` ⇒ 必须**顺序执行**；
 *   而 `<script src>` 是异步加载的 ⇒ 拆成几个标签就可能**竞态**。
 *
 * ⭐ **顺序不能换**：`canvasLayer.js` 在加载时就要拿到 `canvasTargets` 与
 *   `canvasTransform` ⇒ 判定层与数学层必须排在它前面。
 *
 * ## 为什么 token 走「拼进脚本」而不是「查询参数」
 *
 * 胶水要读到这个 token 才能校验 postMessage ⇒ 它必须**在文档里**。
 * 拼进脚本最直接（且脚本本身就是这个 token 的唯一载体）。
 */

import bundleSource from './vendor/slide-editor.bundle.js?raw';
import targetsSource from './canvasTargets.js?raw';
import transformSource from './canvasTransform.js?raw';
import resizeSource from './canvasResize.js?raw';
import overlaySource from './canvasOverlay.js?raw';
import layerSource from './canvasLayer.js?raw';
import panelSource from './canvasPanel.js?raw';
import glueSource from './editorGlue.js?raw';

/** vendored 的 slide-editor bundle 源码（MIT，见 `vendor/PROVENANCE.md`）。 */
export const EDITOR_BUNDLE_SOURCE: string = bundleSource;

/** 胶水源码。 */
export const EDITOR_GLUE_SOURCE: string = glueSource;

/** 画布交互层（fix-49 / fix-50）：判定 / 数学 / 尺寸 / 覆盖层 / 交互 / 操作条。 */
export const EDITOR_CANVAS_SOURCES = {
  targets: targetsSource,
  transform: transformSource,
  resize: resizeSource,
  overlay: overlaySource,
  layer: layerSource,
  panel: panelSource,
} as const;

/**
 * 生成一个随机会话令牌。
 *
 * ⭐ 预览 iframe 是 opaque origin ⇒ `event.origin` 恒为 `"null"`
 * ⇒ 消息真伪**只能**靠这个令牌 ⇒ 它必须是**不可预测**的。
 */
export function createEditorToken(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  if (g.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    g.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // 兜底（极老的运行环境）：时间戳 + 随机数。仍优于「没有令牌」。
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * 把 bundle + token + 画布交互层 + 胶水拼成**一个**脚本。
 */
export function composeEditorScript(token: string): string {
  return [
    '/* ClawDao vendored slide-editor bundle (MIT) — see vendor/PROVENANCE.md */',
    bundleSource,
    ';',
    `window.__CLAWDAO_EDITOR_TOKEN = ${JSON.stringify(token)};`,
    '/* ClawDao canvas interaction layer (fix-49 / fix-50) */',
    targetsSource,
    ';',
    transformSource,
    ';',
    resizeSource,
    ';',
    overlaySource,
    ';',
    layerSource,
    ';',
    panelSource,
    ';',
    glueSource,
  ].join('\n');
}
