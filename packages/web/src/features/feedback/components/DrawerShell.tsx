/**
 * features/feedback/components/DrawerShell.tsx —— 右侧滑出抽屉外壳（plan 099 / §22 W-C）
 *
 * 设计稿口径（ddn-hub plan 018 §1.2 ⑬）：
 * - 详情用**右侧滑出的抽屉**（宽 640px、带遮罩），点列表任意一行即打开；
 * - **不新开路由、不跳页、不离开当前会话**；
 * - 抽屉内**不再叠第二层弹窗**（认领态在抽屉内切换）。
 *
 * @module features/feedback/components/DrawerShell
 */
import React, { useEffect } from 'react';

export function DrawerShell({
  open,
  onClose,
  crumb,
  title,
  meta,
  children,
  footer,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  crumb?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testId?: string;
}) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 bg-black/30 z-40"
        onClick={onClose}
        aria-hidden
        data-testid={`${testId || 'drawer'}-mask`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        data-testid={testId || 'drawer'}
        className="fixed top-0 right-0 bottom-0 w-[640px] max-w-[92vw] bg-claude-surface shadow-modal z-50 flex flex-col"
      >
        <header className="px-4 py-3 border-b border-claude-border bg-claude-surfaceInset/40 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {crumb ? <div className="text-[11.5px] text-claude-textTertiary mb-1">{crumb}</div> : null}
            <h3 className="text-[14px] font-semibold text-claude-text leading-snug break-words">{title}</h3>
            {meta ? <div className="mt-1 text-[11.5px] text-claude-textSecondary">{meta}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="text-claude-textTertiary hover:text-claude-text text-lg leading-none px-1"
          >
            ×
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer ? (
          <footer className="px-4 py-2.5 border-t border-claude-border bg-claude-surfaceInset/40 flex items-center gap-2">
            {footer}
          </footer>
        ) : null}
      </aside>
    </>
  );
}
