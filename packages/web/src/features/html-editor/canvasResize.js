/**
 * canvasResize.js —— 画布编辑层：**缩放怎么算**（fix-50）。
 *
 * ⚠️ 本文件是**普通 JavaScript**，跑在预览文档里（与 `editorGlue.js` 拼成一个脚本）。
 *
 * ## ⭐ 为什么不再是 `transform: scale()`
 *
 * fix-49 用 `transform: scale()` 做缩放 ⇒ 拖底部手柄时**整块一起等比缩小**
 * （图片、文字、连同被布局撑出来的空白一起缩）⇒ 用户原话：
 *
 * > 「希望从底部拖拽到红色边框的位置，图片和文字不改变，只要外框缩小就好。
 * > 但是，目前，是整个长方形会缩放，空白一直保留着」
 *
 * ⇒ 缩放的语义必须是**改盒子（width/height）**，而不是**缩放渲染**：
 * 改盒子 ⇒ 内容按自身规则响应（文字换行、图片按自身尺寸排布），
 * 外框自己变，内容不变 —— 这正是用户要的那件事。
 *
 * ## ⭐ 同一个机制同时解决「文字自动换行」
 *
 * 用户第二条诉求：
 *
 * > 「文字框，拖拽只能是缩放，期望自动换行，让文字自适应」
 *
 * 文字块改 `width` ⇒ 浏览器**天然**重新排版（实测：宽 448 → 300 时，
 * 同一段文字从 2 行变成 3 行）⇒ 不需要任何额外的「重排算法」。
 *
 * ## 三种模式（差异只在**参数**，机制只有一份）
 *
 * | 模式 | 判定 | 宽度 | 高度 | 可用手柄 |
 * |---|---|---|---|---|
 * | `text` 文字块 | `targets.isTextBlock` | 自由 | **不设**（auto ⇒ 自动换行） | 只有 `e` / `w` |
 * | `media` 媒体 | `targets.isMedia` | 等比 | 等比（不变形） | 全部 8 个 |
 * | `box` 容器 | 其余 | 自由 | 自由（外框自由变形） | 全部 8 个 |
 *
 * ## ⭐ 锚点：对边不动
 *
 * 盒模型从**左上角**生长 ⇒ 拖 `se` 时左上天然不动；拖 `nw` 时右下会跟着跑
 * ⇒ 用 `left/top`（相对定位偏移）把它**补回来** ⇒ 对角始终钉在原处。
 *
 * @see canvasTransform.js —— 状态（dx/dy/width/height）怎么写进 DOM
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});

  /** 最小盒子尺寸（再小就点不中了）。 */
  var MIN_SIZE = 12;

  /** 手柄 → 是否影响宽度。 */
  function affectsWidth(handle) {
    return handle === 'e' || handle === 'w' || handle === 'ne' || handle === 'nw' || handle === 'se' || handle === 'sw';
  }

  /** 手柄 → 是否影响高度。 */
  function affectsHeight(handle) {
    return handle === 'n' || handle === 's' || handle === 'ne' || handle === 'nw' || handle === 'se' || handle === 'sw';
  }

  /** 手柄 → 是否动左边（动左边 ⇒ 需要补 `left` 偏移）。 */
  function movesLeft(handle) {
    return handle === 'w' || handle === 'nw' || handle === 'sw';
  }

  /** 手柄 → 是否动上边（动上边 ⇒ 需要补 `top` 偏移）。 */
  function movesTop(handle) {
    return handle === 'n' || handle === 'nw' || handle === 'ne';
  }

  function clampSize(value) {
    if (!isFinite(value)) return MIN_SIZE;
    return Math.max(MIN_SIZE, value);
  }

  function computedDisplay(el) {
    try {
      var cs = window.getComputedStyle(el);
      return cs && cs.display ? cs.display : 'block';
    } catch (e) {
      return 'block';
    }
  }

  /**
   * 元素的「内边距 + 边框」厚度。
   *
   * ⭐ 只有 `box-sizing: content-box` 时才有意义：
   *   `style.width` 在 content-box 下指的是**内容宽**，而我们量的是 `offsetWidth`
   *   （border-box）⇒ 两者差一个 chrome ⇒ 不补偿就会越拖越大。
   *   （真实 deck 有全局 `box-sizing:border-box`，但用户可以导入任意 HTML。）
   *
   * @returns {{w:number,h:number}} 需要补偿的 px
   */
  function chromeOf(el) {
    var none = { w: 0, h: 0 };
    try {
      var cs = window.getComputedStyle(el);
      if (!cs || cs.boxSizing === 'border-box') return none;
      var pl = parseFloat(cs.paddingLeft) || 0;
      var pr = parseFloat(cs.paddingRight) || 0;
      var bl = parseFloat(cs.borderLeftWidth) || 0;
      var br = parseFloat(cs.borderRightWidth) || 0;
      var pt = parseFloat(cs.paddingTop) || 0;
      var pb = parseFloat(cs.paddingBottom) || 0;
      var bt = parseFloat(cs.borderTopWidth) || 0;
      var bb = parseFloat(cs.borderBottomWidth) || 0;
      return { w: pl + pr + bl + br, h: pt + pb + bt + bb };
    } catch (e) {
      return none;
    }
  }

  /**
   * 缩放模式。
   *
   * @param {HTMLElement} el
   * @returns {'text'|'media'|'box'}
   */
  function modeOf(el) {
    var T = NS.targets;
    if (!T) return 'box';
    if (T.isMedia(el)) return 'media';
    if (T.isTextBlock(el)) return 'text';
    return 'box';
  }

  /**
   * 算一次缩放的目标盒子（**纯函数** —— 可单测、可变异验证）。
   *
   * @param {object} p
   * @param {string} p.handle     手柄名（nw/n/ne/e/se/s/sw/w）
   * @param {string} p.mode       缩放模式（text/media/box）
   * @param {number} p.startW     拖拽开始时的盒子宽（要写进 style.width 的那个尺寸）
   * @param {number} p.startH     拖拽开始时的盒子高
   * @param {number} p.dx         指针横向位移
   * @param {number} p.dy         指针纵向位移
   * @returns {{width:number|null, height:number|null, shiftX:number, shiftY:number}|null}
   *        `null` = 本次手势不产生任何变化（例如文字块拖上下/角手柄）。
   *        `width/height = null` = 该维度**不设**（保持 auto ⇒ 内容自适应）。
   */
  function plan(p) {
    var handle = p.handle;
    var w0 = p.startW;
    var h0 = p.startH;
    var dx = p.dx || 0;
    var dy = p.dy || 0;
    var width;
    var height;

    if (p.mode === 'text') {
      // ⭐ 文字块：**只调宽度** ⇒ 文字自动换行；高度交给内容。
      //   角手柄会同时动高度（与「高度 auto」矛盾）⇒ 文字模式**只有左右两个手柄**。
      if (handle !== 'e' && handle !== 'w') return null;
      width = movesLeft(handle) ? w0 - dx : w0 + dx;
      return {
        width: clampSize(width),
        height: null,
        shiftX: movesLeft(handle) ? dx : 0,
        shiftY: 0
      };
    }

    if (p.mode === 'media') {
      // ⭐ 媒体：**等比** ⇒ 图片/视频不会被拉变形。
      var kx = affectsWidth(handle)
        ? (w0 + (movesLeft(handle) ? -dx : dx)) / (w0 || 1)
        : 1;
      var ky = affectsHeight(handle)
        ? (h0 + (movesTop(handle) ? -dy : dy)) / (h0 || 1)
        : 1;
      // 角手柄取**主导轴**（相对变化更大的那根轴 ⇒ 更跟手）。
      var k;
      if (affectsWidth(handle) && affectsHeight(handle)) {
        k = Math.abs(kx - 1) >= Math.abs(ky - 1) ? kx : ky;
      } else if (affectsWidth(handle)) {
        k = kx;
      } else {
        k = ky;
      }
      k = Math.max(0.02, k);
      width = w0 * k;
      height = h0 * k;
      // ⭐ 等比缩放时**对边那个点不动**（与旧的 `transform: scale` 观感一致）。
      var shiftX = 0;
      var shiftY = 0;
      if (movesLeft(handle)) shiftX = w0 - width;            // 右边钉住 ⇒ 左边让位
      else if (handle === 'n' || handle === 's') shiftX = (w0 - width) / 2; // 上下手柄：水平居中
      if (movesTop(handle)) shiftY = h0 - height;             // 下边钉住 ⇒ 上边让位
      else if (handle === 'e' || handle === 'w') shiftY = (h0 - height) / 2; // 左右手柄：垂直居中
      return {
        width: clampSize(width),
        height: clampSize(height),
        shiftX: shiftX,
        shiftY: shiftY
      };
    }

    // ── 容器（box）：宽高自由 ─────────────────────────────────────
    // ⭐ 用户图1 拖**底部**手柄 ⇒ 只有高度变 ⇒ 宽度不变 ⇒
    //   里面的图片（`width:100%`）与文字**尺寸完全不变**。
    if (affectsWidth(handle)) {
      width = movesLeft(handle) ? w0 - dx : w0 + dx;
    }
    if (affectsHeight(handle)) {
      height = movesTop(handle) ? h0 - dy : h0 + dy;
    }
    return {
      width: width === undefined ? null : clampSize(width),
      height: height === undefined ? null : clampSize(height),
      shiftX: movesLeft(handle) ? dx : 0,
      shiftY: movesTop(handle) ? dy : 0
    };
  }

  /**
   * 开始一次缩放手势。
   *
   * @param {HTMLElement} el
   * @param {string} handle
   * @param {number} startX 指针起始 x
   * @param {number} startY 指针起始 y
   * @returns {object} 手势状态（交给 `update` / `end`）
   */
  function begin(el, handle, startX, startY) {
    var T = NS.transform;
    var st = T.stateOf(el);
    var mode = modeOf(el);
    // ⭐ 快照必须在**任何改动之前**取（含 inline → inline-block 的提升），
    //   否则撤销会把那次提升留下来。
    var snap = T.snapshot(st);

    // ⭐ inline 的文字块**没有盒子** ⇒ 宽度手柄会毫无反应 ⇒ 提升为 inline-block。
    var needBlock = false;
    if (mode === 'text' && computedDisplay(el) === 'inline') {
      st.display = 'inline-block';
      T.applyState(el, st);
      needBlock = true;
    }

    var chrome = chromeOf(el);
    return {
      el: el,
      st: st,
      handle: handle,
      mode: mode,
      needBlock: needBlock,
      startX: startX,
      startY: startY,
      // ⭐ 缩放**之前**的完整状态 —— 撤销时整份还原。
      snap: snap,
      // ⭐ 起始盒子尺寸 —— 每次 pointermove 都**从起点重算**（不累加），
      //   否则拖拽过程中尺寸会漂移。
      startW: Math.max(0, (el.offsetWidth || 0) - chrome.w),
      startH: Math.max(0, (el.offsetHeight || 0) - chrome.h),
      startDx: st.dx,
      startDy: st.dy,
      startWidth: st.width,
      startHeight: st.height,
      moved: false
    };
  }

  /**
   * 推进一次缩放手势（把结果写进元素）。
   *
   * @param {object} g 手势状态
   * @param {number} pointerX
   * @param {number} pointerY
   * @returns {boolean} 是否产生了变化
   */
  function update(g, pointerX, pointerY) {
    var T = NS.transform;
    var p = plan({
      handle: g.handle,
      mode: g.mode,
      startW: g.startW,
      startH: g.startH,
      dx: pointerX - g.startX,
      dy: pointerY - g.startY
    });
    if (!p) return false;
    // ⭐ 尺寸是**绝对值**（相对起点）⇒ 每帧都从起点重算，不会漂。
    g.st.width = p.width === null ? g.startWidth : p.width;
    g.st.height = p.height === null ? g.startHeight : p.height;
    g.st.dx = g.startDx + p.shiftX;
    g.st.dy = g.startDy + p.shiftY;
    if (g.needBlock) g.st.display = 'inline-block';
    T.applyState(g.el, g.st);
    g.moved = true;
    return true;
  }

  /**
   * 结束一次缩放手势。
   *
   * @param {object} g
   * @returns {boolean} 是否真的改过（用于决定要不要记历史）
   */
  function end(g) {
    if (!g) return false;
    if (!g.moved) return false;
    var T = NS.transform;
    return g.st.width !== g.startWidth
      || g.st.height !== g.startHeight
      || g.st.dx !== g.startDx
      || g.st.dy !== g.startDy;
  }

  NS.resize = {
    MIN_SIZE: MIN_SIZE,
    modeOf: modeOf,
    plan: plan,
    begin: begin,
    update: update,
    end: end,
    chromeOf: chromeOf,
    affectsWidth: affectsWidth,
    affectsHeight: affectsHeight,
    movesLeft: movesLeft,
    movesTop: movesTop
  };
})();
