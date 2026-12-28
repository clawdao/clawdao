/**
 * canvasTargets.js —— 画布编辑层：**什么可以被抓住** 的判定（fix-49）。
 *
 * ⚠️ 本文件是**普通 JavaScript**（不是 TypeScript）—— 它跑在**预览文档**里，
 *    与 `editorGlue.js` 一起被拼成**一个脚本**注入。
 *
 * ## 为什么不用 slide-editor 的 `data-editor-id`
 *
 * slide-editor 用 `LayoutEngine.shouldBeEditable()` 判定可编辑元素，实测在真实
 * deck（v3）上有三个硬伤：
 *
 * 1. **`<button>` 被标记为可编辑，却永远点不中** —— 它的点击处理里有
 *    `if (tagName === 'BUTTON') return;` ⇒ 主页那 4 张投票卡片（整页最显眼的
 *    内容）全部无法选中（实测：class 里有 `slide-editor-editable`，点击无反应）。
 * 2. **有元素子节点的裸 `<div>` 一律不可编辑** —— 于是 `.lp-badge`（文字徽章）
 *    之外的整块卡片都选不到。
 * 3. 它把 `.slide` 的兄弟节点也标成可编辑，**分不清层级** ⇒ 用户看到的现象是
 *    「点不住 / 看不出谁在最上面 / 有东西占据全屏幕」。
 *
 * ⇒ 这里用**自己的规则**，并且规则是**可单测的纯逻辑**（命中测试通过参数注入）。
 *
 * ## 三条判定规则（按优先级）
 *
 * 1. **媒体**：图片 / 视频 / 图标（svg、canvas）—— 原子单元，点击即选中。
 * 2. **文本块**：含可见文本、且**元素子节点全是行内标签**的元素。
 *    取**最外层**的那个文本块 ⇒ 点标题里的某个字，选中的是整条标题；
 *    点卡片里的某张文字，选中的是整张卡片（这正是用户要的「整块拖走」）。
 * 3. **容器**：点到了既没有媒体也没有文本块的区域时，退到**面积 < 80% 幻灯片**
 *    的容器上 —— ⭐ 这条守卫直接消灭「一个元素占据全屏幕，点不动」。
 *
 * 「父块」用 **Alt/Option + 点击** 取得（bento 同款语义）。
 */

