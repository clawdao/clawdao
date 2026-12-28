/**
 * exportSanitizer —— 「编辑器产物 → 可写回源文件的 HTML」的守卫。
 *
 * 钉住 5 件事：
 *   ① ⭐ **上游注入的 nav script 必须被剔掉**（否则用户 deck 自带的翻页脚本
 *      与它并存 ⇒ **一次按键翻两页**）；
 *   ② ⭐ **我们自己注入的 `<script src>` 也必须被剔掉**
 *      （上游 `exportClean()` 只认 `textContent`，外链脚本的正文是空串 ⇒ 会漏）；
 *   ③ ⭐ **用户自己的、只用到 `showSlide` 的脚本不能被误删**（只命中一个特征串）；
 *   ④ 其余内容**逐字保留**（不许顺手"规范化"）；
 *   ⑤ 报告里要能看出剔了几处、有没有命中上游 nav script。
 */

import { describe, it, expect } from 'vitest';

import {
  isEditorScript,
  sanitizeExportedHtml,
  stripCanvasUi,
  stripEditorArtifacts,
} from '../exportSanitizer';

/** 上游 `Exporter.exportClean()` 追加的那段 nav script（逐字取自上游源码）。 */
const UPSTREAM_NAV_SCRIPT = `
(function() {
  let currentSlide = 0;
  const slides = document.querySelectorAll('.slide');

  function showSlide(i) {
    slides.forEach((s, idx) => s.style.display = idx === i ? 'flex' : 'none');
  }

  // Initialize first slide
  showSlide(0);

  // Keyboard navigation
  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      currentSlide = (currentSlide + 1) % slides.length;
      showSlide(currentSlide);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      currentSlide = (currentSlide - 1 + slides.length) % slides.length;
      showSlide(currentSlide);
    }
  });

  // Make showSlide available globally for any existing code
  window.showSlide = showSlide;
})();
`;

describe('上游注入的 nav script', () => {
  it('⭐⭐ 被剔掉（否则一次按键翻两页）', () => {
    const html = `<html><body><script>${UPSTREAM_NAV_SCRIPT}</script></body></html>`;
    const out = stripEditorArtifacts(html);
    expect(out).not.toContain('window.showSlide = showSlide');
    expect(out).not.toContain('Make showSlide available globally');
    // 页面其余部分原样保留。
    expect(out).toContain('<html><body>');
    expect(out).toContain('</body></html>');
  });

  it('⭐⭐ 用户自己的「只用 showSlide」的脚本**不被误删**', () => {
    const userScript = `<script>function showSlide(i){ go(i); } showSlide(0);</script>`;
    const html = `<html><body>${userScript}</body></html>`;
    expect(stripEditorArtifacts(html)).toBe(html);
  });

  it('⭐ 两个特征必须**同时**命中才算上游注入', () => {
    // 只有赋值、没有那句注释 ⇒ 不是上游注入。
    expect(isEditorScript('', 'window.showSlide = showSlide;')).toBe(false);
    // 只有注释、没有赋值 ⇒ 不是上游注入。
    expect(isEditorScript('', '// Make showSlide available globally')).toBe(false);
    // 两个都有 ⇒ 是。
    expect(
      isEditorScript('', 'window.showSlide = showSlide;\n// Make showSlide available globally'),
    ).toBe(true);
  });
});

describe('我们自己注入的脚本', () => {
  it('⭐⭐ 带 data-clawdao-editor 标记的外链脚本被剔掉（正文为空也要剔）', () => {
    const html =
      '<html><body><p>x</p><script data-clawdao-editor="1" src="/api/preview/T/__clawdao_editor.js"></script></body></html>';
    const out = stripEditorArtifacts(html);
    expect(out).not.toContain('__clawdao_editor.js');
    expect(out).toContain('<p>x</p>');
  });

  it('⭐ 内联的引导脚本（含 __openclawEditor）被剔掉', () => {
    const html = `<html><body><script>window.__openclawEditor.enable();</script></body></html>`;
    expect(stripEditorArtifacts(html)).not.toContain('__openclawEditor');
  });

  it('⭐ 自闭合写法（<script … />）也能剔掉', () => {
    const html = '<html><body><script data-clawdao-editor="1" src="/x.js"/></body></html>';
    expect(stripEditorArtifacts(html)).not.toContain('data-clawdao-editor');
  });

  it('⭐⭐ 存储兜底脚本（data-clawdao-storage）被剔掉 ⇒ 不污染用户源文件', () => {
    // 背景：预览 iframe 是不透明源 ⇒ 页面里的 localStorage 会抛 SecurityError
    //      ⇒ sidecar 注入一段内存版兜底（shared/preview-storage.ts）
    //      ⇒ 它只该活在预览里，导出时必须按标记剔掉。
    const html =
      '<html><head><script data-clawdao-storage="1">(function(){/* shim */})();</script></head>' +
      '<body><p>x</p><script>console.log("user");</script></body></html>';
    const out = stripEditorArtifacts(html);
    expect(out).not.toContain('data-clawdao-storage');
    expect(out).not.toContain('shim');
    // 用户自己的脚本**不动**
    expect(out).toContain('console.log("user")');
  });
});

