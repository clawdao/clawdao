/**
 * features/contextMenu/baseItems.ts —— 基础编辑项的组装（v1.0.37 / plan 157）
 *
 * 用户 2026-11-27 截图 1 要的是「**基础**右键菜单，比如全选、复制、粘贴等常用操作」
 * ⇒ 这一层是**每个页面都有的公共部分**，页面自己的项排在它前面。
 *
 * ⭐ 禁用态是**算出来的**，不是猜的：
 *   「复制」能不能点取决于此刻有没有选区 / 有没有输入框值 / 目标有没有文本。
 */
import type { ContextMenuContext, ContextMenuItem } from './types';
import {
  canRedo,
  canUndo,
  copyFromContext,
  cutFromContext,
  linkAt,
  pasteIntoContext,
  redoInContext,
  selectAllInContext,
  undoInContext,
  writeClipboard,
} from './editOps';

/** 基础项失败时的回调（宿主用它弹可见提示）。 */
export type BaseItemFailureHandler = (reason: string, message: string) => void;

const FAILURE_MESSAGES: Record<string, string> = {
  'no-target': '这里没有可编辑的内容',
  'clipboard-denied': '系统拒绝了剪贴板访问，请直接按 ⌘V / Ctrl+V 粘贴',
  empty: '没有可复制的内容',
  unsupported: '当前环境不支持这个操作',
};

/** 基础编辑项的组装参数。 */
export interface BaseItemsOptions {
  /** 失败时给用户可见提示 */
  onFailure?: BaseItemFailureHandler;
}

/**
 * 组装基础编辑项。
 *
 * @param ctx 右键那一刻的上下文（目标元素 + 页面声明的粘贴/全选目标）
 * @param options 失败回调
 */
export function buildBaseItems(
  ctx: ContextMenuContext,
  options: BaseItemsOptions = {},
): ContextMenuItem[] {
  const { onFailure } = options;
  const target = ctx.target;
  const pasteTarget = ctx.pasteTarget ?? null;
  const selectAllTarget = ctx.selectAllTarget ?? null;

  const report = (result: { ok: boolean; reason?: string }) => {
    if (result.ok) return;
    const reason = result.reason ?? 'unsupported';
    onFailure?.(reason, FAILURE_MESSAGES[reason] ?? FAILURE_MESSAGES.unsupported);
  };

  const undoAvailable = canUndo(target);
  const redoAvailable = canRedo(target);
  const link = linkAt(target);

  const items: ContextMenuItem[] = [
    {
      id: 'base.undo',
      label: '撤销',
      disabled: !undoAvailable,
      onSelect: undoAvailable ? () => report(undoInContext(target)) : undefined,
    },
    {
      id: 'base.redo',
      label: '重做',
      disabled: !redoAvailable,
      onSelect: redoAvailable ? () => report(redoInContext(target)) : undefined,
    },
    {
      id: 'base.cut',
      label: '剪切',
      separatorBefore: true,
      onSelect: () => {
        void cutFromContext(target).then(report);
      },
    },
    {
      id: 'base.copy',
      label: '复制',
      onSelect: () => {
        void copyFromContext(target).then(report);
      },
    },
    {
      id: 'base.paste',
      label: '粘贴',
      onSelect: () => {
        void pasteIntoContext(target, pasteTarget).then(report);
      },
    },
    {
      id: 'base.selectAll',
      label: '全选',
      separatorBefore: true,
      onSelect: () => report(selectAllInContext(target, selectAllTarget)),
    },
  ];

  if (link) {
    items.push({
      id: 'base.copyLink',
      label: '复制链接',
      onSelect: () => {
        void writeClipboard(link).then((ok) =>
          report(ok ? { ok: true } : { ok: false, reason: 'clipboard-denied' }),
        );
      },
    });
  }

  return items;
}
