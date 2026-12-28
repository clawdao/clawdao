/**
 * canvasOverlay.js —— 画布编辑层的**覆盖层**（fix-49）。
 *
 * ⚠️ 本文件是**普通 JavaScript**，跑在预览文档里（与 `editorGlue.js` 拼成一个脚本）。
 *
 * ## 它只管一件事
 *
 * 把「选中轮廓 + 8 个缩放手柄」贴在**选中元素的视觉矩形**上。
 *
 * ⭐ 为什么要独立成文件：`canvasLayer.js` 里有交互、有历史、有变换落地，
 *   再塞渲染就会顶破 800 行的硬门槛 ⇒ 拆开（不是加豁免）。
 *
 * ## ⭐ 手柄为什么必须**贴在元素上**
 *
 * slide-editor 自己的手柄是**散落在画布上**的（实测：8 个方块各在各的位置，
 *   根本不在元素边上 ⇒ 用户完全不知道该拉哪个）。
 * ⇒ 这里按元素的 `getBoundingClientRect()` 逐个定位，角手柄在角、边手柄在边。
 *
 * ## 命中区放大
 *
 * 手柄只有 12px ⇒ 直接点很难点中 ⇒ 用 `::after{inset:-7px}` 把命中区撑到 26px。
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});

  var OVERLAY_ID = 'clawdao-canvas-overlay';

  /** 缩放手柄（顺时针）。 */
  var HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  var HANDLE_CURSOR = {
    nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize',
    se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize'
  };

  var OVERLAY_CSS = [
    '#clawdao-canvas-overlay{position:fixed;inset:0;pointer-events:none;z-index:2147483000;}',
    '#clawdao-canvas-overlay .clawdao-outline{position:fixed;box-sizing:border-box;',
    'border:2px solid #22d3ee;border-radius:2px;pointer-events:none;',
    'box-shadow:0 0 0 1px rgba(0,0,0,.45);}',
    '#clawdao-canvas-overlay .clawdao-handle{position:fixed;box-sizing:border-box;width:12px;height:12px;',
    'background:#fff;border:2px solid #0891b2;border-radius:2px;pointer-events:auto;}',
    '#clawdao-canvas-overlay .clawdao-handle::after{content:"";position:absolute;inset:-7px;}',
    '#clawdao-canvas-overlay .clawdao-handle:hover{background:#22d3ee;}',
    '.clawdao-editing{outline:2px dashed #22d3ee !important;outline-offset:2px;}'
  ].join('');

  /**
   * 创建覆盖层。
   *
   * @param {{onHandleDown?: Function}} [opts]
   *        `onHandleDown(event, handleName)` —— 手柄被按下去时回调。
   */
  function create(opts) {
    var options = opts || {};
    var onHandleDown = options.onHandleDown || function () {};
    var overlay = null;
    var outline = null;
    var handleEls = {};

    function ensure() {
      if (overlay && overlay.parentNode) return overlay;
      var style = document.createElement('style');
      style.setAttribute('data-clawdao-ui', 'style');
      style.textContent = OVERLAY_CSS;
      document.head.appendChild(style);

      overlay = document.createElement('div');
      overlay.id = OVERLAY_ID;
      overlay.setAttribute('data-clawdao-ui', 'overlay');

      outline = document.createElement('div');
      outline.className = 'clawdao-outline';
      outline.setAttribute('data-clawdao-ui', 'outline');
      overlay.appendChild(outline);

      for (var i = 0; i < HANDLES.length; i++) {
        var h = document.createElement('div');
        h.className = 'clawdao-handle';
        h.setAttribute('data-clawdao-ui', 'handle');
        h.setAttribute('data-handle', HANDLES[i]);
        h.style.cursor = HANDLE_CURSOR[HANDLES[i]];
        h.addEventListener('pointerdown', function (e) {
          var name = e.target && e.target.getAttribute ? e.target.getAttribute('data-handle') : null;
          if (!name) return;
          e.preventDefault();
          e.stopPropagation();
          onHandleDown(e, name);
        });
        overlay.appendChild(h);
        handleEls[HANDLES[i]] = h;
      }
      document.body.appendChild(overlay);
      return overlay;
    }

    function hideHandles() {
      for (var i = 0; i < HANDLES.length; i++) {
        var el = handleEls[HANDLES[i]];
        if (el) el.style.display = 'none';
      }
    }

    /**
     * 把轮廓与手柄贴到某个**视觉矩形**上。
     *
     * @param {DOMRect} rect 选中元素的视觉矩形
     * @param {string} [mode] 缩放模式（`text` / `media` / `box`）
     *        ⭐ 文字模式**只留左右两个手柄** —— 文字的高度是 auto，
     *        上下/角手柄对它没有意义（`plan()` 会直接返回 null）。
     */
    function update(rect, mode) {
      if (!rect || (!rect.width && !rect.height)) {
        hide();
        return;
      }
      ensure();
      outline.style.display = 'block';
      outline.style.left = rect.left + 'px';
      outline.style.top = rect.top + 'px';
      outline.style.width = rect.width + 'px';
      outline.style.height = rect.height + 'px';

      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var positions = {
        nw: [rect.left, rect.top],
        n: [cx, rect.top],
        ne: [rect.left + rect.width, rect.top],
        e: [rect.left + rect.width, cy],
        se: [rect.left + rect.width, rect.top + rect.height],
        s: [cx, rect.top + rect.height],
        sw: [rect.left, rect.top + rect.height],
        w: [rect.left, cy]
      };
      for (var i = 0; i < HANDLES.length; i++) {
        var name = HANDLES[i];
        var p = positions[name];
        var h = handleEls[name];
        if (!h) continue;
        // ⭐ 文字模式只显示左右手柄（其余的拖了也没反应 ⇒ 不给）。
        var visible = mode !== 'text' || name === 'e' || name === 'w';
        h.style.display = visible ? 'block' : 'none';
        h.style.left = p[0] - 6 + 'px';
        h.style.top = p[1] - 6 + 'px';
      }
    }

    function hide() {
      if (outline) outline.style.display = 'none';
      hideHandles();
    }

    function destroy() {
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      overlay = null;
      outline = null;
      handleEls = {};
    }

    return {
      update: update,
      hide: hide,
      destroy: destroy,
      ensure: ensure
    };
  }

  NS.overlay = { create: create, HANDLES: HANDLES, OVERLAY_ID: OVERLAY_ID };
})();
