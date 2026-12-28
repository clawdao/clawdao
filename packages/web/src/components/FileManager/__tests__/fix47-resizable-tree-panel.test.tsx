/**
 * fix-47 —— 文件浏览「目录」区**可拖拽**的守卫。
 *
 * ## 用户诉求（2026-10-30 截图）
 *
 * 「希望这个目录区域左右可以拖动放大」+「标题显示不出来就可以拖拽显示出来」
 *
 * ⇒ 钉住 5 件事：
 *   ① 默认宽度 = 原 `w-72`（288px），不改变既有观感；
 *   ② 拖动分隔条 ⇒ 宽度实时变化（并且夹在 [44, 720]）；
 *   ③ 窄到放不下标题 ⇒ **「目录」标题自动藏起来**，拖宽就回来；
 *   ④ 拖到最窄 ⇒ 折叠成竖排窄条（仍能展开、仍能拖回来）；
 *   ⑤ 宽度写进 `localStorage` ⇒ 下次进来还是用户调的那个。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

import {
  ResizableTreePanel,
  TREE_PANEL_DEFAULT_WIDTH,
  TREE_PANEL_MIN_WIDTH,
  TREE_PANEL_TITLE_HIDE_WIDTH,
} from '../ResizableTreePanel';

const STORAGE_KEY = 'clawdao:fileManager:treeWidth:space';

/**
 * jsdom 没有 `PointerEvent` ⇒ 用 RTL 的 `fireEvent.pointer*`
 * （内部按 `Event`/`MouseEvent` 构造，React 只看事件类型与 `clientX`，
 * 这正是本组件用到的全部信息）。
 */

function panel(): HTMLElement {
  return screen.getByTestId('file-tree-panel');
}

function resizer(): HTMLElement {
  return screen.getByTestId('file-tree-resizer');
}

/** 把面板拖到指定宽度（模拟「按住 → 移动 → 松开」）。 */
function dragTo(targetWidth: number) {
  const startX = 300;
  const current = Number(panel().getAttribute('data-width'));
  fireEvent.pointerDown(resizer(), { clientX: startX });
  fireEvent.pointerMove(window, { clientX: startX + (targetWidth - current) });
  fireEvent.pointerUp(window, { clientX: startX + (targetWidth - current) });
}

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('fix-47 —— 目录区可拖拽', () => {
  it('① 默认宽度 = 288px（与改动前的 w-72 一致）', () => {
    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );
    expect(panel().getAttribute('data-width')).toBe(String(TREE_PANEL_DEFAULT_WIDTH));
    expect(screen.getByText('目录')).toBeInTheDocument();
  });

  it('② 拖动分隔条 ⇒ 宽度实时变化，且被夹在合法区间内', () => {
    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );

    dragTo(360);
    expect(Number(panel().getAttribute('data-width'))).toBe(360);

    // 往左拖过头 ⇒ 不会小于最小宽度
    dragTo(-9999);
    expect(Number(panel().getAttribute('data-width'))).toBe(TREE_PANEL_MIN_WIDTH);

    // 往右拖过头 ⇒ 不会大于最大宽度
    dragTo(99999);
    expect(Number(panel().getAttribute('data-width'))).toBe(720);
  });

  it('③ 窄到放不下标题 ⇒ 标题藏起来；拖宽 ⇒ 标题回来', () => {
    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );
    expect(screen.getByText('目录')).toBeInTheDocument();

    dragTo(TREE_PANEL_TITLE_HIDE_WIDTH - 10);
    expect(screen.queryByText('目录')).not.toBeInTheDocument();

    dragTo(TREE_PANEL_DEFAULT_WIDTH);
    expect(screen.getByText('目录')).toBeInTheDocument();
  });

  it('④ 拖到最窄 ⇒ 折叠成竖排窄条，可展开、也能拖回来', () => {
    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );

    dragTo(TREE_PANEL_MIN_WIDTH);
    expect(panel().getAttribute('data-collapsed')).toBe('true');
    // 折叠态的竖排标题仍然在（用户知道这是目录区）
    expect(screen.getByText('目录')).toBeInTheDocument();
    expect(screen.getByTestId('file-tree-expand')).toBeInTheDocument();

    // 展开按钮 ⇒ 回到默认宽度
    fireEvent.click(screen.getByTestId('file-tree-expand'));
    expect(panel().getAttribute('data-collapsed')).toBe('false');
    expect(Number(panel().getAttribute('data-width'))).toBe(TREE_PANEL_DEFAULT_WIDTH);

    // 折叠态也能直接往右拖回来
    dragTo(TREE_PANEL_MIN_WIDTH);
    expect(panel().getAttribute('data-collapsed')).toBe('true');
    dragTo(200);
    expect(panel().getAttribute('data-collapsed')).toBe('false');
    expect(Number(panel().getAttribute('data-width'))).toBe(200);
  });

  it('⑤ 宽度持久化 ⇒ 下次进来还是用户调的那个', () => {
    const { unmount } = render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );
    dragTo(333);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('333');
    unmount();

    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );
    expect(Number(panel().getAttribute('data-width'))).toBe(333);
  });

  it('⑥ 键盘也能调宽（无障碍）', () => {
    render(
      <ResizableTreePanel storageKey={STORAGE_KEY}>
        {(s) => <div>{s.showTitle ? '目录' : null}</div>}
      </ResizableTreePanel>,
    );
    const handle = resizer();
    const before = Number(panel().getAttribute('data-width'));
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(Number(panel().getAttribute('data-width'))).toBe(before + 16);
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(Number(panel().getAttribute('data-width'))).toBe(before);
  });
});
