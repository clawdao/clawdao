/**
 * canvasLayer.js —— 画布编辑层：**交互主体**（fix-49）。
 *
 * ⚠️ 本文件是**普通 JavaScript**，跑在预览文档里（与 `editorGlue.js` 拼成一个脚本）。
 *
 * ## 它接管了什么
 *
 * slide-editor 自带一套交互（选中 / 拖拽 / 缩放手柄 / 双击改字），实测在真实 deck 上
 * 三个核心动作全废（详见 `docs/plans/v1/v1.0.33/fix-49-*.md`）。⇒ 这里**接管全部交互**，
 * 让 slide-editor 只保留「外壳」（工具条 / 页面导航 / 导出器）。
 *
 * ⭐ **同一族逻辑只留一份**：本层启用后，slide-editor 的点击 / 拖拽 / 手柄 / 双击
 * 一律不再生效（事件在 window 捕获阶段就被截断）—— 不存在「两套选择、两套手柄」。
 *
 * ## 交互约定
 *
 * | 操作 | 效果 |
 * |---|---|
 * | 单击 | 选中「整块」（最外层文本块 / 媒体 / 容器） |
 * | Alt/Option + 单击 | 选中上一级（整张卡片 / 整组） |
 * | 按住直接拖 | 移动（**不需要先选中**）—— 相对定位，兄弟元素不动 |
 * | 拖 8 个手柄 | **改盒子尺寸**（fix-50：不是等比缩放渲染）—— 容器宽高自由 / 媒体等比 / 文字只调宽（自动换行） |
 * | 工具条「添加文字」 | 落在**光标处**（没点过就落在视口中间）+ **置顶** + 明显配色 + 立刻可打字（fix-51） |
 * | 面板上的 W / H | **手填数字**改尺寸，**与拖手柄实时同步**（fix-51） |
 * | 双击 | 行内改文字 |
 * | Delete / Backspace | 删除选中元素 |
 * | Ctrl/Cmd + Z / Shift+Z | 撤销 / 重做（**本层自己的历史栈**） |
 * | Esc | 取消选择 / 退出文字编辑 |
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});
  var targets = NS.targets;
  var transform = NS.transform;

  /** slide-editor 自己的 UI —— 我们的手势不能让路。 */
  var EDITOR_UI_SELECTOR = '#slide-editor-toolbar,#slide-editor-properties,#slide-editor-navigator';
  /** deck 自己的翻页控件 —— 点击要放行，否则 deck 翻不了页。 */
  var DECK_CHROME_SELECTOR = '.bottombar,#navstate,.navstate';

  /** 元素 → 稳定序号（历史合并的 key 用）。 */
  var elementIds = new WeakMap();
  var elementIdSeq = 0;
  function idOf(el) {
    var v = elementIds.get(el);
    if (!v) {
      v = ++elementIdSeq;
      elementIds.set(el, v);
    }
    return v;
  }

  /**
   * 创建画布交互层。
   *
   * @param {{onSelect?: Function, onChange?: Function}} [opts]
   */
  function create(opts) {
    var options = opts || {};
    var selected = null;
    var drag = null;
    var resize = null;
    var editing = null;
    var history = [];
    var redoStack = [];
    var zCounter = 1000;
    var destroyed = false;
    /** ⭐ 最后一次在画布上的点击位置（「添加文字」要落在光标处）。 */
    var lastPointer = null;

    // ── 覆盖层（渲染在 canvasOverlay.js 里）────────────────────────
    var overlay = NS.overlay.create({
      onHandleDown: function (e, handle) { onHandlePointerDown(e, handle); }
    });

    /** 把轮廓与手柄贴到选中元素的**视觉**矩形上。 */
    function updateOverlay() {
      if (!selected) {
        overlay.hide();
        return;
      }
      // ⭐ 模式决定**哪些手柄有意义**（文字块只有左右手柄 ⇒ 高度是 auto）。
      var mode = NS.resize ? NS.resize.modeOf(selected) : 'box';
      overlay.update(selected.getBoundingClientRect(), mode);
      if (options.onOverlay) options.onOverlay();
    }

    // ── 选择 ────────────────────────────────────────────────────────
    function select(el) {
      if (selected === el) {
        updateOverlay();
        return;
      }
      selected = el || null;
      updateOverlay();
      if (options.onSelect) options.onSelect(selected);
    }

    function getSelected() {
      return selected;
    }

    // ── 历史（撤销 / 重做）─────────────────────────────────────────
    /**
     * 记一条历史。
     *
     * ⭐ `mergeKey`：**同一次连续操作**（例如在尺寸输入框里连续打字）合并成**一条**历史
     *   ⇒ 撤销一次就回到这一串操作之前，而不是逐字符回退。
     *   合并时**保留最早的 before**、**刷新 after** ⇒ 撤销/重做仍然精确。
     */
    function pushHistory(entry) {
      var last = history[history.length - 1];
      if (entry.mergeKey && last && last.mergeKey === entry.mergeKey) {
        last.redo = entry.redo;
        redoStack.length = 0;
        if (options.onChange) options.onChange();
        return;
      }
      history.push(entry);
      if (history.length > 100) history.shift();
      redoStack.length = 0;
      if (options.onChange) options.onChange();
    }

    function undo() {
      var entry = history.pop();
      if (!entry) return false;
      entry.undo();
      redoStack.push(entry);
      if (options.onChange) options.onChange();
      return true;
    }

    function redo() {
      var entry = redoStack.pop();
      if (!entry) return false;
      entry.redo();
      history.push(entry);
      if (options.onChange) options.onChange();
      return true;
    }

    function canUndo() { return history.length > 0; }
    function canRedo() { return redoStack.length > 0; }

    // ── 手势入口 ────────────────────────────────────────────────────
    function isEditorUi(target) {
      return !!(target && target.closest && target.closest(EDITOR_UI_SELECTOR));
    }

    function isDeckChrome(target) {
      return !!(target && target.closest && target.closest(DECK_CHROME_SELECTOR));
    }

    /**
     * 画布内的 `click` 一律**阻断冒泡**。
     *
     * ⭐ 为什么：`pointerdown` 阻断不了 `click` —— 它是**另一个事件**，仍会冒泡到
     * document ⇒ deck 自己的交互会照常发生（点图片弹灯箱、点投票卡投票…）。
     * 编辑态下这些都不该发生 ⇒ 在 window 捕获阶段把 `click` 掐掉。
     */
    function onClick(e) {
      if (destroyed) return;
      if (targets.isOwnUi(e.target)) return;
      if (isEditorUi(e.target)) return;
      if (isDeckChrome(e.target)) return;
      // ⭐ 正在改字 ⇒ **放行**：点击要能把光标放到别处（拦掉就没法二次定位光标）。
      if (editing) return;
      e.stopPropagation();
      // 画布里的链接不该真的跳走。
      var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (anchor) e.preventDefault();
    }

    function onPointerDown(e) {
      if (destroyed) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (targets.isOwnUi(e.target)) return;      // 我们的手柄/面板自己处理
      if (isEditorUi(e.target)) return;           // slide-editor 的工具条放行
      if (editing) return;                        // 正在改字 ⇒ 让光标工作

      if (isDeckChrome(e.target)) {               // deck 自己的翻页控件放行
        select(null);
        return;
      }

      // ⭐ 记下这次点击的位置 ⇒「添加文字」落在**光标处**（用户原话）。
      lastPointer = { x: e.clientX, y: e.clientY };

      var hit = targets.resolveAt(e.clientX, e.clientY, { alt: e.altKey, keep: selected });
      if (!hit) {
        select(null);
        return;
      }

      select(hit.el);
      focusCanvas();
      startDrag(hit.el, e);
      e.preventDefault();
      e.stopPropagation();
    }

    /**
     * 把焦点交给画布文档。
     *
     * ⭐ 为什么必须做：我们在 pointerdown 里 `preventDefault()`（为了压掉原生
     * 图片拖拽与文本选择）⇒ 浏览器的**默认聚焦行为也被取消** ⇒ 焦点仍留在
     * 宿主页面 ⇒ 键盘快捷键（Ctrl+Z / Delete / Esc）根本收不到事件。
     * ⇒ 显式聚焦 body（tabindex=-1），键盘事件才会落到预览文档里 ✓。
     */
    function focusCanvas() {
      try {
        // ⭐ 先聚焦**窗口**：预览 iframe 默认拿不到焦点（pointerdown 被
        //   preventDefault 掉了）⇒ 键盘事件会留在宿主页面，收不到。
        if (typeof window.focus === 'function') window.focus();
      } catch (e) {
        /* 忽略 */
      }
      try {
        if (!document.body) return;
        if (!document.body.hasAttribute('tabindex')) document.body.setAttribute('tabindex', '-1');
        if (document.activeElement !== document.body) {
          document.body.focus({ preventScroll: true });
        }
      } catch (e) {
        /* 忽略：老浏览器不支持 focus(options) */
      }
    }

    function startDrag(el, e) {
      var st = transform.stateOf(el);
      drag = {
        el: el,
        st: st,
        startX: e.clientX,
        startY: e.clientY,
        baseDx: st.dx,
        baseDy: st.dy,
        // ⭐ 拖拽前的完整状态（撤销时整份还原）。
        snap: transform.snapshot(st),
        moved: false
      };
    }

    function onPointerMove(e) {
      if (destroyed) return;
      if (resize) {
        e.preventDefault();
        e.stopPropagation();
        doResize(e);
        return;
      }
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      if (dx || dy) drag.moved = true;
      drag.st.dx = drag.baseDx + dx;
      drag.st.dy = drag.baseDy + dy;
      transform.applyState(drag.el, drag.st);
      updateOverlay();
    }

    function onPointerUp(e) {
      if (destroyed) return;
      if (resize) {
        e.preventDefault();
        e.stopPropagation();
        finishResize();
        return;
      }
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      var d = drag;
      drag = null;
      if (d.moved) {
        var el = d.el;
        var st = d.st;
        var before = d.snap;
        var after = transform.snapshot(st);
        pushHistory({
          label: '移动',
          undo: function () { transform.restore(el, st, before); updateOverlay(); },
          redo: function () { transform.restore(el, st, after); updateOverlay(); }
        });
      }
    }

    // ── 缩放（fix-50：改盒子，不是缩放渲染）────────────────────────
    function onHandlePointerDown(e, handle) {
      if (destroyed || !selected) return;
      if (!handle) return;
      // ⭐ 尺寸怎么算全部在 `canvasResize.js` 里（模式 / 手柄 / 锚点补偿）。
      resize = NS.resize.begin(selected, handle, e.clientX, e.clientY);
    }

    function doResize(e) {
      var r = resize;
      if (!r) return;
      NS.resize.update(r, e.clientX, e.clientY);
      updateOverlay();
    }

    function finishResize() {
      var r = resize;
      resize = null;
      if (!r) return;
      if (!NS.resize.end(r)) return;
      var el = r.el;
      var st = r.st;
      // ⭐ 缩放**之前**的完整状态 —— 撤销时整份还原（否则会连带撤销之前的拖拽）。
      var before = r.snap;
      var after = transform.snapshot(st);
      pushHistory({
        label: '改尺寸',
        undo: function () {
          transform.restore(el, st, before);
          updateOverlay();
        },
        redo: function () {
          transform.restore(el, st, after);
          updateOverlay();
        }
      });
    }

    // ── 文字编辑 ────────────────────────────────────────────────────
    function onDblClick(e) {
      if (destroyed) return;
      if (targets.isOwnUi(e.target) || isEditorUi(e.target)) return;
      if (isDeckChrome(e.target)) return;
      var hit = targets.resolveAt(e.clientX, e.clientY, {});
      if (!hit) return;
      var el = hit.el;
      if (targets.isMedia(el)) return;             // 图片/视频没有文字可改
      if (!el.textContent || !el.textContent.trim()) return;
      // ⭐ **掐断冒泡** ⇒ slide-editor 自己的双击编辑器不会同时启动
      //    （否则同一个元素上会挂两套 contenteditable/blur 监听 ⇒
    //      它把 contenteditable 关掉时 ours 误判成「失焦」⇒ 刚改的字丢失）。
      e.preventDefault();
      e.stopPropagation();
      startEditing(el, e);
    }

    /**
     * 进入行内编辑态。
     *
     * @param {HTMLElement} el
     * @param {{clientX:number, clientY:number}} e 光标位置（用来放光标）
     * @param {boolean} [selectAll] ⭐ 全选内容（新增文字时用 ⇒ 直接打字即替换占位符）
     */
    function startEditing(el, e, selectAll) {
      if (editing) commitEditing();
      var original = el.innerHTML;
      editing = {
        el: el,
        original: original,
        onBlur: function () { commitEditing(); },
        onKey: function (ev) {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            el.innerHTML = original;
            commitEditing();
          }
        }
      };
      el.setAttribute('contenteditable', 'true');
      el.classList.add('clawdao-editing');
      el.addEventListener('blur', editing.onBlur);
      el.addEventListener('keydown', editing.onKey);
      focusCanvas();
      el.focus();
      placeCaret(el, e);
      if (selectAll) selectAllText(el);
      updateOverlay();
    }

    /** 全选元素里的文字（新增文字时用：占位文字被选中 ⇒ 打字即替换）。 */
    function selectAllText(el) {
      try {
        var sel = window.getSelection ? window.getSelection() : null;
        if (!sel) return;
        sel.selectAllChildren(el);
      } catch (e) {
        /* 忽略 */
      }
    }

    /** 把光标放到用户双击的位置（而不是全选）。 */
    function placeCaret(el, e) {
      var sel = window.getSelection ? window.getSelection() : null;
      if (!sel) return;
      var range = null;
      try {
        if (document.caretRangeFromPoint) {
          range = document.caretRangeFromPoint(e.clientX, e.clientY);
        } else if (document.caretPositionFromPoint) {
          var pos = document.caretPositionFromPoint(e.clientX, e.clientY);
          if (pos) {
            range = document.createRange();
            range.setStart(pos.offsetNode, pos.offset);
            range.collapse(true);
          }
        }
      } catch (err) {
        range = null;
      }
      // ⭐ 必须确认光标**落在元素内部** —— 否则键盘输入会打到别的元素上
      //   （实测：双击标题时选区跑到了别处，敲的字没进标题）。
      if (range && el.contains && el.contains(range.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      // 兜底：光标放到元素最后一个文本节点的末尾。
      try {
        var node = el;
        while (node.lastChild) node = node.lastChild;
        if (node.nodeType === 3) {
          var r = document.createRange();
          r.setStart(node, node.textContent.length);
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
        }
      } catch (err2) {
        /* 忽略 */
      }
    }

    function commitEditing() {
      if (!editing) return;
      var rec = editing;
      editing = null;
      var el = rec.el;
      el.removeEventListener('blur', rec.onBlur);
      el.removeEventListener('keydown', rec.onKey);
      el.removeAttribute('contenteditable');
      el.classList.remove('clawdao-editing');
      if (el.innerHTML !== rec.original) {
        var after = el.innerHTML;
        pushHistory({
          label: '改字',
          undo: function () { el.innerHTML = rec.original; },
          redo: function () { el.innerHTML = after; }
        });
      }
      updateOverlay();
    }

    function isEditing() { return !!editing; }

    // ── 键盘 ────────────────────────────────────────────────────────
    /** 编辑文字时必须拦住的键（deck 用它们翻页）。 */
    var NAV_KEYS = {
      ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1,
      PageUp: 1, PageDown: 1, Home: 1, End: 1, ' ': 1
    };

    function onKeyDown(e) {
      if (destroyed) return;
      if (editing) {
        // ⭐⭐ 改字时：**只掐断冒泡**，**绝不** `preventDefault()`。
        //
        //   `preventDefault()` 会连带取消浏览器的**默认行为** ⇒
        //   **光标就不能移动了**（用户原话：「光标只能删除、不能移动」）。
        //   只 `stopPropagation()` ⇒ 事件不再到达 deck 的 document 级监听（不翻页），
        //   但浏览器**仍然照常移动光标** ✓
        //   （实测：ArrowLeft 的 anchorOffset 从 11 → 10）。
        if (NAV_KEYS[e.key]) {
          e.stopPropagation();
        }
        return;
      }
      // 面板里的输入框正在打字 ⇒ 别把 Delete / Ctrl+Z 抢走。
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      var mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        e.stopPropagation();
        redo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!selected) return;
        e.preventDefault();
        e.stopPropagation();
        deleteSelected();
        return;
      }
      if (e.key === 'Escape') {
        if (selected) {
          e.preventDefault();
          e.stopPropagation();
          select(null);
        }
      }
    }

    // ── 动作：删除 / 层级 / 链接 / 缩放 / 字号 / 复位 ────────────────
    function deleteSelected() {
      if (!selected) return false;
      var el = selected;
      var parent = el.parentNode;
      var next = el.nextSibling;
      var html = el.outerHTML;
      el.parentNode.removeChild(el);
      select(null);
      pushHistory({
        label: '删除',
        undo: function () {
          if (next && next.parentNode === parent) parent.insertBefore(el, next);
          else parent.appendChild(el);
          select(el);
        },
        redo: function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          select(null);
        }
      });
      return true;
    }

    function zIndexOf(el) {
      try {
        var z = parseInt(window.getComputedStyle(el).zIndex, 10);
        return isNaN(z) ? 0 : z;
      } catch (e) {
        return 0;
      }
    }

    function siblingsInSlide(el) {
      var slide = targets.slideOf(el);
      if (!slide) return [];
      var all = slide.querySelectorAll('*');
      var out = [];
      for (var i = 0; i < all.length; i++) {
        var node = all[i];
        if (node === el) continue;
        if (targets.isOwnUi(node)) continue;
        if (!targets.isVisibleBox(node)) continue;
        out.push(node);
      }
      return out;
    }

    /** 层级调整：front / back / up / down。 */
    function setZOrder(kind) {
      if (!selected) return false;
      var el = selected;
      var st = transform.stateOf(el);
      // z-index 只对定位元素生效 ⇒ 顺带把它变成相对定位（不改变视觉位置）。
      transform.applyState(el, st);
      var z = zIndexOf(el);
      var before = el.style.zIndex;
      if (kind === 'front') {
        el.style.zIndex = String(++zCounter);
      } else if (kind === 'back') {
        el.style.zIndex = String(--zCounter);
      } else {
        var others = siblingsInSlide(el);
        var list = [];
        for (var i = 0; i < others.length; i++) {
          var oz = zIndexOf(others[i]);
          if (kind === 'up' ? oz > z : oz < z) list.push({ el: others[i], z: oz });
        }
        if (!list.length) return false;
        list.sort(function (a, b) { return kind === 'up' ? a.z - b.z : b.z - a.z; });
        var target = list[0];
        el.style.zIndex = String(target.z);
        target.el.style.zIndex = String(z);
      }
      var after = el.style.zIndex;
      if (before === after) return false;
      pushHistory({
        label: '层级',
        undo: function () { el.style.zIndex = before; },
        redo: function () { el.style.zIndex = after; }
      });
      return true;
    }

    /** 给选中的元素设置链接（图片 / 视频 / 链接）。 */
    function applyLink(url) {
      if (!selected) return false;
      var el = selected;
      var attr = null;
      var tag = el.tagName;
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'SOURCE' || tag === 'IFRAME' || tag === 'AUDIO') attr = 'src';
      else if (tag === 'A') attr = 'href';
      if (!attr) return false;
      var before = el.getAttribute(attr) || '';
      var value = String(url || '').trim();
      if (!value) return false;
      if (before === value) return false;
      el.setAttribute(attr, value);
      pushHistory({
        label: '链接',
        undo: function () { el.setAttribute(attr, before); },
        redo: function () { el.setAttribute(attr, value); }
      });
      return true;
    }

    /** 链接能力：当前元素支持哪种链接？ */
    function linkAttrOf(el) {
      if (!el) return null;
      var tag = el.tagName;
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'SOURCE' || tag === 'IFRAME' || tag === 'AUDIO') return 'src';
      if (tag === 'A') return 'href';
      return null;
    }

    /**
     * 改盒子尺寸（面板上的 − / +）。
     *
     * ⭐ fix-50：不再是「渲染缩放」，而是**改 width/height**
     *   ⇒ 与手柄拖拽走**同一套**机制（`transform` 写盒子）。
     *   - 文字块：只改宽度（高度 auto ⇒ 文字自动换行）。
     *   - 媒体：宽高按同一倍率 ⇒ 不会变形。
     *   - 容器：宽高同时变。
     */
    function adjustSize(factor) {
      if (!selected) return false;
      var el = selected;
      var st = transform.stateOf(el);
      var mode = NS.resize ? NS.resize.modeOf(el) : 'box';
      var chrome = NS.resize ? NS.resize.chromeOf(el) : { w: 0, h: 0 };
      var size = transform.sizeOf(el);
      // ⭐ `sizeOf` 给的是 border-box；写进 style 的是 content-box（content-box 时）。
      var curW = Math.max(0, size.width - chrome.w);
      var curH = Math.max(0, size.height - chrome.h);
      var nextW = Math.max(NS.resize.MIN_SIZE, curW * factor);
      var nextH = mode === 'text' ? null : Math.max(NS.resize.MIN_SIZE, curH * factor);
      if (Math.abs(nextW - curW) < 0.01 && (nextH === null || Math.abs(nextH - curH) < 0.01)) {
        return false;
      }
      // ⭐ 改尺寸**之前**的完整状态 —— 撤销时整份还原。
      var before = transform.snapshot(st);
      st.width = nextW;
      st.height = nextH;
      // ⭐ **左上锚定**：改尺寸时 left/top 不动 ⇒ 与拖手柄（e / s 手柄）行为一致，
      //   也与「手填数字」一致 ⇒ 一条规则，不再有「数字一种锚点、手柄另一种锚点」。
      transform.applyState(el, st);
      updateOverlay();
      var after = transform.snapshot(st);
      pushHistory({
        label: '改尺寸',
        mergeKey: 'sizeinput:' + idOf(el),
        undo: function () { transform.restore(el, st, before); updateOverlay(); },
        redo: function () { transform.restore(el, st, after); updateOverlay(); }
      });
      return true;
    }

    /**
     * 按**面板上的数字**改尺寸（用户手填 W / H）。
     *
     * ⭐ 用户原话：「改数字与拖动要实时同步，任何一方改动，另一方要同时调整」
     *   ⇒ 这里改完立刻 `updateOverlay()` ⇒ 面板读数与元素**同一帧**对齐。
     *
     * @param {number|string} width  宽（px）
     * @param {number|string} height 高（px）；文字块忽略（高度是 auto）
     */
    function setSize(width, height) {
      if (!selected) return false;
      var el = selected;
      var st = transform.stateOf(el);
      var mode = NS.resize ? NS.resize.modeOf(el) : 'box';
      // ⭐ 面板读数是 **border-box**（`sizeOf` ⇒ `offsetWidth`）⇒ 用户填的数
      //   是「我看到的那个框有多大」⇒ content-box 元素要减掉 padding+border。
      var chrome = NS.resize ? NS.resize.chromeOf(el) : { w: 0, h: 0 };
      var w = parseFloat(width);
      var h = parseFloat(height);
      if (!isFinite(w) || w <= 0) return false;
      // ⭐ 文字块的高度是 auto（改了就破坏自动换行）⇒ 忽略高度。
      if (mode !== 'text' && (!isFinite(h) || h <= 0)) return false;
      var before = transform.snapshot(st);
      st.width = Math.max(NS.resize.MIN_SIZE, w - chrome.w);
      if (mode !== 'text') st.height = Math.max(NS.resize.MIN_SIZE, h - chrome.h);
      transform.applyState(el, st);
      updateOverlay();
      var after = transform.snapshot(st);
      pushHistory({
        label: '改尺寸',
        // ⭐ 连续打字合并成**一次**撤销（逐字符回退太难用）。
        mergeKey: 'sizeinput:' + idOf(el),
        undo: function () { transform.restore(el, st, before); updateOverlay(); },
        redo: function () { transform.restore(el, st, after); updateOverlay(); }
      });
      return true;
    }

    /**
     * 添加文字（接管 slide-editor 工具条的「添加文字」按钮）。
     *
     * ⭐ 用户原话：
     * > 「文字要落在光标的位置，同时，要至于最顶层，文字、背景与画布区分开。
     * >   不要点击添加文字，却看不到添加到哪里了」
     *
     * ⇒ ① 落在**最后点击的位置**（没点过就落在**视口中间**）；
     * ② **z-index 置顶**（不被别的内容盖住）；
     * ③ 白底 + 深色字 + 青色描边 ⇒ **任何底色**的画布上都看得见
     *    （slide-editor 原来写死 `color:#333` ⇒ 在深色 slide 上**根本看不见**）；
     * ④ 立刻进入编辑态并**全选占位文字** ⇒ 用户直接打字就替换。
     */
    function addText() {
      var slide = currentSlide();
      if (!slide) return false;
      var pt = lastPointer || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      var el = document.createElement('div');
      el.className = 'clawdao-new-text';
      el.textContent = '在此输入文字';
      // ⭐⭐ 用**逐条 longhand 属性**而不是 `cssText` 简写 ——
      //   `background` / `border` 这类简写在部分引擎里会被丢弃 ⇒ 文字又变成
      //   「透明底 + 无边框」⇒ 在深色 slide 上又看不见了。
      var s = el.style;
      s.position = 'absolute';
      s.left = '0px';
      s.top = '0px';
      // ⭐ 用 `width` 而不是 `min-width`：`min-width` 会**压住**用户拖出来的
      //   宽度（拖到 150px 仍是 180px ⇒ 手柄像是没反应）。
      s.width = '260px';
      s.padding = '12px 16px';
      s.backgroundColor = 'rgba(255, 255, 255, 0.94)';
      s.color = '#0f172a';
      s.borderWidth = '2px';
      s.borderStyle = 'solid';
      s.borderColor = '#22d3ee';
      s.borderRadius = '12px';
      s.fontSize = '32px';
      s.lineHeight = '1.35';
      s.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.28)';
      s.zIndex = String(++zCounter);
      s.cursor = 'text';
      slide.appendChild(el);
      // ⭐ 以点击点**为中心**摆放 ⇒ 文字正好落在光标处（用户一眼能看见）。
      var rect = el.getBoundingClientRect();
      var srect = slide.getBoundingClientRect();
      el.style.left = Math.round(pt.x - srect.left - rect.width / 2) + 'px';
      el.style.top = Math.round(pt.y - srect.top - rect.height / 2) + 'px';
      pushHistory({
        label: '添加文字',
        undo: function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          select(null);
        },
        redo: function () {
          slide.appendChild(el);
          select(el);
        }
      });
      select(el);
      focusCanvas();
      // ⭐ 立刻进入编辑态（占位文字全选 ⇒ 直接打字就替换）。
      startEditing(el, { clientX: pt.x, clientY: pt.y }, true);
      return true;
    }

    /**
     * 当前页。
     *
     * ⭐ 优先「**真的看得见**且带 `active` 类名」的那一页 ⇒ 落点永远在用户眼前。
     *   （deck 翻页时 slide-editor 的当前页索引可能滞后 ⇒ 不能只信它。）
     */
    function currentSlide() {
      var slides = document.querySelectorAll('.slide');
      var fallback = null;
      for (var i = 0; i < slides.length; i++) {
        var el = slides[i];
        if (!targets.isVisibleBox(el)) continue;
        if (el.classList && el.classList.contains('active')) return el;
        if (!fallback) fallback = el;
      }
      if (fallback) return fallback;
      if (options.currentSlide) return options.currentSlide();
      return null;
    }

    /** 字号 +/-（文字元素）。 */
    function adjustFontSize(factor) {
      if (!selected) return false;
      var el = selected;
      var st = transform.stateOf(el);
      var current = parseFloat(window.getComputedStyle(el).fontSize) || 16;
      var next = Math.max(6, Math.min(400, current * factor));
      if (Math.abs(next - current) < 0.01) return false;
      var before = el.style.fontSize;
      el.style.fontSize = Math.round(next * 100) / 100 + 'px';
      var after = el.style.fontSize;
      pushHistory({
        label: '字号',
        undo: function () { el.style.fontSize = before; },
        redo: function () { el.style.fontSize = after; }
      });
      return true;
    }

    /** 复位：撤销对这个元素的所有变换。 */
    function resetSelected() {
      if (!selected) return false;
      var el = selected;
      var st = transform.stateOf(el);
      if (!transform.isTouched(el)) return false;
      // ⭐ 复位本身也要**可撤销** ⇒ 记下复位前 / 复位后的完整样子。
      var before = transform.snapshotAll(el, st);
      transform.resetElement(el);
      var after = transform.snapshotAll(el, st);
      updateOverlay();
      pushHistory({
        label: '复位',
        undo: function () { transform.restoreAll(el, st, before); updateOverlay(); },
        redo: function () { transform.restoreAll(el, st, after); updateOverlay(); }
      });
      return true;
    }

    /** 面板要显示的状态。 */
    function describe() {
      if (!selected) return null;
      var attr = linkAttrOf(selected);
      var fontSize = parseFloat(window.getComputedStyle(selected).fontSize) || 0;
      // ⭐ fix-50：面板显示**实际尺寸**（W×H）而不是缩放百分比 ——
      //   百分比对「用户到底想要多大」没有直觉，px 才有。
      var size = transform.sizeOf(selected);
      return {
        el: selected,
        tag: selected.tagName,
        width: size.width,
        height: size.height,
        mode: NS.resize ? NS.resize.modeOf(selected) : 'box',
        fontSize: Math.round(fontSize * 10) / 10,
        linkAttr: attr,
        linkValue: attr ? (selected.getAttribute(attr) || '') : '',
        canUndo: canUndo(),
        canRedo: canRedo()
      };
    }

    // ── 启动 ────────────────────────────────────────────────────────
    function start() {
      overlay.ensure();
      overlay.hide();
      // ⭐ 全部挂在 **window 捕获阶段** ⇒ 比 deck / slide-editor 的
      //    document 级监听都早 ⇒ 我们说了算。
      window.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerup', onPointerUp, true);
      window.addEventListener('click', onClick, true);
      window.addEventListener('dblclick', onDblClick, true);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', updateOverlay);
      window.addEventListener('scroll', updateOverlay, true);
    }

    function destroy() {
      destroyed = true;
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('dblclick', onDblClick, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', updateOverlay);
      window.removeEventListener('scroll', updateOverlay, true);
      commitEditing();
      overlay.destroy();
    }

    start();

    return {
      select: select,
      getSelected: getSelected,
      clearSelection: function () { select(null); },
      updateOverlay: updateOverlay,
      undo: undo,
      redo: redo,
      canUndo: canUndo,
      canRedo: canRedo,
      deleteSelected: deleteSelected,
      setZOrder: setZOrder,
      applyLink: applyLink,
      adjustSize: adjustSize,
      setSize: setSize,
      addText: addText,
      adjustFontSize: adjustFontSize,
      resetSelected: resetSelected,
      describe: describe,
      isEditing: isEditing,
      commitEditing: commitEditing,
      destroy: destroy
    };
  }

  NS.layer = { create: create };
})();
