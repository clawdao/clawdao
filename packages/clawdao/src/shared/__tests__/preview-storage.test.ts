/**
 * 预览的**存储兜底**（`shared/preview-storage.ts`）——
 * 「不透明源里 `localStorage` 直接抛 `SecurityError`」的兜底。
 *
 * ## 这一组用例钉住的真问题（2026-12-02 用户实测）
 *
 * 文件管理器的 HTML 预览 iframe 是 `sandbox="allow-scripts …"`（**故意不给
 * `allow-same-origin`**）⇒ 预览文档是**不透明源** ⇒ 页面只要在渲染路径上碰一下
 * `localStorage`（极常见）就**整页崩掉**：列表永远 0、状态栏停在「正在读取…」。
 *
 * ⇒ 兜底必须满足：**注入得够早**（先于页面自己的脚本）、**只在真存储不可用时**
 * 替换、**不把文档变成 quirks mode**。
 */

import { describe, expect, test } from 'bun:test';

import {
  PREVIEW_STORAGE_SHIM_MARKER_ATTR,
  PREVIEW_STORAGE_SHIM_SCRIPT,
  injectPreviewStorageShim,
} from '../preview-storage';

describe('injectPreviewStorageShim —— 注入位置', () => {
  test('⭐⭐ 插在 <head> 开头 ⇒ 先于页面自己的脚本执行', () => {
    const html =
      '<!doctype html><html><head><title>t</title><script>window.pageScript=1</script></head><body>y</body></html>';
    const out = injectPreviewStorageShim(html);

    const shimAt = out.indexOf(PREVIEW_STORAGE_SHIM_MARKER_ATTR);
    const pageScriptAt = out.indexOf('window.pageScript=1');
    expect(shimAt).toBeGreaterThan(-1);
    expect(shimAt).toBeLessThan(pageScriptAt);
    // 必须在 <head> 之内（不是 body 末尾）
    expect(out.indexOf('<head>')).toBeLessThan(shimAt);
    expect(shimAt).toBeLessThan(out.indexOf('</head>'));
  });

  test('⭐⭐ 没有 <head> 但有 doctype ⇒ 插在 doctype **之后**（放前面会退化成 quirks mode）', () => {
    const html = '<!doctype html><h1>hi</h1><script>window.pageScript=1</script>';
    const out = injectPreviewStorageShim(html);

    const shimAt = out.indexOf(PREVIEW_STORAGE_SHIM_MARKER_ATTR);
    expect(out.indexOf('<!doctype html>')).toBeLessThan(shimAt);
    expect(shimAt).toBeLessThan(out.indexOf('window.pageScript=1'));
    // doctype 仍然必须是文档的第一样东西
    expect(out.trimStart().startsWith('<!doctype html>')).toBe(true);
  });

  test('⭐ 有 <html> 但没 <head> ⇒ 插在 <html> 之后', () => {
    const html = '<html><body><script>window.pageScript=1</script></body></html>';
    const out = injectPreviewStorageShim(html);
    const shimAt = out.indexOf(PREVIEW_STORAGE_SHIM_MARKER_ATTR);
    expect(out.indexOf('<html>')).toBeLessThan(shimAt);
    expect(shimAt).toBeLessThan(out.indexOf('window.pageScript=1'));
  });

  test('片段（连 doctype 都没有）⇒ 放最前面', () => {
    const out = injectPreviewStorageShim('<div>x</div>');
    expect(out.indexOf(PREVIEW_STORAGE_SHIM_MARKER_ATTR)).toBeLessThan(out.indexOf('<div>'));
  });

  test('空串 / falsy ⇒ 原样返回（不炸）', () => {
    expect(injectPreviewStorageShim('')).toBe('');
  });
});

describe('兜底脚本本体', () => {
  test('⭐ 同时兜住 localStorage 与 sessionStorage', () => {
    expect(PREVIEW_STORAGE_SHIM_SCRIPT).toContain("patch('localStorage')");
    expect(PREVIEW_STORAGE_SHIM_SCRIPT).toContain("patch('sessionStorage')");
  });

  test('⭐ 真存储可用时**不动它**（先探一次，探通就 return）', () => {
    expect(PREVIEW_STORAGE_SHIM_SCRIPT).toContain('__clawdao_probe__');
    const patchIdx = PREVIEW_STORAGE_SHIM_SCRIPT.indexOf('var patch=function');
    const probeIdx = PREVIEW_STORAGE_SHIM_SCRIPT.indexOf('__clawdao_probe__');
    const defineIdx = PREVIEW_STORAGE_SHIM_SCRIPT.indexOf('Object.defineProperty');
    expect(patchIdx).toBeGreaterThan(-1);
    expect(probeIdx).toBeGreaterThan(patchIdx);
    // defineProperty 必须在探测之后 ⇒ 探通就不会走到替换
    expect(defineIdx).toBeGreaterThan(probeIdx);
  });

  test('⭐ 全程 try/catch（注入在用户自己的 HTML 里，异常不许影响页面）', () => {
    expect(PREVIEW_STORAGE_SHIM_SCRIPT.startsWith('(function(){try{')).toBe(true);
    expect(PREVIEW_STORAGE_SHIM_SCRIPT.trimEnd().endsWith('}catch(_){}})();')).toBe(true);
  });
});
