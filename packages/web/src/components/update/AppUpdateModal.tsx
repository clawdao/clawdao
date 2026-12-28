import { useTranslation } from 'react-i18next';
import { buildDdnClientHubUpdateSummary } from '../../services/ddnClientHubAdapter';

interface AppUpdateModalProps {
  currentVersion: string;
  latestVersion?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  onOpenGuide: () => void;
}

const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  currentVersion,
  latestVersion,
  onConfirm,
  onCancel,
  onOpenGuide,
}) => {
  const { t } = useTranslation();
  const summary = buildDdnClientHubUpdateSummary({
    currentVersion,
    latestVersion,
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop">
      <div className="modal-content w-full max-w-md mx-4 dark:bg-claude-darkSurface bg-claude-surface rounded-2xl shadow-modal overflow-hidden">
        <div className="px-5 pt-5 pb-3">
          <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
            {t('update.title')}
          </h3>
          <p className="mt-2 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {latestVersion ? t('update.availableMessage') : t('update.latestMessage')}
          </p>
          <div className="mt-4 rounded-xl border border-claude-border/80 bg-claude-surface px-4 py-3 text-sm dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/40">
            <div className="flex items-center justify-between gap-3">
              <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {t('update.currentVersion')}
              </span>
              <span className="font-semibold dark:text-claude-darkText text-claude-text">{summary.currentVersion}</span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {t('update.latestVersion')}
              </span>
              <span className="font-semibold dark:text-claude-darkText text-claude-text">
                {summary.latestVersion ?? t('update.latestVersionFallback')}
              </span>
            </div>
          </div>
          <p className="mt-3 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {latestVersion ? t('update.channelSource') : t('update.channelIdle')}
          </p>
        </div>
        <div className="px-5 pb-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onOpenGuide}
            className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
          >
            {t('update.openGuide')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 text-sm rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
            >
              {t('update.later')}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent text-white hover:bg-claude-accentHover transition-colors"
            >
              {latestVersion ? t('update.updateNow') : t('update.download')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AppUpdateModal;
