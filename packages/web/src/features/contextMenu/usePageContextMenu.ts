/**
 * features/contextMenu/usePageContextMenu.ts —— 页面注册右键菜单的 Hook
 * （v1.0.37 / plan 157）
 *
 * ## 用法（页面内部注册 —— 用户 2026-11-27 的原话）
 *
 * ```tsx
 * const rootRef = useRef<HTMLDivElement>(null);
 * usePageContextMenu(rootRef, {
 *   id: 'space',
 *   items: [{ id: 'space.refresh', label: '刷新', icon: 'refresh', onSelect: reload }],
 * });
 * return <div ref={rootRef}>…</div>;
 * ```
 *
 * ⭐ **必须传自己的根元素** —— 注册表靠它判断「右键落在谁身上」。
 *   不传根元素就没法在多个页面同时活着时做正确解析。
 */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { registerContextMenu } from './registry';
import type { ContextMenuSpec } from './types';

/**
 * 注册（或注销）当前页面的右键菜单。
 *
 * @param rootRef 页面根元素的 ref
 * @param spec 菜单规格；`null` 表示「本页不提供菜单」（⇒ 只剩基础项）
 */
export function usePageContextMenu(
  rootRef: RefObject<HTMLElement | null>,
  spec: ContextMenuSpec | null,
): void {
  // ⭐ 菜单内容放 ref 里、注册放 effect 里：
  //   页面每次渲染都会新建 `items` 字面量 ⇒ 若把 spec 放进依赖数组，
  //   就会「每渲染一次重注册一次」；而注册表存的是**取数函数**，
  //   内容始终新鲜，注册只在**根元素真的换了**时才发生。
  const specRef = useRef<ContextMenuSpec | null>(spec);
  specRef.current = spec;

  const cleanupRef = useRef<(() => void) | null>(null);
  const registeredRef = useRef<{ root: HTMLElement | null; id: string | null }>({
    root: null,
    id: null,
  });

  // ⚠️ 这个 effect **故意不写依赖数组** —— 它要在**每次**渲染后比对
  //   「根元素是不是换了」。
  //
  //   为什么必须这样：`rootRef.current` 是**ref 对象**，组件不会因为它变了
  //   就重新渲染 ⇒ 依赖数组里放 `rootRef` 永远看不到变化。
  //   而根元素真的会换 —— 例如 FileManager 在「没选根目录」时早返回另一个
  //   根节点，选好目录后换成主根节点 ⇒ 旧注册指向的是**已卸载**的元素
  //   ⇒ `root.contains(target)` 恒 false ⇒ 右键菜单静默失效。
  //
  //   成本：每次渲染多跑一次两个字段的比较（可忽略）。
  useEffect(() => {
    const root = rootRef.current;
    const id = specRef.current?.id ?? null;
    const previous = registeredRef.current;

    if (previous.root === root && previous.id === id) return;

    cleanupRef.current?.();
    cleanupRef.current = null;
    registeredRef.current = { root, id };

    if (root && id) {
      cleanupRef.current = registerContextMenu(root, id, () => specRef.current);
    }
  });

  // 组件卸载 ⇒ 注销
  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );
}