describe('其余内容逐字保留', () => {
  it('⭐ 不碰 CSS / body / 内联样式 / 用户脚本', () => {
    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<style>.slide{opacity:0}.slide.active{opacity:1}</style>
<script>console.log("deck ready");</script>
</head>
<body style="color: rgb(94, 48, 235);">
<section class="slide bg-deep active"><h1>标题</h1></section>
</body>
</html>`;
    expect(stripEditorArtifacts(html)).toBe(html);
  });

  it('⭐ 空输入不炸', () => {
    expect(stripEditorArtifacts('')).toBe('');
    expect(stripEditorArtifacts('   ')).toBe('   ');
  });
});

describe('sanitizeExportedHtml —— 带报告', () => {
  it('⭐ 报告剔了几处 + 是否命中上游 nav script', () => {
    const html = `<html><body>
<script>${UPSTREAM_NAV_SCRIPT}</script>
<script data-clawdao-editor="1" src="/api/preview/T/__clawdao_editor.js"></script>
<script>console.log("mine");</script>
</body></html>`;
    const { html: out, report } = sanitizeExportedHtml(html);
    expect(report.removed).toBe(2);
    expect(report.hasInjectedNavScript).toBe(true);
    expect(out).toContain('console.log("mine")');
    expect(out).not.toContain('window.showSlide = showSlide');
    expect(out).not.toContain('data-clawdao-editor');
  });

  it('干净文件 ⇒ removed = 0', () => {
    const html = '<html><body><p>ok</p></body></html>';
    const { report } = sanitizeExportedHtml(html);
    expect(report.removed).toBe(0);
    expect(report.hasInjectedNavScript).toBe(false);
  });
});

describe('⭐⭐⭐ stripCanvasUi —— 摘掉我们自己的画布 UI（fix-49）', () => {
  /** 覆盖层的真实形状：外层 div 里还有子 div（轮廓 + 8 个手柄）。 */
  const OVERLAY = `<div id="clawdao-canvas-overlay" data-clawdao-ui="overlay"><div class="clawdao-outline"></div><div class="clawdao-handle" data-handle="nw"></div><div class="clawdao-handle" data-handle="se"></div></div>`;
  const PANEL = `<div id="clawdao-canvas-panel" data-clawdao-ui="panel"><span class="clawdao-tag">标题</span><button data-clawdao-ui="button">置顶</button></div>`;
  const STYLE = `<style data-clawdao-ui="style">#clawdao-canvas-overlay{position:fixed}</style>`;

  it('⭐⭐⭐ 覆盖层 / 操作条 / 样式 全部摘掉', () => {
    const html = `<html><head>${STYLE}</head><body><p>用户内容</p>${OVERLAY}${PANEL}</body></html>`;
    const out = stripCanvasUi(html);
    expect(out).not.toContain('data-clawdao-ui');
    expect(out).not.toContain('clawdao-canvas-overlay');
    expect(out).not.toContain('clawdao-canvas-panel');
    expect(out).toContain('用户内容');
  });

  it('⭐⭐⭐ 嵌套的 div 要**整块**摘掉（不能只摘到第一个 `</div>`）', () => {
    const html = `<body>${OVERLAY}<p>after</p></body>`;
    const out = stripCanvasUi(html);
    expect(out).toBe('<body><p>after</p></body>');
  });

  it('⭐⭐ 用户自己的嵌套 div **不受影响**', () => {
    const html = `<body><div class="a"><div class="b"><div class="c">x</div></div></div></body>`;
    expect(stripCanvasUi(html)).toBe(html);
  });

  it('⭐⭐ 其余字节逐字保留', () => {
    const html = `<body><!-- 注释 --><p class="x">文字</p>${OVERLAY}</body>`;
    expect(stripCanvasUi(html)).toBe('<body><!-- 注释 --><p class="x">文字</p></body>');
  });

  it('⭐⭐ 空输入不炸', () => {
    expect(stripCanvasUi('')).toBe('');
  });

  it('⭐⭐ 清洗链路里也会摘（兜底）', () => {
    const html = `<body>${OVERLAY}${PANEL}<p>内容</p></body>`;
    const out = stripEditorArtifacts(html);
    expect(out).not.toContain('data-clawdao-ui');
    expect(out).toContain('内容');

    const { html: out2, report } = sanitizeExportedHtml(html);
    expect(out2).not.toContain('data-clawdao-ui');
    expect(report.removedUi).toBeGreaterThan(0);
  });
});
