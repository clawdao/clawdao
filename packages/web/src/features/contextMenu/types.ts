/**
 * features/contextMenu/types.ts —— 右键菜单契约（v1.0.37 / plan 157）
 *
 * ## 为什么有这一份契约
 *
 * 用户 2026-11-27 截图 1：全局右键菜单只有 `Reload` / `Inspect Element`。
 * 用户要求「**扫描各个 Tab 页面，在它们的页面内部注册基础的右键菜单**」
 * ⇒ 菜单**不是**全局一张，而是**每个页面自己注册自己那份**。
 *
 * ⇒ 这里定义「一份菜单长什么样」——页面注册它、宿主渲染它，两边只认这份契约。
 *
 * ## 边界
 *
 * - 本文件**只定义形状**，不含任何行为（行为在 `editOps.ts` / `registry.ts`）。
 * - 不含 React 类型 ⇒ `services/` 层也能引用它。
 */

/**
 * 图标名（**字符串枚举**，不是 React 节点）。
 *
 * ⚠️ 契约里不许出现 React 节点 —— 这一层要被 `services/` 引用，
 *   不能把渲染库的依赖带进来。真正的图标组件由宿主按名字映射。
 */
export type ContextMenuIconName =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'selectAll'
  | 'link'
  | 'reload'
  | 'inspect'
  | 'newFile'
  | 'newFolder'
  | 'open'
  | 'download'
  | 'rename'
  | 'delete'
  | 'refresh'
  | 'check'
  | 'more';

/**
 * 右键菜单里的一项。
 *
 * ⭐ `onSelect` 允许为 `undefined` —— 那表示这一项**只是展示**（例如占位、
 *   「暂无可复制内容」），宿主会把它渲染成禁用态。
 */
export interface ContextMenuItem {
  /** 稳定 id（同一次渲染内用于 React key / 测试定位） */
  id: string;
  /** 菜单文字 */
  label: string;
  /** 点击回调（缺省 ⇒ 禁用态） */
  onSelect?: () => void;
  /** 显式禁用 */
  disabled?: boolean;
  /** 危险操作（删除等）⇒ 红色 */
  danger?: boolean;
  /** 右侧展示的键位提示（纯展示，不参与匹配） */
  shortcut?: string;
  /** 在这一项**前面**画一条分隔线 */
  separatorBefore?: boolean;
  /** 图标名 */
  icon?: ContextMenuIconName;
}

/**
 * 一个页面注册的一份右键菜单。
 */
export interface ContextMenuSpec {
  /** 页面标识（调试 / 测试用；同一时刻同 id 只有一份生效） */
  id: string;
  /** 页面自有的菜单项 */
  items: readonly ContextMenuItem[];
  /**
   * 是否在页面自有项**之后**追加基础编辑项（全选 / 复制 / 粘贴…）。
   *
   * 默认 `true` —— 用户要的就是「每个页面都有基础操作」。
   * 页面自己已经提供了同名项时置 `false`（避免出现两项「复制」）。
   */
  includeBaseItems?: boolean;
  /** 页面声明的「粘贴目标」（没有焦点时往这儿粘） */
  pasteTarget?: HTMLElement | null;
  /** 页面声明的「全选目标」（全选这个区域而不是全选输入框） */
  selectAllTarget?: HTMLElement | null;
}

/**
 * 宿主渲染菜单时用到的上下文。
 *
 * ⭐ 它是「右键那一刻」的快照：菜单弹出后用户可能又点了别处，
 *   所以每一项的 `onSelect` 都在**点击那一刻**重新取上下文。
 */
export interface ContextMenuContext {
  /** 被右键的 DOM 节点 */
  target: HTMLElement | null;
  /** 菜单落点（视口坐标） */
  x: number;
  y: number;
  /** 页面声明的粘贴目标 */
  pasteTarget?: HTMLElement | null;
  /** 页面声明的全选目标 */
  selectAllTarget?: HTMLElement | null;
}
