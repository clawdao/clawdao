/**
 * features/contextMenu/registry.ts —— 右键菜单注册表（v1.0.37 / plan 157）
 *
 * ## 它解决什么
 *
 * 「每个页面自己注册右键菜单」意味着**同时有多个页面活着**
 * （左轨「空间」页 + 右栏「当前应用」里那个 FileManager + 弹窗里的页面……）。
 * 右键落点只有一个 ⇒ 必须有一把尺子决定「这次右键算谁的菜单」。
 *
 * ## 尺子：根元素的 DOM 深度
 *
 * 注册时页面交出自己的**根元素**。命中规则：
 * **所有包含落点的注册里，取根元素 DOM 深度最大的那个**。
 *
 * - 两个根元素都包含落点 ⇒ 它们必然是**嵌套**关系 ⇒ 深的那个更具体 ✓
 * - 「后注册的赢」是错的：两个 FileManager（scope 不同）会互相抢菜单。
 *
 * ## 为什么不放 React Context
 *
 * 右键菜单是**全局宿主**渲染的（挂在 `main.tsx`，Provider 内、App 外 ——
 * 早期挂在 App.tsx 时 onboarding 早 return 导致菜单根本不 mount）。
 * 用模块级注册表 ⇒ 宿主不需要认识任何页面，页面也不需要认识宿主。
 */
import type { ContextMenuSpec } from './types';

/** 一条注册：页面 id + 根元素 + 「取当前菜单」的取数函数。 */
export interface ContextMenuRegistration {
  /** 页面标识 */
  id: string;
  /** 页面根元素（命中判定用） */
  root: HTMLElement;
  /**
   * 取当前菜单。
   *
   * ⭐ 存**函数**而不是菜单快照 —— 页面的 `items` 通常是内联字面量，
   *   每次渲染都是新对象；存快照会导致「每渲染一次就重注册一次」。
   *   存取数函数 ⇒ 注册只在挂载/卸载时发生，内容始终是新鲜的。
   */
  provide: () => ContextMenuSpec | null;
}

/** 全部注册（插入序）。 */
const registrations = new Map<string, ContextMenuRegistration>();

/**
 * 计算元素的 DOM 深度（`document` 为 0）。
 *
 * 用来比较两个根元素谁更内层 —— 见文件头「尺子」。
 */
function domDepth(element: HTMLElement): number {
  let depth = 0;
  let node: HTMLElement | null = element;
  while (node) {
    depth += 1;
    node = node.parentElement;
  }
  return depth;
}

/**
 * 注册一份右键菜单。
 *
 * @param root 页面根元素（右键落点在它里面才算命中）
 * @param id 页面标识（同 id 重复注册 ⇒ 覆盖旧的）
 * @param provide 取菜单的函数（可返回 `null` 表示「此刻没有菜单」）
 * @returns 注销函数（组件卸载时调用）
 */
export function registerContextMenu(
  root: HTMLElement,
  id: string,
  provide: () => ContextMenuSpec | null,
): () => void {
  registrations.set(id, { id, root, provide });
  return () => {
    // ⭐ 只删「还是我这一条」的那条 —— 同一 id 被重新注册后，
    //   旧组件卸载时不能把新组件的注册一起带走。
    const current = registrations.get(id);
    if (current && current.root === root) {
      registrations.delete(id);
    }
  };
}

/**
 * 解析右键落点属于哪一份菜单。
 *
 * @param target 右键落点的 DOM 节点
 * @returns 命中的菜单规格；没有任何页面命中 ⇒ `null`
 */
export function resolveContextMenu(target: EventTarget | null): ContextMenuSpec | null {
  if (!(target instanceof HTMLElement)) return null;

  let best: ContextMenuRegistration | null = null;
  let bestDepth = -1;

  for (const registration of registrations.values()) {
    if (!registration.root.contains(target)) continue;
    const depth = domDepth(registration.root);
    if (depth > bestDepth) {
      best = registration;
      bestDepth = depth;
    }
  }

  return best?.provide() ?? null;
}

/** 当前全部注册（调试 / 测试用）。 */
export function listContextMenuRegistrations(): readonly ContextMenuRegistration[] {
  return Array.from(registrations.values());
}

/** 清空注册（**仅测试用** —— 避免跨用例污染）。 */
export function clearContextMenuRegistrations(): void {
  registrations.clear();
}
