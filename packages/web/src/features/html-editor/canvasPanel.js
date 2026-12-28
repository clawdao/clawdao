/**
 * canvasPanel.js —— 画布编辑层：**选中元素的操作条**（fix-49）。
 *
 * ⚠️ 本文件是**普通 JavaScript**，跑在预览文档里。
 *
 * ## 为什么是「跟着选中元素走」的浮动条
 *
 * 用户抱怨「好像有分层，而且占据全屏幕」—— 固定在底部/右侧的面板会**盖住画布**
 * （slide-editor 自带的属性面板就盖住了右侧三分之一）。
 * ⇒ 我们的操作条**贴在选中元素的上方**，不占固定位置，也不遮挡内容。
 *
 * ## 它提供什么（对应用户提的 3 件事）
 *
 * | 能力 | 控件 |
 * |---|---|
 * | 改尺寸 | `−` / **W×H 读数** / `+`（fix-50：改盒子，不是缩放渲染） |
 * | 编辑文字 | 双击元素（行内编辑）；这里给 `A− / A+` 调字号 |
 * | 图片 / 视频链接 | 链接输入框 + 「应用」 |
 * | 分层 | 置顶 / 上移 / 下移 / 置底 |
 * | 清理 | 复位（撤销本元素的所有变换） / 删除 |
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});

  var PANEL_ID = 'clawdao-canvas-panel';

  var PANEL_CSS = [
    '#clawdao-canvas-panel{position:fixed;z-index:2147483100;display:none;',
    'align-items:center;gap:6px;flex-wrap:wrap;max-width:min(94vw,720px);',
    'padding:6px 10px;border-radius:12px;background:rgba(17,24,39,.94);',
    'color:#e5e7eb;font:12px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;',
    'box-shadow:0 8px 28px rgba(0,0,0,.35);border:1px solid rgba(148,163,184,.25);}',
    '#clawdao-canvas-panel.clawdao-visible{display:flex;}',
    '#clawdao-canvas-panel .clawdao-tag{padding:2px 8px;border-radius:999px;',
    'background:rgba(34,211,238,.16);color:#67e8f9;white-space:nowrap;}',
    '#clawdao-canvas-panel button{cursor:pointer;border:1px solid rgba(148,163,184,.35);',
    'background:rgba(148,163,184,.14);color:#e5e7eb;border-radius:8px;padding:4px 9px;',
    'font:inherit;line-height:1.3;}',
    '#clawdao-canvas-panel button:hover{background:rgba(34,211,238,.22);border-color:#22d3ee;}',
    '#clawdao-canvas-panel button.clawdao-danger:hover{background:rgba(244,63,94,.25);border-color:#fb7185;}',
    '#clawdao-canvas-panel input{width:200px;border:1px solid rgba(148,163,184,.35);',
    'border-radius:8px;padding:4px 8px;background:rgba(15,23,42,.9);color:#e5e7eb;font:inherit;}',
    '#clawdao-canvas-panel input:focus{outline:none;border-color:#22d3ee;}',
    '#clawdao-canvas-panel .clawdao-sep{width:1px;height:18px;background:rgba(148,163,184,.3);}',
    '#clawdao-canvas-panel .clawdao-hint{color:#94a3b8;white-space:nowrap;}',
    '#clawdao-canvas-panel input.clawdao-size{width:58px;text-align:center;padding:3px 4px;}',
    '#clawdao-canvas-panel input.clawdao-size:disabled{opacity:.55;cursor:not-allowed;}',
    '#clawdao-canvas-panel .clawdao-x{opacity:.6;}'
  ].join('');

  /**
   * 创建操作条。
   *
   * @param {{layer: object}} opts
   */
  function create(opts) {
    var layer = opts.layer;
    var panel = null;
    var els = {};

    function ensurePanel() {
      if (panel && panel.parentNode) return panel;
      var style = document.createElement('style');
      style.setAttribute('data-clawdao-ui', 'style');
      style.textContent = PANEL_CSS;
      document.head.appendChild(style);

      panel = document.createElement('div');
      panel.id = PANEL_ID;
      panel.setAttribute('data-clawdao-ui', 'panel');

      els.tag = mk('span', 'clawdao-tag');
      panel.appendChild(els.tag);

      panel.appendChild(mkSep());
      els.sizeDown = mkButton('−', '缩小盒子', function () { layer.adjustSize(0.9); });
      els.sizeW = mkNumber('宽度（px）');
      els.sizeX = mk('span', 'clawdao-x', '×');
      els.sizeH = mkNumber('高度（px）');
      els.sizeUp = mkButton('+', '放大盒子', function () { layer.adjustSize(1.1); });
      panel.appendChild(els.sizeDown);
      panel.appendChild(els.sizeW);
      panel.appendChild(els.sizeX);
      panel.appendChild(els.sizeH);
      panel.appendChild(els.sizeUp);

      panel.appendChild(mkSep());
      els.fontDown = mkButton('A−', '字号变小', function () { layer.adjustFontSize(0.9); });
      els.fontUp = mkButton('A+', '字号变大', function () { layer.adjustFontSize(1.1); });
      panel.appendChild(els.fontDown);
      panel.appendChild(els.fontUp);

      panel.appendChild(mkSep());
      els.linkInput = document.createElement('input');
      els.linkInput.type = 'text';
      els.linkInput.placeholder = '图片 / 视频链接（http…）';
      els.linkInput.setAttribute('data-clawdao-ui', 'input');
      els.linkInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyLink();
        }
        e.stopPropagation();
      });
      els.linkApply = mkButton('应用', '把链接写进选中元素', applyLink);
      panel.appendChild(els.linkInput);
      panel.appendChild(els.linkApply);

      panel.appendChild(mkSep());
      panel.appendChild(mkButton('置顶', '移到最上层', function () { layer.setZOrder('front'); }));
      panel.appendChild(mkButton('上移', '上移一层', function () { layer.setZOrder('up'); }));
      panel.appendChild(mkButton('下移', '下移一层', function () { layer.setZOrder('down'); }));
      panel.appendChild(mkButton('置底', '移到最后面', function () { layer.setZOrder('back'); }));

      panel.appendChild(mkSep());
      panel.appendChild(mkButton('复位', '撤销本元素的所有变换', function () { layer.resetSelected(); }));
      panel.appendChild(mkButton('删除', '删除选中元素', function () { layer.deleteSelected(); }, 'clawdao-danger'));

      els.hint = mk('span', 'clawdao-hint', 'Alt+点击 选整块 · 双击 改字');
      panel.appendChild(els.hint);

      document.body.appendChild(panel);
      return panel;
    }

    function mk(tag, cls, text) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      return e;
    }

    function mkSep() {
      return mk('span', 'clawdao-sep');
    }

    /**
     * 尺寸数字输入框（**可编辑** ⇒ 用户能直接手填宽 / 高）。
     *
     * ⭐ `input` 事件 ⇒ **实时**生效（每敲一个字符就改元素）；
     *    `change` 事件 ⇒ 把框里的数字**回写成实际值**（夹取过的也要对齐）。
     */
    function mkNumber(title) {
      var input = document.createElement('input');
      input.type = 'number';
      input.min = '12';
      input.step = '1';
      input.title = title;
      input.className = 'clawdao-size';
      input.setAttribute('data-clawdao-ui', 'size-input');
      input.addEventListener('input', function () { applySize(); });
      input.addEventListener('change', function () { refresh(); });
      // ⭐ 聚焦时全选 ⇒ 直接打字就是**替换**，不用先删掉旧数字。
      input.addEventListener('focus', function () {
        try { this.select(); } catch (e) { /* 忽略 */ }
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          try { this.blur(); } catch (err) { /* 忽略 */ }
        }
        e.stopPropagation();
      });
      return input;
    }

    /** 把面板上的两个数字**实时**套用到选中元素。 */
    function applySize() {
      layer.setSize(els.sizeW.value, els.sizeH.value);
    }

    function mkButton(label, title, onClick, extraClass) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      if (extraClass) b.className = extraClass;
      b.setAttribute('data-clawdao-ui', 'button');
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        onClick();
        refresh();
      });
      b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      return b;
    }

    function applyLink() {
      var value = els.linkInput.value;
      if (layer.applyLink(value)) {
        els.linkInput.value = '';
      }
    }

    /** 面板贴着选中元素显示。 */
    function refresh() {
      var info = layer.describe();
      if (!info) {
        if (panel) panel.classList.remove('clawdao-visible');
        return;
      }
      ensurePanel();
      panel.classList.add('clawdao-visible');

      els.tag.textContent = describeTag(info);
      updateMetrics();
      var isText = info.fontSize > 0 && !/^(IMG|VIDEO|IFRAME|CANVAS|SVG|AUDIO)$/.test(info.tag);
      els.fontDown.style.display = isText ? '' : 'none';
      els.fontUp.style.display = isText ? '' : 'none';

      var hasLink = !!info.linkAttr;
      els.linkInput.style.display = hasLink ? '' : 'none';
      els.linkApply.style.display = hasLink ? '' : 'none';
      if (hasLink && document.activeElement !== els.linkInput) {
        els.linkInput.value = info.linkValue;
      }
      els.linkInput.placeholder = info.linkAttr === 'href' ? '链接地址（http…）' : '图片 / 视频链接（http…）';

      position();
    }

    /**
     * 只刷新「尺寸读数」（**拖动时每帧**调用 ⇒ 必须便宜）。
     *
     * ⭐ 用户原话：「改数字与拖动要实时同步，任何一方改动，另一方要同时调整」
     *   ⇒ 拖手柄时这里必须**每帧**跟着变，不能等松手才更新。
     *
     * ⭐ **不抢用户正在输入的框**：正在打字时不要回写那个输入框
     *   （否则用户刚敲的字符会被冲掉）。
     */
    function updateMetrics() {
      if (!panel) return;
      var info = layer.describe();
      if (!info) return;
      setNumber(els.sizeW, info.width);
      setNumber(els.sizeH, info.height);
      // ⭐ 文字块的高度是 auto（高度由内容决定）⇒ 不许手填高度。
      els.sizeH.disabled = info.mode === 'text';
      els.sizeH.title = info.mode === 'text' ? '高度由内容决定（自动）' : '高度（px）';
    }

    /** 回写数字（**跳过正在聚焦的那个**）。 */
    function setNumber(input, value) {
      if (!input) return;
      if (document.activeElement === input) return;
      input.value = String(Math.round(value));
    }

    function describeTag(info) {
      var names = {
        IMG: '图片', VIDEO: '视频', SVG: '图标', CANVAS: '画布', IFRAME: '嵌入',
        A: '链接', AUDIO: '音频', H1: '标题', H2: '标题', H3: '标题', H4: '标题',
        H5: '标题', H6: '标题', P: '段落', SPAN: '文本', BUTTON: '按钮', LI: '列表项'
      };
      var name = names[info.tag] || '元素';
      return name + (info.fontSize ? ' · ' + info.fontSize + 'px' : '');
    }

    /** 定位：优先放在选中元素上方，放不下就放下方。 */
    function position() {
      if (!panel) return;
      var el = layer.getSelected();
      if (!el) return;
      var rect = el.getBoundingClientRect();
      var pw = panel.offsetWidth;
      var ph = panel.offsetHeight;
      var vw = window.innerWidth;
      var vh = window.innerHeight;
      var x = rect.left + rect.width / 2 - pw / 2;
      if (x < 8) x = 8;
      if (x + pw > vw - 8) x = Math.max(8, vw - pw - 8);
      var y = rect.top - ph - 10;
      if (y < 8) y = rect.bottom + 10;
      if (y + ph > vh - 8) y = Math.max(8, vh - ph - 8);
      panel.style.left = Math.round(x) + 'px';
      panel.style.top = Math.round(y) + 'px';
    }

    return {
      refresh: refresh,
      updateMetrics: updateMetrics,
      position: position,
      destroy: function () {
        if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
        panel = null;
      }
    };
  }

  NS.panel = { create: create, PANEL_ID: PANEL_ID };
})();
