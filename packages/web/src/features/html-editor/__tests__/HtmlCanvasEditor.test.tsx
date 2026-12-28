/**
 * HtmlCanvasEditor —— 画布编辑器的**行为**守卫（宿主侧）。
 *
 * 钉住 5 件事：
 *   ① ⭐ 建预览会话时**带上编辑器脚本**（否则预览里没有编辑器）；
 *   ② ⭐ 收到 `ready` ⇒ 状态变成「画布编辑中」；
 *   ③ ⭐ 收到 `export-result` ⇒ **清洗后写盘**（编辑器注入的脚本不能进源文件）；
 *   ④ ⭐⭐ **令牌不对的消息一律不理**（预览是 opaque origin ⇒ 不能靠 origin）；
 *   ⑤ ⭐⭐ **别的窗口**发来的消息也不理（只认自己那个 iframe）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createPreviewSession: vi.fn(),
  buildPreviewFileUrl: vi.fn(),
  getGatewayUrl: vi.fn(() => 'http://127.0.0.1:5291'),
}));

vi.mock('../../../services/tauri', () => ({ invoke: mocks.invoke }));
vi.mock('../../../services/preview/htmlPreview', () => ({
  createPreviewSession: mocks.createPreviewSession,
  buildPreviewFileUrl: mocks.buildPreviewFileUrl,
}));
vi.mock('../../../services/http/gatewayBase', () => ({ getGatewayUrl: mocks.getGatewayUrl }));

import { HtmlCanvasEditor } from '../HtmlCanvasEditor';

beforeEach(() => {
  cleanup();
  mocks.invoke.mockReset();
  mocks.createPreviewSession.mockReset();
  mocks.buildPreviewFileUrl.mockReset();
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'write_text_file') return undefined;
    return undefined;
  });
  mocks.createPreviewSession.mockResolvedValue({ token: 'PREVIEW-TOKEN', expiresAt: 0 });
  mocks.buildPreviewFileUrl.mockReturnValue('http://127.0.0.1:5291/api/preview/PREVIEW-TOKEN/deck.html');
});

afterEach(() => {
  cleanup();
});

function setup() {
  const onContentChanged = vi.fn();
  const onClose = vi.fn();
  render(
    <HtmlCanvasEditor
      rootPath="/Users/me/project"
      filePath="deck.html"
      fileName="deck.html"
      onContentChanged={onContentChanged}
      onClose={onClose}
    />,
  );
  return { onContentChanged, onClose };
}

/** 从会话请求里抠出宿主注入的令牌。 */
function sessionToken(): string {
  const call = mocks.createPreviewSession.mock.calls[0];
  const script = (call?.[1] as { editorScript?: string } | undefined)?.editorScript ?? '';
  return /__CLAWDAO_EDITOR_TOKEN = "([^"]+)"/.exec(script)?.[1] ?? '';
}

function iframeEl(): HTMLIFrameElement {
  const el = document.querySelector('iframe[data-canvas-editor]');
  if (!el) throw new Error('iframe not found');
  return el as HTMLIFrameElement;
}

/** 模拟 iframe → 宿主的消息。 */
function fromIframe(data: unknown, source?: MessageEventSource) {
  window.dispatchEvent(
    new MessageEvent('message', { data, source: source ?? iframeEl().contentWindow }),
  );
}

describe('HtmlCanvasEditor —— 建会话', () => {
  it('⭐⭐ 建会话时带上编辑器脚本（bundle + 令牌 + 胶水）', async () => {
    setup();
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());
    const [root, options] = mocks.createPreviewSession.mock.calls[0] as [
      string,
      { editorScript?: string },
    ];
    expect(root).toBe('/Users/me/project');
    expect(options.editorScript).toContain('__openclawEditor');
    expect(options.editorScript).toContain('__CLAWDAO_EDITOR_TOKEN');
    expect(sessionToken().length).toBeGreaterThan(0);
  });

  it('⭐ 建会话失败 ⇒ 显示错误，不白屏', async () => {
    mocks.createPreviewSession.mockRejectedValue(new Error('gateway 未起'));
    setup();
    await waitFor(() => expect(screen.getByText(/gateway 未起/)).toBeInTheDocument());
  });
});

