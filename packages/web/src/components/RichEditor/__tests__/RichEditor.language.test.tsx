// @vitest-environment jsdom
/**
 * RichEditor.language.test.tsx — v1.0.x language + mode smoke tests
 *
 * 背景:RicherEditor 上次重构把 markdown 预览分支抽成 `renderPreviewContent`
 * (在 `renderEditor` 函数**外**),但 `dynamicStyleTag` 局部变量还留在
 * `renderEditor` 函数**内**。JavaScript 词法作用域下,`renderPreviewContent`
 * 看不到 `renderEditor` 的 `dynamicStyleTag`,所以 `case 'preview'` 走到
 * markdown 分支时会抛 `ReferenceError: Can't find variable: dynamicStyleTag`。
 *
 * 修:把 `dynamicStyleTag` 搬进 `renderPreviewContent` 内部。本测试锁住
 * 「markdown preview mode mount 不抛」这条契约,防止回归。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';

// Mock the heavy dependencies that aren't relevant to this smoke test.
// We replace them with minimal stand-ins so RichEditor can mount without
// pulling in the entire markdown pipeline, CodeMirror, antd Card, etc.

// CodeMirror needs DOM measurement that jsdom can't satisfy, so use a stub.
vi.mock('../CodeMirrorSource', () => ({
  default: React.forwardRef((props: { value?: string; onChange?: (v: string) => void }, _ref) => (
    <textarea
      data-testid="cm-stub"
      value={props.value || ''}
      onChange={(e) => props.onChange?.(e.target.value)}
    />
  )),
}));

// StyleConfigPanel is irrelevant to the smoke test.
vi.mock('../StyleConfigPanel', () => ({
  default: () => null,
  DEFAULT_STYLE_CONFIG: {},
}));

// WechatFormatter pulls in copy-to-clipboard + Tauri dialog mocks we don't need.
vi.mock('../WechatFormatter', () => ({
  default: () => null,
}));

// Export pipeline — only triggered by export button, but mock to be safe.
vi.mock('html2canvas', () => ({ default: vi.fn() }));
vi.mock('jspdf', () => ({ default: vi.fn() }));

// antd's Card / Modal / Message can render in jsdom; no mock needed.

import RichEditor from '../index';

describe('RichEditor markdown preview mode (ReferenceError regression)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    cleanup();
  });

  it('does not throw when rendering markdown in preview mode', () => {
    expect(() => {
      render(<RichEditor value="# hello" mode="preview" language="markdown" />);
    }).not.toThrow();
  });

  it('does not throw when rendering markdown in split mode', () => {
    expect(() => {
      render(<RichEditor value="# hello" mode="split" language="markdown" />);
    }).not.toThrow();
  });

  it('does not throw when rendering markdown in source mode', () => {
    expect(() => {
      render(<RichEditor value="# hello" mode="source" language="markdown" />);
    }).not.toThrow();
  });

  it('does not throw when rendering html in preview mode (iframe sandbox path)', () => {
    expect(() => {
      render(<RichEditor value="<p>hi</p>" mode="preview" language="html" />);
    }).not.toThrow();
  });

  it('does not throw when rendering json in source mode (no-preview path)', () => {
    expect(() => {
      render(<RichEditor value='{"a":1}' mode="source" language="json" />);
    }).not.toThrow();
  });

  it('does not log a ReferenceError to console.error in markdown preview mode', () => {
    render(<RichEditor value="# hi" mode="preview" language="markdown" />);
    const refErrors = errorSpy.mock.calls.filter((args) =>
      args.some((a) => typeof a === 'string' && a.includes("Can't find variable: dynamicStyleTag")),
    );
    expect(refErrors).toEqual([]);
  });
});

describe('RichEditor HTML pass-through (regression: HTML file silently turned into markdown)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    cleanup();
  });

  it('passes HTML value through to CodeMirror without converting to markdown', () => {
    // v1.0.x bug regression: HTML 文件 (有 <!DOCTYPE> / <html> 标签) 之前
    // 被 RichEditor 的 isHtmlLike 自动检测命中,整篇走 Turndown 转 markdown
    // —— 用户编辑的是 markdown,保存时 markdown 写回 .html 文件,**数据丢失**。
    // 修后:value 原文进,onChange 原文出,不做任何格式转换。
    const html = '<!DOCTYPE html>\n<html lang="zh-CN">\n<head><title>x</title></head>\n<body><h1>hi</h1></body>\n</html>';
    let received: string | undefined;
    render(
      <RichEditor
        value={html}
        mode="source"
        language="html"
        onChange={(v) => { received = v; }}
      />,
    );
    // onChange 不应被 mount 触发;但 value prop 直接渲染到 CodeMirror。
    // 我们用 CodeMirror 的 textarea stub 拿当前显示内容。
    const ta = document.querySelector('[data-testid="cm-stub"]') as HTMLTextAreaElement | null;
    expect(ta).not.toBeNull();
    // 关键契约:HTML 文本原样传给 CodeMirror,没有任何 markdown 转换痕迹
    // (没有 `# hi` / `**hi**` / `##` 之类)
    expect(ta?.value).toBe(html);
    expect(ta?.value).not.toMatch(/^#\s/m); // 没有 markdown 标题
    expect(ta?.value).toContain('<!DOCTYPE html>');
    expect(ta?.value).toContain('<h1>hi</h1>');
    expect(received).toBeUndefined(); // mount 不触发 onChange
  });

  it('does not call isHtmlLike auto-conversion on a value that happens to look like HTML', () => {
    // 即便 valueFormat='markdown' (已删,默认行为),HTML-like value
    // 也不应被偷偷转 markdown。language='markdown' 配合 HTML 内容
    // 仍然直接编辑 HTML 原文 (虽然高亮会怪,但不会偷偷转格式)。
    const htmlLike = '<!DOCTYPE html><body><p>hi</p></body>';
    let onChangeCount = 0;
    render(
      <RichEditor
        value={htmlLike}
        mode="source"
        language="markdown"
        onChange={() => { onChangeCount++; }}
      />,
    );
    const ta = document.querySelector('[data-testid="cm-stub"]') as HTMLTextAreaElement | null;
    expect(ta?.value).toBe(htmlLike);
    expect(ta?.value).not.toContain('# hi'); // 没被转成 markdown
    expect(onChangeCount).toBe(0);
  });
});
