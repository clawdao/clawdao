/**
 * UpdateToast — transient, dismissible notification shown in the
 * bottom-right when a background / silent update check fails.
 *
 * Why this exists:
 *   Auto-checks (on mount, periodic 12h, About-open) run with
 *   `silent: true` so the AppUpdateDialog doesn't steal focus. But
 *   silent failures used to be invisible — they only appeared in the
 *   devtools console. This toast gives users a hint that the check
 *   failed and a one-click way to open the full dialog (with retry
 *   button) when they want to act on it.
 *
 * Auto-dismisses after 8s; click anywhere on the toast to open the
 * dialog and inspect the error.
 */
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ExclamationTriangleIcon, XMarkIcon, ArrowPathIcon } from '@heroicons/react/24/outline';

interface UpdateToastProps {
  open: boolean;
  message: string;
  /** Open the full dialog (sets the parent's `updateDialogOpen=true`). */
  onOpen: () => void;
  /** Re-run the check immediately. */
  onRetry: () => void;
  onDismiss: () => void;
  /** Auto-dismiss delay in ms. Defaults to 8000. Set to 0 to disable. */
  autoDismissMs?: number;
}

const UpdateToast: React.FC<UpdateToastProps> = ({
  open,
  message,
  onOpen,
  onRetry,
  onDismiss,
  autoDismissMs = 8000,
}) => {
  const { t } = useTranslation();
  useEffect(() => {
    if (!open || autoDismissMs <= 0) return;
    const timer = setTimeout(onDismiss, autoDismissMs);
    return () => clearTimeout(timer);
  }, [open, autoDismissMs, onDismiss]);

  if (!open) return null;

  return (
    <div
      className="fixed bottom-6 right-6 z-[90] w-80 max-w-[calc(100vw-3rem)] cursor-pointer rounded-xl border border-amber-500/40 bg-claude-surface shadow-modal transition-all hover:border-amber-500/70 dark:border-amber-500/40 dark:bg-claude-darkSurface animate-in fade-in slide-in-from-bottom-2"
      onClick={onOpen}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-3 p-3">
        <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-500">
          <ExclamationTriangleIcon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-claude-text dark:text-claude-darkText">
            {t('update.toastTitle')}
          </div>
          <div
            className="mt-0.5 truncate text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary"
            title={message}
          >
            {message}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRetry();
              }}
              className="inline-flex items-center gap-1 rounded-md bg-claude-accent/10 px-2 py-1 text-xs font-medium text-claude-accent transition-colors hover:bg-claude-accent/20"
            >
              <ArrowPathIcon className="h-3 w-3" />
              {t('update.checkNow')}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="rounded-md px-2 py-1 text-xs text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
            >
              {t('update.toastOpenDetails')}
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          className="flex-shrink-0 rounded-md p-1 text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
          aria-label="关闭"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default UpdateToast;