/* eslint-disable */
(function () {
  'use strict';

  var NS = (window.__clawdaoCanvas = window.__clawdaoCanvas || {});

  /** 永远不作为编辑目标。 */
  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, NOSCRIPT: 1, TEMPLATE: 1,
    BR: 1, HR: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, OPTION: 1,
    HEAD: 1, TITLE: 1, BASE: 1, PARAM: 1
  };

  /** 媒体 = 原子单元（图片 / 视频 / 图标）。 */
  var MEDIA_TAGS = { IMG: 1, VIDEO: 1, AUDIO: 1, IFRAME: 1, CANVAS: 1, SVG: 1, PICTURE: 1 };

  /** 行内标签 —— 「文本块」的子元素只能是这些。 */
  var INLINE_TAGS = {
    SPAN: 1, B: 1, I: 1, EM: 1, STRONG: 1, A: 1, SMALL: 1, BR: 1, MARK: 1,
    U: 1, S: 1, SUB: 1, SUP: 1, CODE: 1, ABBR: 1, CITE: 1, Q: 1, KBD: 1,
    VAR: 1, TIME: 1, LABEL: 1, IMG: 1, SVG: 1, WBR: 1, FONT: 1
  };

  /** 容器目标最多能覆盖幻灯片的多少（超过 ⇒ 视为「占满全屏」，不自动选中）。 */
  var CONTAINER_AREA_LIMIT = 0.8;

  function has(el) {
    return !!(el && el.tagName && SKIP_TAGS[el.tagName]);
  }

  /** 是我们自己（编辑器）画的 UI 吗？ */
  function isOwnUi(el) {
    if (!el || !el.closest) return false;
    return !!el.closest('[data-clawdao-ui]');
  }

  /** 元素所在的幻灯片（不在任何一页里 ⇒ null）。 */
  function slideOf(el) {
    if (!el || !el.closest) return null;
    return el.closest('.slide');
  }

  /** 元素是否真的有可见的盒子。 */
  function isVisibleBox(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (!r || r.width < 2 || r.height < 2) return false;
    var cs = null;
    try {
      cs = window.getComputedStyle(el);
    } catch (e) {
      cs = null;
    }
    if (cs) {
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      var op = parseFloat(cs.opacity);
      if (!isNaN(op) && op <= 0.01) return false;
    }
    return true;
  }

  /** 媒体元素？ */
  function isMedia(el) {
    return !!(el && el.tagName && MEDIA_TAGS[el.tagName]);
  }

  /** 元素是否含「自己的」可见文本（子元素里的文字不算）。 */
  function ownText(el) {
    if (!el) return '';
    var text = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3 && n.textContent) text += n.textContent;
    }
    return text.trim();
  }

  /**
   * 文本块：含可见文本，且**元素子节点全是行内标签**。
   *
   * ⭐ 这条规则让「整块」成为默认选择单位：
   *   `<button class="lp-item"><b>1</b><span>5 分钟写文章</span>…</button>`
   *   ⇒ 整张卡片是一个文本块 ⇒ 点卡片里的字选中的是**卡片**。
   */
  function isTextBlock(el) {
    if (!el || has(el)) return false;
    if (!el.textContent || !el.textContent.trim()) return false;
    for (var i = 0; i < el.children.length; i++) {
      var child = el.children[i];
      if (!INLINE_TAGS[child.tagName]) return false;
    }
    return true;
  }

  /** 容器：可以是「整块」，但自动选中时不得超过幻灯片面积的 80%。 */
  function isContainerCandidate(el) {
    if (!el || has(el)) return false;
    if (el.tagName === 'BODY' || el.tagName === 'HTML') return false;
    if (el.classList && (el.classList.contains('slide') || el.classList.contains('deck'))) return false;
    return true;
  }

  function areaRatio(el, slide) {
    if (!el || !slide) return 1;
    var a = el.getBoundingClientRect();
    var b = slide.getBoundingClientRect();
    if (!b || !b.width || !b.height) return 1;
    var ratio = (a.width * a.height) / (b.width * b.height);
    return isNaN(ratio) ? 1 : ratio;
  }

  /** 默认命中测试：取光标下**从上到下**的所有元素。 */
  function defaultHitTest(x, y) {
    if (document.elementsFromPoint) {
      var stack = document.elementsFromPoint(x, y);
      if (stack && stack.length) return stack;
    }
    if (document.elementFromPoint) {
      var one = document.elementFromPoint(x, y);
      return one ? [one] : [];
    }
    return [];
  }

  /** 点是否落在元素的盒子内。 */
  function containsPoint(el, x, y) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (!r) return false;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  /**
   * 解析「这个点该选中谁」。
   *
   * @param {number} x 客户区坐标
   * @param {number} y 客户区坐标
   * @param {{hitTest?: Function, alt?: boolean, keep?: HTMLElement}} [opts]
   *        `keep` = 当前已选中的元素；点它内部时**保持选择**（见下）。
   * @returns {{el: HTMLElement, kind: string}|null}
   */
  function resolveAt(x, y, opts) {
    var options = opts || {};
    var hit = options.hitTest || defaultHitTest;
    var stack = hit(x, y) || [];
    if (!stack.length) return null;

    var slide = null;
    var i;
    var el;
    for (i = 0; i < stack.length; i++) {
      el = stack[i];
      if (!el || !el.closest) continue;
      if (isOwnUi(el)) continue;
      if (slideOf(el)) { slide = slideOf(el); break; }
    }
    if (!slide) return null;

    // ── 规则 0：点「已选中元素」内部 ⇒ 保持选择 ────────────────────
    // ⭐ 没有这条，点标题的下边缘就会突然选中它里面的 span（因为子元素
    //   溢出了父元素的盒子）⇒ 手感极差（bento 用 selectFromInside:false
    //   规避同一问题）。
    //   ⚠️ 只有当**命中栈顶部就是它的子元素**时才保持 —— 若它被别的元素
    //   盖住了，仍要选盖在上面的那个（否则「点不出谁在最上面」）。
    if (options.keep && !options.alt && options.keep.contains) {
      var topEl = null;
      for (i = 0; i < stack.length; i++) {
        if (stack[i] && !isOwnUi(stack[i])) { topEl = stack[i]; break; }
      }
      if (topEl && options.keep.contains(topEl) && containsPoint(options.keep, x, y)) {
        return { el: options.keep, kind: 'current' };
      }
    }

    // ── 规则 1 + 2：媒体 / 最外层文本块 ────────────────────────────
    // ⭐ 先算出「**被点到的那一层**」：命中栈自上而下，第一个
    //    **媒体或文本块**（= 用户眼里的一个「东西」）。
    var unit = null;
    var unitIndex = -1;
    for (i = 0; i < stack.length; i++) {
      el = stack[i];
      if (!el || !el.tagName) continue;
      if (isOwnUi(el) || has(el)) continue;
      if (slideOf(el) !== slide) continue;
      if (!isVisibleBox(el)) continue;
      if (isMedia(el) || isTextBlock(el)) {
        unit = el;
        unitIndex = i;
        break;
      }
    }

    if (unit) {
      // ⭐⭐ 若有**不相干**的元素排在它上面（= 盖在它上面）
      //   ⇒ 用户点到的是那个盖子，不是被盖住的 ⇒ 交给容器规则。
      //   （实测：卡片被别的块盖住时，点下去选中了「看不见的那个」。）
      var cover = null;
      for (i = 0; i < unitIndex; i++) {
        var u = stack[i];
        if (!u || !u.tagName) continue;
        if (isOwnUi(u) || has(u)) continue;
        if (u.contains && u.contains(unit)) continue;   // 祖先 ⇒ 正常嵌套
        if (unit.contains && unit.contains(u)) continue; // 后代 ⇒ 正常嵌套
        cover = u;
        break;
      }
      if (cover) return resolveContainer(stack, slide, options);

      if (isMedia(unit)) {
        // ⭐ Alt+点击 ⇒ 要「更外一层」（整张卡片 / 整组），媒体也一样。
        if (options.alt) {
          var mediaParent = parentUnit(unit, slide);
          if (mediaParent) return { el: mediaParent, kind: 'container' };
        }
        return { el: unit, kind: 'media' };
      }

      // 文本块 ⇒ 往上找**最外层**的文本块祖先（点标题里的字 ⇒ 选中整条标题）。
      var outer = unit;
      var up = outer.parentElement;
      while (up && up !== slide && isTextBlock(up) && isVisibleBox(up)) {
        outer = up;
        up = up.parentElement;
      }
      if (options.alt) {
        var textParent = parentUnit(outer, slide);
        if (textParent) return { el: textParent, kind: 'container' };
      }
      return { el: outer, kind: 'text' };
    }

    // ── 规则 3：容器（限面积，防「占满全屏」）────────────────────
    return resolveContainer(stack, slide, options);
  }

  /**
   * 容器规则：命中栈自上而下，取第一个「像样的容器」。
   *
   * ⭐ **面积 < 80% 幻灯片**才算数 ⇒ 消灭「一个元素占据全屏幕，点不动」。
   */
  function resolveContainer(stack, slide, options) {
    var i;
    var el;
    for (i = 0; i < stack.length; i++) {
      el = stack[i];
      if (!el || !el.tagName) continue;
      if (isOwnUi(el) || has(el)) continue;
      if (slideOf(el) !== slide) continue;
      if (!isContainerCandidate(el) || !isVisibleBox(el)) continue;
      if (areaRatio(el, slide) >= CONTAINER_AREA_LIMIT) continue;
      return { el: el, kind: 'container' };
    }
    // Alt + 点击 ⇒ 直接要「更外一层」（哪怕它占满全屏，也是用户明确要的）。
    if (options && options.alt) {
      var anchor = stack[0];
      var outerUnit = parentUnit(anchor, slide);
      if (outerUnit) return { el: outerUnit, kind: 'container' };
    }
    return null;
  }

  /**
   * 元素的「父块」—— 从元素往上找第一个可作为整块操作的祖先。
   * （排除 `.slide` / `.deck` / body / html —— 它们就是「占满全屏幕」的那些。）
   */
  function parentUnit(el, slide) {
    var base = slide || slideOf(el);
    var node = el ? el.parentElement : null;
    while (node && node !== base) {
      if (!isOwnUi(node) && !has(node) && isContainerCandidate(node) && isVisibleBox(node)) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  NS.targets = {
    SKIP_TAGS: SKIP_TAGS,
    MEDIA_TAGS: MEDIA_TAGS,
    INLINE_TAGS: INLINE_TAGS,
    CONTAINER_AREA_LIMIT: CONTAINER_AREA_LIMIT,
    isOwnUi: isOwnUi,
    slideOf: slideOf,
    isVisibleBox: isVisibleBox,
    isMedia: isMedia,
    ownText: ownText,
    isTextBlock: isTextBlock,
    isContainerCandidate: isContainerCandidate,
    areaRatio: areaRatio,
    defaultHitTest: defaultHitTest,
    containsPoint: containsPoint,
    resolveAt: resolveAt,
    parentUnit: parentUnit
  };
})();
