/**
 * features/contextMenu/__tests__/contextMenuHost.test.tsx —— 右键菜单**唯一宿主**
 * （v1.0.37 / plan 157）
 *
 * ## 用户 2026-11-27 截图 1 的验收点
 *
 * - 右键落在**页面内** ⇒ 出现该页面注册的项 **+ 基础编辑项**；
 * - 右键落在**没注册的地方** ⇒ 出现基础编辑项 **+ Reload / Inspect**（老能力不许丢）；
 * - 已经有更具体的处理器处理过（`defaultPrevented`）⇒ **让位**，不抢。
 */
import React, { useRef } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import { ContextMenuHost } from '../ContextMenuHost';
import { usePageContextMenu } from '../usePageContextMenu';
import { clearContextMenuRegistrations } from '../registry';

/** 模拟一次右键。 */
function rightClick(element: Element) {
  fireEvent.contextMenu(element, { clientX: 100, clientY: 120 });
}

/** 一个注册了右键菜单的页面。 */
function PageWithMenu() {
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'demo',
    items: [{ id: 'demo.doIt', label: '页面自己的动作', onSelect: () => {} }],
  });
  return (
    <div ref={rootRef} data-testid="page-root">
      <span data-testid="inner">内容</span>
    </div>
  );
}

describe('ContextMenuHost —— 右键菜单宿主', () => {
  beforeEach(() => {
    clearContextMenuRegistrations();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    clearContextMenuRegistrations();
  });

  it('① 右键落在页面内 ⇒ 页面项 + 基础项都在', () => {
    render(
      <>
        <ContextMenuHost />
        <PageWithMenu />
      </>,
    );

    rightClick(screen.getByTestId('inner'));

    expect(screen.getByTestId('context-menu-item-demo.doIt')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-base.copy')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-base.paste')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-base.selectAll')).toBeTruthy();
  });

  it('② ⭐ 没注册页面 ⇒ 仍有基础项 + Reload / Inspect（老能力不许丢）', () => {
    render(<ContextMenuHost />);

    rightClick(document.body);

    expect(screen.getByTestId('context-menu-item-base.copy')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-base.selectAll')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-app.reload')).toBeTruthy();
    expect(screen.getByTestId('context-menu-item-app.inspect')).toBeTruthy();
  });

  it('③ ⭐ 已经有更具体的处理器处理过 ⇒ 宿主**让位**（不抢）', () => {
    render(<ContextMenuHost />);

    const element = document.createElement('div');
    document.body.appendChild(element);

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    event.preventDefault(); // 模拟「组织编辑器的节点菜单」已经处理过
    element.dispatchEvent(event);

    expect(screen.queryByTestId('context-menu')).toBeNull();
  });

  it('④ 点菜单项 ⇒ 执行回调并关闭菜单', () => {
    const onSelect = vi.fn();
    function Page() {
      const rootRef = useRef<HTMLDivElement>(null);
      usePageContextMenu(rootRef, {
        id: 'demo',
        items: [{ id: 'demo.act', label: '执行', onSelect }],
      });
      return (
        <div ref={rootRef} data-testid="page-root">
          <span data-testid="inner">内容</span>
        </div>
      );
    }

    render(
      <>
        <ContextMenuHost />
        <Page />
      </>,
    );

    rightClick(screen.getByTestId('inner'));
    fireEvent.click(screen.getByTestId('context-menu-item-demo.act'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('context-menu')).toBeNull();
  });

  it('⑤ 没有 onSelect 的项 ⇒ 渲染成禁用态（点不动）', () => {
    render(
      <>
        <ContextMenuHost />
        <PageWithMenu />
      </>,
    );

    rightClick(screen.getByTestId('inner'));
    const undo = screen.getByTestId('context-menu-item-base.undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
  });
});
