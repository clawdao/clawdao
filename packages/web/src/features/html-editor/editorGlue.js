/**
 * editorGlue.js —— 跑在**预览文档**里的胶水（fix-48）。
 *
 * ⚠️ 本文件是**普通 JavaScript**（不是 TypeScript）—— 它会被原样拼在
 * vendored 的 slide-editor bundle 之后，一起作为**一个脚本文件**发给 sidecar，
 * 再由 sidecar 注入到预览文档里。
 *
 *   [bundle]  ← slide-editor 本体（定义 window.__openclawEditor）
 *   [token]   ← window.__CLAWDAO_EDITOR_TOKEN = "<随机令牌>"
 *   [glue]    ← 本文件
 *
 * ## 它干三件事
 *
 * 1. ⭐ **切页同步**：slide-editor 用 inline `display` 切页，而真实 deck
 *    （如 v3）用 `.active` + `opacity` 控制可见性 ⇒ 编辑器切到第 3 页时，
 *    那一页 `display:flex` 但 `opacity:0` ⇒ **屏幕上是一片空白**（已实测）。
 *    ⇒ 这里探测出 deck 的「可见性类名」，并在切页时同步它。
 * 2. ⭐ **导出回传**：编辑器工具条的「导出 / 保存」本来是**下载文件**，
 *    在 ClawDao 里应该**写回源文件** ⇒ 这里拦截下载，改成把 HTML 回传给宿主。
 * 3. ⭐ **消息桥**：宿主要「保存」时 postMessage 索要一份干净 HTML。
 *
 * ## fix-49：画布交互层
 *
 * slide-editor 自带的交互（选中 / 拖拽 / 缩放手柄 / 双击改字）在真实 deck 上
 * 三个核心动作全废 ⇒ 这里**接管全部交互**（`canvasLayer.js`），让 slide-editor
 * 只保留外壳（工具条 / 页面导航 / 导出器）。
 *
 * ⭐ **接管方式**：我们的监听器全部挂在 **window 捕获阶段** ⇒ 比 deck 与
 * slide-editor 的 document 级监听都早 ⇒ 事件在我们这儿就被截断 ⇒
 * **不存在「两套选择 / 两套手柄」并存**。
 *
 * ## 为什么用令牌而不是 origin 校验
 *
 * 预览 iframe 是 `sandbox`（**无 `allow-same-origin`**）⇒ opaque origin ⇒
 * `event.origin` 恒为 `"null"` ⇒ 只能靠**随机令牌**判真伪。
 */