describe('HtmlCanvasEditor —— 消息', () => {
  it('⭐ 收到 ready ⇒ 状态变「画布编辑中」', async () => {
    setup();
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());
    fromIframe({ type: 'clawdao:editor:ready', token: sessionToken() });
    await waitFor(() =>
      expect(screen.getByTestId('html-canvas-editor-status')).toHaveTextContent('画布编辑中'),
    );
  });

  it('⭐⭐ 收到 export-result ⇒ 清洗后写盘', async () => {
    const onContentChanged = setup().onContentChanged;
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());

    fromIframe({
      type: 'clawdao:editor:export-result',
      token: sessionToken(),
      source: 'request',
      html:
        '<html><body><p>我的内容</p>' +
        '<script>window.showSlide = showSlide;\n// Make showSlide available globally</script>' +
        '<script data-clawdao-editor="1" src="/api/preview/X/__clawdao_editor.js"></script>' +
        '</body></html>',
    });

    await waitFor(() => {
      const call = mocks.invoke.mock.calls.find((c) => c[0] === 'write_text_file');
      expect(call).toBeTruthy();
    });
    const content = (mocks.invoke.mock.calls.find((c) => c[0] === 'write_text_file')?.[1] as {
      content: string;
    }).content;
    // ⭐ 用户的内容在。
    expect(content).toContain('我的内容');
    // ⭐ 编辑器注入的两处脚本**不在**。
    expect(content).not.toContain('window.showSlide = showSlide');
    expect(content).not.toContain('data-clawdao-editor');
    expect(onContentChanged).toHaveBeenCalled();
  });

  it('⭐⭐ 令牌不对 ⇒ 不写盘', async () => {
    setup();
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());
    fromIframe({
      type: 'clawdao:editor:export-result',
      token: 'WRONG',
      html: '<html><body>evil</body></html>',
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(mocks.invoke.mock.calls.some((c) => c[0] === 'write_text_file')).toBe(false);
  });

  it('⭐⭐ 别的窗口发来的 ⇒ 不写盘', async () => {
    setup();
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());
    fromIframe(
      {
        type: 'clawdao:editor:export-result',
        token: sessionToken(),
        html: '<html><body>evil</body></html>',
      },
      {} as MessageEventSource,
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(mocks.invoke.mock.calls.some((c) => c[0] === 'write_text_file')).toBe(false);
  });

  it('⭐ 收到 error ⇒ 显示错误', async () => {
    setup();
    await waitFor(() => expect(mocks.createPreviewSession).toHaveBeenCalled());
    fromIframe({ type: 'clawdao:editor:error', token: sessionToken(), message: '这份 HTML 里没有 .slide 元素' });
    await waitFor(() => expect(screen.getByText(/没有 \.slide 元素/)).toBeInTheDocument());
  });
});

describe('HtmlCanvasEditor —— 保存按钮', () => {
  it('⭐⭐ 点「保存到文件」⇒ 向 iframe 索要导出（带令牌）', async () => {
    setup();
    // ⭐ 等会话建好（令牌此时才写进 ref）——否则点击会被早退。
    await waitFor(() => expect(iframeEl().getAttribute('src')).toBeTruthy());
    // ⭐ 先等编辑器报 ready（按钮在 loading 期间是**禁用**的）。
    fromIframe({ type: 'clawdao:editor:ready', token: sessionToken() });
    await waitFor(() =>
      expect(screen.getByTestId('html-canvas-editor-status')).toHaveTextContent('画布编辑中'),
    );

    const win = iframeEl().contentWindow as unknown as { postMessage: (m: unknown, o: string) => void };
    const spy = vi.fn();
    win.postMessage = spy;

    fireEvent.click(screen.getByTestId('html-canvas-editor-save'));
    expect(spy).toHaveBeenCalled();
    const [msg] = spy.mock.calls[0] as [{ type: string; token: string }];
    expect(msg.type).toBe('clawdao:editor:request-export');
    expect(msg.token).toBe(sessionToken());
  });
});
