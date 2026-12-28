/**
 * features/contextMenu/__tests__/registry.test.ts —— 右键菜单注册表
 * （v1.0.37 / plan 157）
 *
 * ## 这里钉的是「多页面同时活着时，右键算谁的菜单」
 *
 * 桌面端**同时**可能有两个 FileManager（「空间」页 + 右栏「当前应用」）、
 * 外加各 Tab 页面 ⇒ 注册表必须能判准。
 *
 * ⭐ 关键判据：**命中的多个注册里，取根元素 DOM 深度最大的那个**。
 *   （「后注册的赢」是错的 —— 两个 FileManager 会互相抢。）
 */
import { describe, it, expect, beforeEach } from 'vitest';

import {
  registerContextMenu,
  resolveContextMenu,
  listContextMenuRegistrations,
  clearContextMenuRegistrations,
} from '../registry';
import type { ContextMenuSpec } from '../types';

function spec(id: string, label: string): ContextMenuSpec {
  return { id, items: [{ id: `${id}.item`, label }] };
}

describe('contextMenu registry —— 右键菜单注册表', () => {
  beforeEach(() => {
    clearContextMenuRegistrations();
    document.body.innerHTML = '';
  });

  it('① 注册后，右键落在该页面根元素内 ⇒ 命中它的菜单', () => {
    const root = document.createElement('div');
    const child = document.createElement('span');
    root.appendChild(child);
    document.body.appendChild(root);

    registerContextMenu(root, 'space', () => spec('space', '空间菜单'));
    const resolved = resolveContextMenu(child);

    expect(resolved?.id).toBe('space');
    expect(resolved?.items[0].label).toBe('空间菜单');
  });

  it('② 落在**别的**页面 ⇒ 命中那个页面（或没人命中）', () => {
    const rootA = document.createElement('div');
    const rootB = document.createElement('div');
    document.body.append(rootA, rootB);

    registerContextMenu(rootA, 'a', () => spec('a', 'A 菜单'));
    registerContextMenu(rootB, 'b', () => spec('b', 'B 菜单'));

    expect(resolveContextMenu(rootB)?.id).toBe('b');
    expect(resolveContextMenu(rootA)?.id).toBe('a');
  });

  it('③ ⭐ 嵌套时，**更内层**的注册赢（DOM 深度最大者）', () => {
    const outer = document.createElement('div');
    const inner = document.createElement('div');
    const target = document.createElement('span');
    inner.appendChild(target);
    outer.appendChild(inner);
    document.body.appendChild(outer);

    // 先注册外层、再注册内层（顺序与「后注册赢」相反 ⇒ 钉的是深度判据）
    registerContextMenu(outer, 'outer', () => spec('outer', '外层'));
    registerContextMenu(inner, 'inner', () => spec('inner', '内层'));

    expect(resolveContextMenu(target)?.id).toBe('inner');
  });

  it('④ ⭐ 同 id 重新注册 ⇒ 新的生效；旧组件卸载**不能**把新的带走', () => {
    const rootOld = document.createElement('div');
    const rootNew = document.createElement('div');
    document.body.append(rootOld, rootNew);

    const unregisterOld = registerContextMenu(rootOld, 'same', () => spec('same', '旧的'));
    registerContextMenu(rootNew, 'same', () => spec('same', '新的'));

    expect(resolveContextMenu(rootNew)?.items[0].label).toBe('新的');

    // 旧组件卸载
    unregisterOld();

    expect(resolveContextMenu(rootNew)?.items[0].label).toBe('新的');
    expect(listContextMenuRegistrations()).toHaveLength(1);
  });

  it('⑤ 注销后不再命中', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    const unregister = registerContextMenu(root, 'x', () => spec('x', 'X'));
    expect(resolveContextMenu(root)).not.toBeNull();

    unregister();
    expect(resolveContextMenu(root)).toBeNull();
  });

  it('⑥ provide 返回 null ⇒ 视为「此刻没有菜单」（不报错）', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    registerContextMenu(root, 'empty', () => null);
    expect(resolveContextMenu(root)).toBeNull();
  });

  it('⑦ 落点不是 HTMLElement ⇒ 不命中（不抛）', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    registerContextMenu(root, 'x', () => spec('x', 'X'));

    expect(resolveContextMenu(null)).toBeNull();
    expect(resolveContextMenu(new EventTarget())).toBeNull();
  });
});