/* eslint-disable */
(function () {
  'use strict';

  var TOKEN = (typeof window !== 'undefined' && window.__CLAWDAO_EDITOR_TOKEN) || '';
  var PROTOCOL = {
    ready: 'clawdao:editor:ready',
    requestExport: 'clawdao:editor:request-export',
    exportResult: 'clawdao:editor:export-result',
    error: 'clawdao:editor:error'
  };

  if (!TOKEN) {
    console.error('[ClawDaoEditor] 缺少 __CLAWDAO_EDITOR_TOKEN —— 拒绝启动');
    return;
  }

  // ── 状态 ────────────────────────────────────────────────────────────
  var state = {
    /** 全部 `.slide` 元素（文档顺序）。 */
    slides: [],
    /** deck 用哪个类名控制「当前可见页」（探测出来的；探测不到就是 null）。 */
    visClass: null,
    /** 载入时的可见页下标 —— 导出时恢复它，用户的源文件就还是「从第一页开始」。 */
    initialActiveIndex: -1,
    /** 编辑器当前停在第几页。 */
    currentIndex: 0,
    /** 「刚才那次 class 改动是我们自己做的」⇒ class 观察器要忽略它。 */
    pendingActive: null,
    /** fix-49：画布交互层（layer + panel）。 */
    canvas: null
  };

  // ── 工具 ────────────────────────────────────────────────────────────
  function log() {
    var args = Array.prototype.slice.call(arguments);
    console.log.apply(console, ['[ClawDaoEditor]'].concat(args));
  }

  function slideList() {
    return Array.prototype.slice.call(document.querySelectorAll('.slide'));
  }

  /** 这个元素「真的看得见」吗（不看 inline display，只看渲染结果）。 */
  function isReallyVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var cs = getComputedStyle(el);
    if (!cs) return false;
    if (cs.display === 'none') return false;
    if (cs.visibility === 'hidden') return false;
    var op = parseFloat(cs.opacity);
    return isNaN(op) ? true : op > 0.01;
  }

  // ── ① 可见性类名探测 ────────────────────────────────────────────────
  /**
   * 找出「哪个类名决定了这一页看不看得见」。
   *
   * 做法（**自证式**，不靠猜类名）：
   *   1. 找出当前**看得见**的那一页 V 与**看不见**的那一页 H；
   *   2. 候选 = V 有而 H 没有的类名；
   *   3. 逐个试：把候选类名临时加到 H 上（**先关掉 transition**，否则 opacity
   *      是动画出来的，读到的是旧值）⇒ 若 H 变可见 ⇒ 它就是可见性类名。
   *
   * ⭐ 对 v3 deck：V = `slide bg-deep active`，H = `slide bg-cream`
   *   ⇒ 候选 = [`bg-deep`, `active`] ⇒ `bg-deep` 加上去 H 仍然不可见（它只管底色）
   *   ⇒ `active` 加上去 H 变可见 ⇒ **命中 `active`** ✓
   *
   * ⭐ **扫描前先把所有页的 transition 关掉**（探测完恢复）：
   *   deck 的 `.slide` 有 `transition: opacity .45s` ⇒ 页面刚加载时**正在过渡**，
   *   此时读到的 opacity 是**动画中间值**（可能还是 0）⇒ 会被误判成
   *   「没有可见页」⇒ 探测直接失败（实测：iframe 里加载时 `visClass=null`）。
   *   关掉 transition 后读到的是**终值**，探测才是确定的 ✓。
   */
  function detectVisibilityClass(slides) {
    if (!slides || slides.length < 2) return null;
    var saved = [];
    var i;
    for (i = 0; i < slides.length; i++) {
      saved.push(slides[i].style.transition);
      slides[i].style.transition = 'none';
    }
    try {
      return probeVisibilityClass(slides);
    } finally {
      for (i = 0; i < slides.length; i++) {
        slides[i].style.transition = saved[i];
      }
    }
  }

  function probeVisibilityClass(slides) {
    var visible = null;
    var hidden = null;
    for (var i = 0; i < slides.length; i++) {
      if (isReallyVisible(slides[i])) { visible = slides[i]; break; }
    }
    if (!visible) return null;
    for (var j = 0; j < slides.length; j++) {
      if (slides[j] !== visible && !isReallyVisible(slides[j])) { hidden = slides[j]; break; }
    }
    if (!hidden) return null;

    var candidates = [];
    Array.prototype.forEach.call(visible.classList, function (c) {
      if (c !== 'slide' && !hidden.classList.contains(c)) candidates.push(c);
    });

    for (var k = 0; k < candidates.length; k++) {
      var cls = candidates[k];
      var prevTransition = hidden.style.transition;
      var prevDisplay = hidden.style.display;
      hidden.style.transition = 'none';
      // ⭐ **必须清掉内联 display**：deck 自己是靠内联 `display:none` 翻页的
      //    （实测 v3：`slide.style.display = 'none' / 'flex'`）⇒ 不清掉的话，
      //    探针加了什么类都还是「看不见」⇒ 探测必然失败（visClass=null）。
      //    清掉之后由 CSS 的 `.slide{display:flex}` 接管，类名的作用才显现出来。
      hidden.style.display = '';
      hidden.classList.add(cls);
      var ok = isReallyVisible(hidden);
      hidden.classList.remove(cls);
      hidden.style.display = prevDisplay;
      hidden.style.transition = prevTransition;
      if (ok) return cls;
    }
    return null;
  }

  /** 把「可见性类名」放到第 index 页（其余页摘掉）。 */
  function applyActive(index) {
    if (!state.visClass || index < 0 || index >= state.slides.length) return;
    var needs = false;
    for (var i = 0; i < state.slides.length; i++) {
      if (state.slides[i].classList.contains(state.visClass) !== (i === index)) { needs = true; break; }
    }
    if (!needs) return;
    state.pendingActive = index;
    for (var j = 0; j < state.slides.length; j++) {
      state.slides[j].classList.toggle(state.visClass, j === index);
    }
  }

  // ── ② 观察器：把「编辑器切页」与「deck 自己翻页」双向对齐 ──────────
  function setupObservers() {
    if (typeof MutationObserver === 'undefined') return;

    var classObserver = new MutationObserver(function () {
      // 我们自己改的 ⇒ 忽略（否则会跟 style 观察器来回打乒乓）。
      if (state.pendingActive !== null) { state.pendingActive = null; return; }
      if (!state.visClass) return;
      var idx = -1;
      for (var i = 0; i < state.slides.length; i++) {
        if (state.slides[i].classList.contains(state.visClass)) { idx = i; break; }
      }
      if (idx < 0 || idx === state.currentIndex) return;
      // deck 自己翻页了 ⇒ 让编辑器跟上（否则编辑器的当前页与 deck 不一致）。
      state.currentIndex = idx;
      var ed = window.__openclawEditor;
      if (ed && typeof ed.setCurrentSlide === 'function') {
        try { ed.setCurrentSlide(idx); } catch (e) { /* 忽略 */ }
      }
    });

    var styleObserver = new MutationObserver(function () {
      if (!state.visClass) return;
      var idx = -1;
      for (var i = 0; i < state.slides.length; i++) {
        if (state.slides[i].style.display !== 'none') { idx = i; break; }
      }
      if (idx < 0) return;
      state.currentIndex = idx;
      applyActive(idx);
    });

    for (var k = 0; k < state.slides.length; k++) {
      classObserver.observe(state.slides[k], { attributes: true, attributeFilter: ['class'] });
      styleObserver.observe(state.slides[k], { attributes: true, attributeFilter: ['style'] });
    }
  }

  // ── ③ 导出 ──────────────────────────────────────────────────────────
  /**
   * 导出一份「干净」的 HTML。
   *
   * ⭐ **先把可见页恢复成载入时那一页**再导出 ——
   *   否则用户在编辑器里翻到第 5 页，导出的源文件就会「从第 5 页开始」。
   *
   * ⭐ 「摘掉我们的 UI」由 `ed.export` 的包装器统一负责（见 `startCanvasLayer`）
   *   ⇒ **只有一份实现**，任何导出路径都覆盖得到。
   */
  function exportDeckHtml() {
    var ed = window.__openclawEditor;
    if (!ed || typeof ed.export !== 'function') return null;

    var snapshot = null;
    if (state.visClass && state.initialActiveIndex >= 0) {
      snapshot = [];
      for (var i = 0; i < state.slides.length; i++) {
        snapshot.push(state.slides[i].classList.contains(state.visClass));
      }
      applyActive(state.initialActiveIndex);
    }
    var html;
    try {
      html = ed.export();
    } finally {
      if (snapshot) {
        for (var j = 0; j < state.slides.length; j++) {
          state.slides[j].classList.toggle(state.visClass, snapshot[j]);
        }
      }
    }
    return typeof html === 'string' ? html : null;
  }

  /** 把编辑器工具条的「导出/保存」从「下载文件」改成「回传给宿主」。 */
  function interceptDownloads() {
    var lastHtmlBlob = null;

    if (window.URL && typeof window.URL.createObjectURL === 'function') {
      var origCreate = window.URL.createObjectURL.bind(window.URL);
      window.URL.createObjectURL = function (obj) {
        if (obj && typeof obj.type === 'string' && obj.type.indexOf('text/html') === 0) {
          lastHtmlBlob = obj;
        }
        return origCreate(obj);
      };
    }

    if (typeof HTMLAnchorElement === 'undefined') return;
    var origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      var self = this;
      if (self.hasAttribute && self.hasAttribute('download') && lastHtmlBlob) {
        var blob = lastHtmlBlob;
        lastHtmlBlob = null;
        readBlobText(blob).then(
          function (html) { postExportResult(html, 'toolbar'); },
          function (err) { postError('读取导出内容失败：' + err); }
        );
        return; // ⭐ 抑制真实下载（ClawDao 里文件由宿主写盘）
      }
      return origClick.apply(self, arguments);
    };
  }

  function readBlobText(blob) {
    if (blob && typeof blob.text === 'function') return blob.text();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('read failed')); };
      fr.readAsText(blob);
    });
  }

  // ── ④ 消息桥 ────────────────────────────────────────────────────────
  function postToHost(type, payload) {
    var msg = { type: type, token: TOKEN };
    if (payload) {
      for (var k in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      }
    }
    try {
      // ⚠️ 目标 origin 只能是 '*'：宿主的 origin 可能是 tauri:// / http://localhost，
      //    而本窗口是 opaque origin（写具体 origin 会被浏览器拒收）。
      //    真伪由 token 保证。
      window.parent.postMessage(msg, '*');
    } catch (e) {
      console.error('[ClawDaoEditor] postMessage 失败', e);
    }
  }

  function postExportResult(html, source) {
    postToHost(PROTOCOL.exportResult, { html: html, source: source });
  }

  function postError(message) {
    postToHost(PROTOCOL.error, { message: String(message) });
  }

  window.addEventListener('message', function (event) {
    // 只认父窗口发来的（别的窗口塞消息进来一律不理）。
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    // ⭐ 令牌校验（opaque origin ⇒ 不能靠 origin）。
    if (data.token !== TOKEN) return;
    if (data.type === PROTOCOL.requestExport) {
      try {
        var html = exportDeckHtml();
        if (typeof html !== 'string') {
          postError('导出失败：编辑器 API 不可用');
          return;
        }
        postExportResult(html, 'request');
      } catch (e) {
        postError('导出失败：' + (e && e.message ? e.message : String(e)));
      }
    }
  });

  // ── ⑤ 启动 ──────────────────────────────────────────────────────────
  function start() {
    var ed = window.__openclawEditor;
    if (!ed || typeof ed.enable !== 'function') {
      postError('编辑器 bundle 未就绪');
      return;
    }

    state.slides = slideList();
    if (state.slides.length === 0) {
      postError('这份 HTML 里没有 `.slide` 元素 —— 它不是幻灯片 deck');
      return;
    }

    // ⭐ 必须在 `enable()` **之前**探测：enable() 会改 inline display，
    //    之后就没法用「哪一页可见」来判断了。
    state.visClass = detectVisibilityClass(state.slides);
    for (var i = 0; i < state.slides.length; i++) {
      if (state.visClass && state.slides[i].classList.contains(state.visClass)) {
        state.initialActiveIndex = i;
        break;
      }
      if (!state.visClass && isReallyVisible(state.slides[i])) {
        state.initialActiveIndex = i;
        break;
      }
    }
    log('slides=' + state.slides.length, 'visClass=' + state.visClass, 'initial=' + state.initialActiveIndex);

    try {
      ed.enable();
    } catch (e) {
      postError('启用编辑器失败：' + (e && e.message ? e.message : String(e)));
      return;
    }

    // ⭐ 同步包一层 `setCurrentSlide` ⇒ 切页时**立刻**把可见性类名也切过去
    //    （不等 MutationObserver 的微任务 ⇒ 不会闪一帧空白）。
    if (typeof ed.setCurrentSlide === 'function') {
      var origSet = ed.setCurrentSlide.bind(ed);
      ed.setCurrentSlide = function (index) {
        origSet(index);
        state.currentIndex = index;
        applyActive(index);
      };
    }

    setupObservers();
    interceptDownloads();
    startCanvasLayer(ed);
    postToHost(PROTOCOL.ready, { slides: state.slides.length });
  }

  // ── ⑥ 画布交互层（fix-49）──────────────────────────────────────────
  /**
   * 接管 slide-editor 的交互，并把它的工具条接到**我们的**选择与历史上。
   */
  function startCanvasLayer(ed) {
    var NS = window.__clawdaoCanvas;
    if (!NS || !NS.layer || !NS.panel) {
      postError('画布交互层缺失（canvasLayer / canvasPanel 未加载）');
      return;
    }

    // ⭐ 隐藏 slide-editor 的属性面板：它**固定在右侧**，盖住画布约三分之一 ⇒
    //    那一块根本点不到（用户「点不住」的一部分原因）。我们的操作条是
    //    **跟着选中元素走**的，不占地方。
    var props = document.getElementById('slide-editor-properties');
    if (props) props.style.display = 'none';

    var panel = null;
    var layer = NS.layer.create({
      onSelect: function () { if (panel) panel.refresh(); },
      onChange: function () { if (panel) panel.refresh(); },
      // ⭐ 拖动 / 缩放时**每帧**都要刷新尺寸读数（用户原话：「改数字与拖动要实时同步」）
      //   ⇒ 面板上的数字与元素**同一帧**对齐。
      onOverlay: function () {
        if (!panel) return;
        panel.updateMetrics();
        panel.position();
      },
      // ⭐ 当前页（deck 自己翻页时由胶水同步 ⇒ 见 setupObservers）。
      currentSlide: function () {
        return state.slides[state.currentIndex] || null;
      }
    });
    panel = NS.panel.create({ layer: layer });

    // ⭐ slide-editor 工具条上的「删除 / 撤销 / 重做」接到我们的实现上
    //    ⇒ 它不再是「点不动的死按钮」。
    ed.deleteSelected = function () { layer.deleteSelected(); };
    ed.undo = function () { layer.undo(); };
    ed.redo = function () { layer.redo(); };
    ed.canUndo = function () { return layer.canUndo(); };
    ed.canRedo = function () { return layer.canRedo(); };
    // ⭐⭐ 接管工具条的「添加文字」。
    //
    //    ⭐ slide-editor 原来的实现（用户原话：「不要点击添加文字，却看不到添加到哪里了」）：
    //      - `left:100px; top:100px` ⇒ **固定落在页眉底下**，不是光标处；
    //      - `color:#333` ⇒ 在**深色** slide 上**几乎看不见**；
    //      - 没有背景 ⇒ 与画布糊在一起；
    //      - `z-index:auto` ⇒ 会被别的内容盖住。
    //    ⇒ 换成我们的语义：落在**光标处**（没点过就落在视口中间）+ **置顶** +
    //      明显配色 + 立刻进入编辑态（占位文字全选 ⇒ 直接打字即替换）。
    ed.addText = function () { return layer.addText(); };
    ed.getSelectedElement = function () {
      var el = layer.getSelected();
      if (!el) return null;
      var rect = el.getBoundingClientRect();
      return {
        id: el.getAttribute('data-editor-id') || '',
        type: 'text',
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        content: el.textContent || undefined
      };
    };

    // ⭐ **接管导出**：任何导出路径（工具条的「导出」按钮、宿主的 requestExport）
    //    都必须先摘掉我们的 UI（覆盖层 / 操作条 / 样式）与「正在改字」的痕迹。
    //    ⚠️ 实测（浏览器真机）：工具条的导出走的是 slide-editor **自己**的
    //    `ed.export()`，根本不经过我们的 exportDeckHtml()
    //    ⇒ 覆盖层与操作条被**序列化进了用户的源文件**（导出结果里能搜到
    //    `clawdao-canvas` / `clawdao-editing`）。
    //    ⇒ 包装 `ed.export` ⇒ 「摘 UI」**只有一份实现**，且覆盖所有导出路径。
    if (typeof ed.export === 'function') {
      var origExport = ed.export.bind(ed);
      ed.export = function () {
        var detached = detachCanvasUi();
        var editing = detachEditingState();
        try {
          return origExport();
        } finally {
          restoreEditingState(editing);
          restoreCanvasUi(detached);
        }
      };
    }

    state.canvas = { layer: layer, panel: panel };
    // ⭐ 暴露给宿主 / 调试：宿主可以据此触发动作（选中、撤销、导出…）。
    NS.editor = { layer: layer, panel: panel };
    log('canvas layer started');
  }

  /** 导出前把我们的 UI 从 DOM 上摘下来（导出后再装回去）。 */
  function detachCanvasUi() {
    var removed = [];
    var nodes = document.querySelectorAll('[data-clawdao-ui]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node.parentNode) continue;
      removed.push({ node: node, parent: node.parentNode, next: node.nextSibling });
      node.parentNode.removeChild(node);
    }
    return removed;
  }

  function restoreCanvasUi(removed) {
    for (var i = 0; i < removed.length; i++) {
      var rec = removed[i];
      if (!rec.parent) continue;
      if (rec.next && rec.next.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.next);
      else rec.parent.appendChild(rec.node);
    }
  }

  /**
   * 导出前摘掉「正在改字」的痕迹（`clawdao-editing` class + `contenteditable`）。
   *
   * ⭐ 为什么要在**源头**摘：导出结果还会被拿去**回放预览**，
   *   带着编辑态的 class/属性出现在用户眼前是不对的。
   */
  function detachEditingState() {
    var touched = [];
    var nodes = document.querySelectorAll('.clawdao-editing');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      touched.push({
        el: el,
        className: el.getAttribute('class'),
        contentEditable: el.getAttribute('contenteditable')
      });
      el.classList.remove('clawdao-editing');
      el.removeAttribute('contenteditable');
    }
    return touched;
  }

  function restoreEditingState(touched) {
    for (var i = 0; i < touched.length; i++) {
      var rec = touched[i];
      if (!rec.el) continue;
      if (rec.className === null) rec.el.removeAttribute('class');
      else rec.el.setAttribute('class', rec.className);
      if (rec.contentEditable !== null) rec.el.setAttribute('contenteditable', rec.contentEditable);
    }
  }

  /**
   * 等到**资源都加载完**再启用编辑器。
   *
   * ⭐ 为什么：编辑器要量元素的位置（`getBoundingClientRect`）来决定
   *   「哪些元素可编辑、拖动时怎么算偏移」⇒ 图片没加载完时量出来是错的。
   */
  function whenReady(cb) {
    if (document.readyState === 'complete') {
      setTimeout(cb, 0);
      return;
    }
    window.addEventListener('load', function () {
      if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
        document.fonts.ready.then(cb, cb);
      } else {
        cb();
      }
    });
  }

  whenReady(start);
})();
