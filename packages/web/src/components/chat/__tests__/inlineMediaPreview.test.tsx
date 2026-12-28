// @vitest-environment jsdom
/**
 * inlineMediaPreview.test.tsx — v1.0.33 / plan 078 · 组件级守卫
 *
 * 守的是**用户真正看到的那条链路**：
 *   「agent 产出一张图 ⇒ 消息气泡下面直接出现这张图（不是破图、不是三跳进 Dock）」
 *
 * 覆盖：
 *   G4 图片产物渲染成 `<img>` 且 src 是 **blob URL**（不是磁盘路径）
 *   G5 点击图片 ⇒ 打开灯箱
 *   G3' 超大文件 ⇒ 不内联（降级成「在 Dock 打开」），而不是把内存打爆
 *   G6 正文 markdown 里的本地图片 ⇒ 渲染成 blob `<img>`（webview 里默认是破图）
 *   G7 远程图片 ⇒ **不被**本地化
 *   ＋ 视频 / 音频 ⇒ 内联播放器
 *   ＋ 非媒体产物（.md）⇒ 不出现在内联预览里
 *
 * ⭐ `read_file_bytes_unrestricted` / `get_metadata` 被 mock 掉 ——
 *   它们要真读磁盘；这里只关心「**有没有被正确地变成可显示的资源**」。
 */
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import { InlineMediaStrip } from '../InlineMediaStrip';
import { ChatBubble } from '../../ChatBubble';
import type { ChatMessage, ToolCallEntry } from '../../../services/chat/types';

const invokeMock = vi.hoisted(() => vi.fn());
const openProductTargetMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/tauri')>()),
  invoke: invokeMock,
}));

vi.mock('../../../services/appDock/dockOpener', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/appDock/dockOpener')>()),
  openProductTarget: openProductTargetMock,
}));

const APP_PATH = '/Users/tester/ClawDao/projects/demo';
const SPACE_ROOT = '/Users/tester/ClawDao';

function makeStore() {
  const state = {
    project: { activeProjectId: 'p1', projects: [{ id: 'p1', path: APP_PATH }] },
    file: { activeScope: 'space', scopes: { space: { rootPath: SPACE_ROOT } } },
  };
  return configureStore({
    reducer: (s: Record<string, unknown> = state) => s,
    preloadedState: state as never,
    middleware: (gDM) => gDM({ serializableCheck: false, immutableCheck: false }),
  });
}

/** 每个路径的体积；未登记的路径一律 1KB（存在）。 */
let sizes: Record<string, number> = {};
/** 登记在这里的路径 ⇒ 读不到（模拟文件已删 / 无权限）。 */
let missing = new Set<string>();

beforeAll(() => {
  // jsdom 不实现 URL.createObjectURL —— 补一个可断言的桩。
  (URL as unknown as Record<string, unknown>).createObjectURL = (blob: Blob) =>
    `blob:mock/${(blob as unknown as { size?: number }).size ?? 0}`;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = () => undefined;
});

beforeEach(() => {
  sizes = {};
  missing = new Set();
  openProductTargetMock.mockReset();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: { path?: string }) => {
    const path = String(args?.path ?? '');
    if (cmd === 'get_metadata') {
      if (missing.has(path)) throw new Error(`no such file: ${path}`);
      return { size: sizes[path] ?? 1024 };
    }
    if (cmd === 'read_file_bytes_unrestricted') {
      if (missing.has(path)) throw new Error(`no such file: ${path}`);
      return btoa('fake-bytes');
    }
    throw new Error(`unexpected command: ${cmd}`);
  });
});

function writeCall(path: string, id = 't1'): ToolCallEntry {
  return {
    id,
    name: 'write',
    args: { path },
    startedAt: '2026-10-24T00:00:00.000Z',
    status: 'done',
  };
}

const renderStrip = (toolCalls: ToolCallEntry[]) =>
  render(
    <Provider store={makeStore()}>
      <InlineMediaStrip toolCalls={toolCalls} />
    </Provider>,
  );

