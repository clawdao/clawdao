/**
 * features/keyboard/ShortcutGuideModal.tsx —— **快捷键速查**弹窗
 * （v1.0.37 / plan 157）
 *
 * ## 为什么有它
 *
 * 用户 2026-11-27 截图 2：在账号菜单里标了一个「快捷键」的位置，
 * 目的是「**方便查阅**」⇒ 一个随时能打开、**只读**的速查表。
 *
 * ⭐ 它与设置页的关系：
 * - 速查弹窗 = **查阅**（只读，随时可开）
 * - 系统设置 › 快捷键 = **修改**（改键 / 恢复默认）
 *
 * 弹窗里给一个「去设置」按钮 ⇒ 两边不重复实现，也不用用户自己找路。
 */
import React from 'react';
import { CATEGORY_LABELS, CATEGORY_ORDER, SHORTCUT_DEFINITIONS } from './definitions';
import { formatCombo } from './combo';
import { useShortcutBindings } from './useShortcutBindings';
import { navigateToSettings } from '../../services/navigation';

interface ShortcutGuideModalProps {
  open: boolean;
  onClose: () => void;
}

export const ShortcutGuideModal: React.FC<ShortcutGuideModalProps> = ({
  open,
  onClose,
}) => {
  const { bindings } = useShortcutBindings();

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-label="快捷键速查"
        data-testid="shortcut-guide-modal"
        className="modal-content mx-4 flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-claude-border">
          <h2 className="text-lg font-medium text-claude-text">快捷键</h2>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="px-2 py-1 rounded text-sm text-claude-textSecondary hover:bg-claude-surfaceInset"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-auto px-6 py-4 space-y-5">
          {CATEGORY_ORDER.map((category) => {
            const definitions = SHORTCUT_DEFINITIONS.filter((item) => item.category === category);
            if (definitions.length === 0) return null;
            return (
              <section key={category} data-testid={`shortcut-guide-group-${category}`}>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-claude-textSecondary mb-2">
                  {CATEGORY_LABELS[category]}
                </h3>
                <ul className="space-y-1">
                  {definitions.map((definition) => (
                    <li
                      key={definition.id}
                      className="flex items-center justify-between gap-4 py-1.5 text-sm"
                    >
                      <span className="text-claude-text">
                        {definition.label}
                        {definition.description && (
                          <span className="ml-2 text-xs text-claude-textTertiary">
                            {definition.description}
                          </span>
                        )}
                      </span>
                      <kbd className="shrink-0 rounded border border-claude-border bg-claude-surfaceInset px-2 py-0.5 font-mono text-xs text-claude-text">
                        {formatCombo(bindings[definition.id] ?? definition.defaultCombo)}
                      </kbd>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-claude-border">
          <span className="text-xs text-claude-textTertiary">
            在「系统设置 › 快捷键」里可以改键
          </span>
          <button
            onClick={() => {
              // ⭐ 走既有的「打开设置 → 某 tab」通道（services/navigation）——
              //   不自己 dispatch（那是 plan 143 的原始 bug：只切 tab 不开视图）。
              navigateToSettings('keyboard');
              onClose();
            }}
            className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-sm font-medium hover:opacity-90"
          >
            去设置
          </button>
        </div>
      </div>
    </div>
  );
};

export default ShortcutGuideModal;
