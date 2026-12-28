/**
 * UpdateIndicator — passive badge overlay for the account avatar in the
 * sidebar. Reflects the current `UpdateStatus` state so the user is
 * never surprised by a silent download or a missed version:
 *
 *   * `available`      → red dot (●)
 *   * `downloading`    → red dot with a spinning ring
 *   * `downloaded`     → green check (✓), waiting for restart
 *   * `error`          → red dot with an exclamation
 *
 * Anything else (idle / checking / upToDate / skipped) renders nothing
 * — the badge is purely for action-required states. Click anywhere on
 * the badge to open the update dialog; `onClick` is forwarded as-is
 * from the parent so the avatar-button click handler can decide
 * whether to also dismiss the account menu.
 */
import { ArrowDownTrayIcon, CheckIcon, ExclamationCircleIcon } from '@heroicons/react/24/solid';
import type { UpdateStatus } from '../../services/appUpdate';

interface UpdateIndicatorProps {
  status: UpdateStatus;
  onClick: () => void;
}

const UpdateIndicator: React.FC<UpdateIndicatorProps> = ({ status, onClick }) => {
  switch (status.state) {
    case 'available':
      return (
        <button
          type="button"
          aria-label="Open update dialog — new version available"
          title="新版本已发布"
          onClick={(e) => { e.stopPropagation(); onClick(); }}
          className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface hover:scale-110 transition-transform"
        >
          {/* ponytail: a single dot is the most legible "needs your attention" affordance */}
          <span className="w-1.5 h-1.5 rounded-full bg-white" />
        </button>
      );

    case 'downloading':
      return (
        <button
          type="button"
          aria-label="Open update dialog — downloading"
          title="正在下载新版本"
          onClick={(e) => { e.stopPropagation(); onClick(); }}
          className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-claude-accent text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface hover:scale-110 transition-transform"
        >
          <ArrowDownTrayIcon className="w-2.5 h-2.5 animate-pulse" />
        </button>
      );

    case 'downloaded':
      return (
        <button
          type="button"
          aria-label="Open update dialog — ready to restart"
          title="新版本已就绪，点击重启"
          onClick={(e) => { e.stopPropagation(); onClick(); }}
          className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-emerald-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface hover:scale-110 transition-transform"
        >
          <CheckIcon className="w-2.5 h-2.5" />
        </button>
      );

    case 'error':
      return (
        <button
          type="button"
          aria-label="Open update dialog — failed"
          title="更新失败，点击查看"
          onClick={(e) => { e.stopPropagation(); onClick(); }}
          className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface hover:scale-110 transition-transform"
        >
          <ExclamationCircleIcon className="w-2.5 h-2.5" />
        </button>
      );

    default:
      return null;
  }
};

export default UpdateIndicator;