describe('G4 / G5 · InlineMediaStrip —— 产物媒体内联渲染', () => {
  it('⭐ 图片产物 ⇒ 渲染成 <img>，src 是 blob URL（不是磁盘路径）', async () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/poster.png')]);
    const img = await screen.findByTestId('inline-media-image');
    expect(img.getAttribute('src')).toMatch(/^blob:/);
    // 绝不能把磁盘路径直接塞进 src（webview 会当应用 origin 的相对路径 ⇒ 404）
    expect(img.getAttribute('src')).not.toContain('/Users/tester');
  });

  it('⭐ 点击图片 ⇒ 打开灯箱', async () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/poster.png')]);
    const img = await screen.findByTestId('inline-media-image');
    fireEvent.click(img);
    await waitFor(() => {
      expect(document.querySelector('.ant-modal')).not.toBeNull();
    });
  });

  it('视频 ⇒ 内联 <video> 播放器', async () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/clip.mp4')]);
    const video = await screen.findByTestId('inline-media-video');
    expect(video.getAttribute('src')).toMatch(/^blob:/);
    expect(video.getAttribute('controls')).not.toBeNull();
  });

  it('音频 ⇒ 内联 <audio> 播放器', async () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/voice.mp3')]);
    const audio = await screen.findByTestId('inline-media-audio');
    expect(audio.getAttribute('src')).toMatch(/^blob:/);
  });

  it('⭐ 非媒体产物（.md）⇒ 不出现在内联预览里', () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/notes.md')]);
    expect(screen.queryByTestId('inline-media-strip')).toBeNull();
  });

  it('没有产物 ⇒ 整个条都不渲染', () => {
    renderStrip([]);
    expect(screen.queryByTestId('inline-media-strip')).toBeNull();
  });

  it('⭐ G3 体积闸门：超大视频 ⇒ 不内联（降级成 chip），不把内存打爆', async () => {
    sizes['/Users/tester/ClawDao/projects/demo/big.mp4'] = 80 * 1024 * 1024;
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/big.mp4')]);
    await waitFor(() => {
      expect(screen.queryByTestId('inline-media-too-large')).not.toBeNull();
    });
    expect(screen.queryByTestId('inline-media-video')).toBeNull();
    // 仍然给用户一条出路：在 Dock 里打开
    expect(screen.queryByTestId('inline-media-open-in-dock')).not.toBeNull();
  });

  it('文件读不到 ⇒ 渲染「不可读」chip，不破版', async () => {
    missing.add('/Users/tester/ClawDao/projects/demo/gone.png');
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/gone.png')]);
    await waitFor(() => {
      expect(screen.queryByTestId('inline-media-unreadable')).not.toBeNull();
    });
  });

  it('「在 Dock 打开」⇒ 调用 openProductTarget 且参数是**路径本身**', async () => {
    renderStrip([writeCall('/Users/tester/ClawDao/projects/demo/poster.png')]);
    await screen.findByTestId('inline-media-image');
    fireEvent.click(screen.getByTestId('inline-media-open-in-dock'));
    expect(openProductTargetMock).toHaveBeenCalledTimes(1);
    expect(openProductTargetMock.mock.calls[0][0]).toBe('/Users/tester/ClawDao/projects/demo/poster.png');
  });

  it('相对路径 ⇒ 依次探测候选基准（当前应用路径优先）', async () => {
    renderStrip([writeCall('outputs/poster.png')]);
    const img = await screen.findByTestId('inline-media-image');
    expect(img.getAttribute('src')).toMatch(/^blob:/);
    const probed = invokeMock.mock.calls
      .map((c) => (c[1] as { path?: string } | undefined)?.path)
      .filter((p): p is string => !!p);
    expect(probed[0]).toBe('/Users/tester/ClawDao/projects/demo/outputs/poster.png');
  });
});

describe('G6 / G7 · 正文 markdown 里的图片', () => {
  const msg = (text: string): ChatMessage => ({
    id: 'm1',
    role: 'assistant',
    text,
    createdAt: '2026-10-24T00:00:00.000Z',
    thinkingBlocks: [],
    toolCalls: [],
    toolResults: [],
  });

  it('⭐ 本地路径图片 ⇒ 渲染成 blob <img>（默认是破图）', async () => {
    render(
      <Provider store={makeStore()}>
        <ChatBubble msg={msg('海报如下：\n\n![海报](/Users/tester/ClawDao/projects/demo/poster.png)')} />
      </Provider>,
    );
    const img = await screen.findByTestId('markdown-image');
    expect(img.getAttribute('src')).toMatch(/^blob:/);
  });

  it('远程图片 ⇒ 保持原样（不白白多读一次盘）', async () => {
    render(
      <Provider store={makeStore()}>
        <ChatBubble msg={msg('![remote](https://example.com/a.png)')} />
      </Provider>,
    );
    const img = await screen.findByRole('img', { name: 'remote' });
    expect(img.getAttribute('src')).toBe('https://example.com/a.png');
    expect(screen.queryByTestId('markdown-image')).toBeNull();
  });
});
