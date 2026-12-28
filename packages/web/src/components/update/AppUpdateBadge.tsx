import { useTranslation } from 'react-i18next';

interface AppUpdateBadgeProps {
  latestVersion: string;
  onClick: () => void;
}

const AppUpdateBadge: React.FC<AppUpdateBadgeProps> = ({ latestVersion, onClick }) => {
  const { t } = useTranslation();
  const title = `${t('update.newVersion')} ${latestVersion}`;

  return (
    <button
      type="button"
      onClick={onClick}
      className="non-draggable inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-3 py-1 text-xs font-medium text-emerald-600 hover:bg-emerald-500/18 dark:text-emerald-400 transition-colors"
      title={title}
      aria-label={title}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
      <span>{t('update.newVersion')}</span>
    </button>
  );
};

export default AppUpdateBadge;
