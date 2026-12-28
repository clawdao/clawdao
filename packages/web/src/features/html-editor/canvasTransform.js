/**
 * canvasTransform.js —— 画布编辑层：**变换怎么落地到 DOM**（fix-49 / fix-50）。
 *
 * ⚠️ 本文件是**普通 JavaScript**，跑在预览文档里（与 `editorGlue.js` 拼成一个脚本）。
 *
 * ## 为什么拖拽用 `position:relative` 而不是 `position:absolute`
 *
 * 实测（v3 真实 deck，浏览器内）：slide-editor 的拖拽会把元素改成
 * `position:absolute` ⇒ 元素脱离文档流 ⇒ **同级的兄弟元素全部重排、互相重叠**
 * —— 这正是用户报的「有时候还会因为拖拽将同级别的元素重合」。
 *
 * ⭐ `position:relative` + `left/top` 是**相对定位**：元素**仍然占着原来的位置**，
 * 只是视觉上平移 ⇒
 *   - 兄弟元素**完全不动** ✓
 *   - 元素可以拖到**页面任何位置** ✓（left/top 没有边界限制）
 *   - 导出的 HTML 里就是普通的 inline style ⇒ 原样保留 ✓
 *
 * ## ⭐⭐ fix-50：缩放从「渲染缩放」改成「改盒子」
 *
 * fix-49 用 `transform: scale()` 做缩放 ⇒ 拖底部手柄时**整块一起等比缩小**
 * （图片、文字、连同被布局撑出来的空白一起缩）⇒ 用户原话：
 *
 * > 「希望从底部拖拽到红色边框的位置，图片和文字不改变，只要外框缩小就好。
 * > 但是，目前，是整个长方形会缩放，空白一直保留着」
 *
 * ⇒ 缩放的语义必须是**改盒子（width/height）**：
 * 改盒子 ⇒ 内容按自身规则响应（文字换行、图片按自身尺寸排布），
 * 外框自己变，内容不变 —— 这正是用户要的那件事。
 *
 * ⭐ **同一个机制**顺带解决「文字自动换行」：
 * 文字块改 `width` ⇒ 浏览器**天然**重新排版（实测：宽 448 → 300 时，
 * 同一段文字从 2 行变成 3 行）⇒ 不需要任何额外的「重排算法」。
 *
 * ## 坐标系
 *
 * - `dx/dy`：元素相对「原始布局位置」的偏移（px），写在 `left/top` 上。
 * - `width/height`：盒子的尺寸（px）。`null` = **auto**（不写，交给内容）。
 * - 元素自身的 `transform` **原样保留**（我们不再叠加 `scale`）——
 *   作者写在元素上的 `rotate` / `scale` 仍然是它自己的效果。
 *
 * @see canvasResize.js —— **尺寸怎么算**（手柄 / 模式 / 锚点补偿）
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});

  /** 每个被编辑元素的变换状态。 */
  var states = new WeakMap();

  function num(value, fallback) {
    var n = parseFloat(value);
    return isNaN(n) ? fallback : n;
  }

  function round(n) {
    return Math.round(n * 1000) / 1000;
  }

  function computedPosition(el) {
    try {
      var cs = window.getComputedStyle(el);
      return cs && cs.position ? cs.position : 'static';
    } catch (e) {
      return 'static';
    }
  }

  /**
   * 解析元素**内联** transform 里的纯位移（`translate(...)` / `translateX/Y`）。
   *
   * ⭐ 只认**内联**样式：CSS 规则里的 transform（如 `:hover` 的位移）是**临时效果**，
   *    把它吸收进位置会让元素「跳一下」⇒ 只吸收作者写在元素上的位移。
   *
   * @returns {{x: number, y: number}|null} 不是纯位移 ⇒ 返回 null
   */
  function parseTranslate(transform, width, height) {
    if (!transform) return null;
    var t = transform.trim().toLowerCase();
    if (t === 'none') return { x: 0, y: 0 };
    var m = /^translate\s*\(\s*(-?[\d.]+)(px|%)?\s*(?:,|\s)\s*(-?[\d.]+)(px|%)?\s*\)$/.exec(t);
    if (m) {
      return {
        x: m[2] === '%' ? (num(m[1], 0) / 100) * width : num(m[1], 0),
        y: m[4] === '%' ? (num(m[3], 0) / 100) * height : num(m[3], 0)
      };
    }
    var mx = /^translatex\s*\(\s*(-?[\d.]+)(px|%)?\s*\)$/.exec(t);
    if (mx) {
      return { x: mx[2] === '%' ? (num(mx[1], 0) / 100) * width : num(mx[1], 0), y: 0 };
    }
    var my = /^translatey\s*\(\s*(-?[\d.]+)(px|%)?\s*\)$/.exec(t);
    if (my) {
      return { x: 0, y: my[2] === '%' ? (num(my[1], 0) / 100) * height : num(my[1], 0) };
    }
    return null;
  }

  /**
   * 取（并初始化）元素的变换状态。
   *
   * @param {HTMLElement} el
   * @returns {object}
   */
  function stateOf(el) {
    var st = states.get(el);
    if (st) return st;
    var width = el.offsetWidth || 0;
    var height = el.offsetHeight || 0;
    var inlineTransform = el.style.transform || '';
    var absorbed = parseTranslate(inlineTransform, width, height);
    st = {
      el: el,
      dx: 0,
      dy: 0,
      /**
       * ⭐⭐ 盒子尺寸（fix-50）：`null` = **auto**（不写 width/height），
       *    数字 = 明确的 px 尺寸。
       */
      width: null,
      height: null,
      /**
       * ⭐ 强制 display（`null` = 不动）。
       *    inline 的文字块**没有盒子** ⇒ 宽度手柄会毫无反应 ⇒ 提升为 `inline-block`。
       */
      display: null,
      /** 原始定位方式：static ⇒ 我们改成 relative（保留占位）。 */
      basePosition: computedPosition(el),
      /** 原始内联 left/top（px），没有就是 null。 */
      baseLeft: el.style.left === '' ? null : num(el.style.left, 0),
      baseTop: el.style.top === '' ? null : num(el.style.top, 0),
      /** 原始内联 transform（我们只保留「不能吸收」的那部分）。 */
      baseTransform: absorbed ? '' : inlineTransform,
      /** 原始内联 transform（**逐字**保留）—— 复位时原样写回。 */
      baseInlineTransform: inlineTransform,
      /** 被吸收进位移的原始 transform 位移量。 */
      absorbedX: absorbed ? absorbed.x : 0,
      absorbedY: absorbed ? absorbed.y : 0,
      /** 原始内联 width/height（**逐字**）—— 复位时原样写回。 */
      baseWidth: el.style.width || '',
      baseHeight: el.style.height || '',
      /** 原始内联 display（逐字）—— 复位时原样写回。 */
      baseDisplay: el.style.display || '',
      /** 原始内联 font-size（字号缩放用）。 */
      baseFontSize: el.style.fontSize || '',
      /** 原始内联 z-index（层级调整用）。 */
      baseZIndex: el.style.zIndex || '',
      /** 是否被本编辑器改过（用于「复位」）。 */
      touched: false
    };
    states.set(el, st);
    return st;
  }

  /**
   * 把状态写进元素（**唯一**写样式的地方）。
   *
   * @param {HTMLElement} el
   * @param {object} st  `stateOf(el)` 的结果
   */
  function applyState(el, st) {
    // ── 位置 ──────────────────────────────────────────────────────
    if (st.basePosition === 'static' || st.basePosition === '') {
      // ⭐ 相对定位：保留原来的占位 ⇒ 兄弟元素不动。
      el.style.position = 'relative';
    }
    var baseLeft = st.baseLeft === null ? 0 : st.baseLeft;
    var baseTop = st.baseTop === null ? 0 : st.baseTop;
    el.style.left = round(baseLeft + st.absorbedX + st.dx) + 'px';
    el.style.top = round(baseTop + st.absorbedY + st.dy) + 'px';

    // ── 尺寸（fix-50）──────────────────────────────────────────────
    // ⭐ `null` ⇒ 回落到作者原本的写法（可能是 `100%` / `auto`）⇒
    //   复位与「没改过」完全等价。
    el.style.width = st.width === null || st.width === undefined
      ? st.baseWidth
      : round(st.width) + 'px';
    el.style.height = st.height === null || st.height === undefined
      ? st.baseHeight
      : round(st.height) + 'px';

    // ── display（inline 文字块 → inline-block）──────────────────────
    el.style.display = st.display === null || st.display === undefined
      ? st.baseDisplay
      : st.display;

    // ── transform ─────────────────────────────────────────────────
    // ⭐ 作者的 transform **原样保留**（fix-50 起我们不再叠加 `scale`）。
    el.style.transform = st.baseTransform;

    st.touched = true;
  }

  /**
   * 快照当前状态（撤销/重做用）。
   *
   * ⭐ 为什么要有它：缩放会同时改 `width/height` **和** `dx/dy`
   *    （为了让对边钉住）。
   *    撤销时如果只还原尺寸、把 `dx/dy` 写回「布局原点」，
   *    就会**连带撤销之前的拖拽**（实测：一次 Ctrl+Z 把移动和缩放一起回退）。
   * ⇒ 撤销必须**整份还原**某一步之前的状态。
   */
  function snapshot(st) {
    return {
      dx: st.dx,
      dy: st.dy,
      width: st.width === undefined ? null : st.width,
      height: st.height === undefined ? null : st.height,
      display: st.display === undefined ? null : st.display
    };
  }

  /**
   * 恢复到一份快照（撤销/重做用）。
   *
   * @param {HTMLElement} el
   * @param {object} st
   * @param {{dx:number,dy:number,width:?number,height:?number,display:?string}} snap
   */
  function restore(el, st, snap) {
    if (!snap) return;
    st.dx = snap.dx;
    st.dy = snap.dy;
    st.width = snap.width === undefined ? null : snap.width;
    st.height = snap.height === undefined ? null : snap.height;
    st.display = snap.display === undefined ? null : snap.display;
    applyState(el, st);
  }

  /** 复位：把元素恢复成「没被编辑过」的样子。 */
  function resetElement(el) {
    var st = states.get(el);
    if (!st) return false;
    el.style.position = st.basePosition === 'static' || st.basePosition === '' ? '' : st.basePosition;
    el.style.left = st.baseLeft === null ? '' : st.baseLeft + 'px';
    el.style.top = st.baseTop === null ? '' : st.baseTop + 'px';
    // ⭐ 逐字写回**原始**内联 transform（含被吸收的 translate）⇒ 位置分毫不差。
    el.style.transform = st.baseInlineTransform;
    el.style.transformOrigin = '';
    // ⭐ 尺寸 / display 也是「变换」的一部分 —— 复位要一起还原。
    el.style.width = st.baseWidth;
    el.style.height = st.baseHeight;
    el.style.display = st.baseDisplay;
    el.style.fontSize = st.baseFontSize;
    // ⭐ 层级也是「变换」的一部分 —— 复位要一起还原。
    el.style.zIndex = st.baseZIndex;
    // ⭐ **保留状态**（不删）：base* 快照还要留着 ⇒ 复位之后仍能再次复位 / 撤销复位。
    st.dx = 0;
    st.dy = 0;
    st.width = null;
    st.height = null;
    st.display = null;
    st.touched = false;
    return true;
  }

  /**
   * 完整快照（撤销/重做用）：变换 + 字号 + 层级。
   *
   * ⭐ 比 `snapshot` 多带了字号与层级 —— 「复位」会一并改这三样。
   */
  function snapshotAll(el, st) {
    var base = snapshot(st);
    base.fontSize = el.style.fontSize;
    base.zIndex = el.style.zIndex;
    return base;
  }

  /** 恢复到完整快照。 */
  function restoreAll(el, st, snap) {
    if (!snap) return;
    restore(el, st, snap);
    el.style.fontSize = snap.fontSize;
    el.style.zIndex = snap.zIndex;
  }

  /** 元素是否被本编辑器改过。 */
  function isTouched(el) {
    var st = states.get(el);
    return !!(st && st.touched);
  }

  /**
   * 元素当前的**实际**尺寸（px，border-box）。
   *
   * ⭐ 面板的 `W×H` 读数用它 —— 文字块的 height 是 auto，
   *    只有「实际渲染出来的尺寸」才对用户有意义。
   */
  function sizeOf(el) {
    if (!el) return { width: 0, height: 0 };
    return { width: el.offsetWidth || 0, height: el.offsetHeight || 0 };
  }

  NS.transform = {
    stateOf: stateOf,
    parseTranslate: parseTranslate,
    applyState: applyState,
    snapshot: snapshot,
    restore: restore,
    snapshotAll: snapshotAll,
    restoreAll: restoreAll,
    resetElement: resetElement,
    isTouched: isTouched,
    sizeOf: sizeOf
  };
})();
