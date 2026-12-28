/**
 * features/contextMenu/ContextMenuHost.tsx —— **唯一**的右键菜单宿主
 * （v1.0.37 / plan 157）
 *
 * ## 它取代了什么
 *
 * `components/AppContextMenu.tsx`（v1.0.27 起挂在 `main.tsx`）只认两件事：
 * `Reload` / `Inspect Element`。用户 2026-11-27 截图 1 指的就是它。
 *
 * ⇒ 本宿主是那一套的**演进版**，不是新增的第二套：
 *   ① 菜单内容**由页面注册**（注册表 `registry.ts`）；
 *   ② 基础编辑项（全选/复制/粘贴…）由本宿主统一追加；
 *   ③ `Reload` / `Inspect Element` 保留在**菜单底部**（调试能力不许丢）。
 *
 * ## 落位
 *
 * 挂在 `main.tsx`（Provider 内、App 外）—— 早期挂在 `App.tsx` 末尾时，
 * onboarding / overlay 的早 return 会让它根本不 mount（v1.0.27 v7.9.4 修过一次）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  ClipboardIcon,
  CommandLineIcon,
  DocumentPlusIcon,
  FolderPlusIcon,
  LinkIcon,
  PencilIcon,
  ScissorsIcon,
  Squares2X2Icon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import { invoke } from '../../services/tauri';
import { resolveContextMenu } from './registry';
import { buildBaseItems } from './baseItems';
import type { ContextMenuContext, ContextMenuIconName, ContextMenuItem } from './types';

interface MenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

/** 图标名 → 图标组件。契约里只放字符串（见 `types.ts` 的说明）。 */
const ICONS: Record<ContextMenuIconName, React.ComponentType<{ className?: string }>> = {
  undo: ArrowUturnLeftIcon,
  redo: ArrowUturnRightIcon,
  cut: ScissorsIcon,
  copy: ClipboardDocumentIcon,
  paste: ClipboardIcon,
  selectAll: Squares2X2Icon,
  link: LinkIcon,
  reload: ArrowPathIcon,
  inspect: CommandLineIcon,
  newFile: DocumentPlusIcon,
  newFolder: FolderPlusIcon,
  open: FolderPlusIcon,
  download: ArrowPathIcon,
  rename: PencilIcon,
  delete: TrashIcon,
  refresh: ArrowPathIcon,
  check: CheckIcon,
  more: Squares2X2Icon,
};

/**
 * 应用级固定项（调试能力）—— 放在菜单最底部，任何页面都带。
 */
function buildAppItems(): ContextMenuItem[] {
  return [
    {
      id: 'app.reload',
      label: 'Reload',
      icon: 'reload',
      shortcut: '⌘R',
      separatorBefore: true,
      onSelect: () => {
        // 渲染进程就是 webview；Tauri 2 的 JS API 没有 WebviewWindow.reload()，
        // `window.location.reload()` 是官方给的逃生口（dev 与打包形态都可用）。
        window.location.reload();
      },
    },
    {
      id: 'app.inspect',
      label: 'Inspect Element',
      icon: 'inspect',
      onSelect: () => {
        invoke<{ open: boolean }>('toggle_devtools').catch((error) => {
          console.warn('[ContextMenuHost] toggle_devtools failed:', error);
        });
      },
    },
  ];
}

/**
 * 右键菜单宿主。
 *
 * ⭐ 渲染时**不捕获**页面状态 —— 每项的 `onSelect` 都是「点击那一刻」才取上下文。
 */
export const ContextMenuHost: React.FC = () => {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2600);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

  const handleContextMenu = useCallback((event: MouseEvent) => {
    // ⭐ 让位给更具体的处理器（例如组织编辑器的节点菜单）——
    //   它们已经 preventDefault 了 ⇒ 这里不再抢。
    if (event.defaultPrevented) return;
    event.preventDefault();

    const target = event.target instanceof HTMLElement ? event.target : null;
    const spec = resolveContextMenu(target);

    const context: ContextMenuContext = {
      target,
      x: event.clientX,
      y: event.clientY,
      pasteTarget: spec?.pasteTarget ?? null,
      selectAllTarget: spec?.selectAllTarget ?? null,
    };

    const baseItems = spec?.includeBaseItems === false
      ? []
      : buildBaseItems(context, {
          onFailure: (_reason, message) => showNotice(message),
        });

    const items: ContextMenuItem[] = [...(spec?.items ?? []), ...baseItems, ...buildAppItems()];

    setMenu({ x: event.clientX, y: event.clientY, items });
  }, [showNotice]);

  const close = useCallback(() => setMenu(null), []);

  useEffect(() => {
    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, [handleContextMenu]);

  // 点别处 / 滚动 / Esc ⇒ 关掉（与原生菜单一致）
  useEffect(() => {
    if (!menu) return;
    const onMouseDown = () => close();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu, close]);

  if (!menu) {
    return notice ? (
      <div
        role="status"
        className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[10000] px-4 py-2 rounded-lg bg-claude-text text-claude-bg text-sm shadow-xl"
      >
        {notice}
      </div>
    ) : null;
  }

  // 夹取到视口内（菜单宽度按最宽一项估）
  const MENU_WIDTH = 220;
  const MENU_HEIGHT = Math.min(420, 40 + menu.items.length * 32);
  const x = Math.max(4, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8));
  const y = Math.max(4, Math.min(menu.y, window.innerHeight - MENU_HEIGHT - 8));

  return (
    <>
      <div
        role="menu"
        data-testid="context-menu"
        className="fixed z-[9999] min-w-[200px] bg-claude-surface border border-claude-border rounded-lg shadow-xl py-1 text-sm"
        style={{ left: x, top: y }}
        onContextMenu={(event) => event.preventDefault()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {menu.items.map((item) => {
          const Icon = item.icon ? ICONS[item.icon] : null;
          const disabled = item.disabled || !item.onSelect;
          return (
            <React.Fragment key={item.id}>
              {item.separatorBefore && <div className="border-t border-claude-border my-1" />}
              <button
                role="menuitem"
                data-testid={`context-menu-item-${item.id}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  item.onSelect?.();
                  close();
                }}
                className={`w-full px-3 py-1.5 text-left flex items-center gap-2 transition-colors ${
                  disabled
                    ? 'text-claude-textTertiary cursor-default'
                    : item.danger
                      ? 'text-red-500 hover:bg-red-500/10'
                      : 'text-claude-text hover:bg-claude-surfaceInset'
                }`}
              >
                {Icon && <Icon className="w-4 h-4 text-claude-textSecondary" />}
                <span className="flex-1 truncate">{item.label}</span>
                {item.shortcut && (
                  <span className="text-[10px] text-claude-textSecondary">{item.shortcut}</span>
                )}
              </button>
            </React.Fragment>
          );
        })}
      </div>
      {notice && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[10000] px-4 py-2 rounded-lg bg-claude-text text-claude-bg text-sm shadow-xl"
        >
          {notice}
        </div>
      )}
    </>
  );
};

export default ContextMenuHost;
