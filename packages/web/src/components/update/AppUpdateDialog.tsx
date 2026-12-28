/**
 * AppUpdateDialog — the single in-app surface for the Tauri updater
 * state machine. Driven entirely by props (presentational), so App.tsx
 * owns the state and side-effects.
 *
 * State shape (see `services/appUpdate.ts` → `UpdateStatus`):
 *   idle | checking | upToDate | skipped | available | downloading | downloaded | error
 */
import { ArrowDownTrayIcon, ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, RocketLaunchIcon, EyeSlashIcon, ArrowTopRightOnSquareIcon, SignalSlashIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { formatUpdateErrorMessage, type UpdateStatus } from '../../services/appUpdate';

/**
 * URL of the official download page surfaced in the error view. The
 * updater can fail for reasons that retrying won't fix (signature
 * mismatch, bad pubkey, missing target, manifest corruption), so the
 * error dialog always offers this as the primary escape hatch — the
 * user can grab a working installer and update by hand.
 *
 * Kept in sync with `buildDdnClientHubUpdateSummary().url`.
 */
const OFFICIAL_DOWNLOAD_URL = 'https://limschain.com/download';

interface AppUpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: UpdateStatus;
  currentVersion: string | null;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onRetry: () => void;
  /** User clicked "Skip this version" — version is from `available`. */
  onSkip?: (version: string) => void;
  /**
   * Open an external URL via the host shell (Tauri plugin-shell
   * `open()` with `window.open` as fallback). Used by the error view
   * to deep-link the user to the official download page when the
   * in-app updater fails for non-retryable reasons.
   */
  onOpenExternal?: (url: string) => void;
}

const AppUpdateDialog: React.FC<AppUpdateDialogProps> = ({
  open,
  onOpenChange,
  status,
  currentVersion,
  onCheck,
  onDownload,
  onInstall,
  onRetry,
  onSkip,
  onOpenExternal,
}) => {
  const { t, i18n } = useTranslation();

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center modal-backdrop" onClick={() => onOpenChange(false)}>
      <div
        className="modal-content w-full max-w-md mx-4 rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {renderBody(status, t, i18n, {
          currentVersion,
          onCheck,
          onDownload,
          onInstall,
          onRetry,
          onSkip,
          onDismiss: () => onOpenChange(false),
          onOpenExternal,
        })}
      </div>
    </div>
  );
};

type BodyContext = {
  currentVersion: string | null;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onRetry: () => void;
  onSkip?: (version: string) => void;
  onDismiss: () => void;
  onOpenExternal?: (url: string) => void;
};

function renderBody(
  status: UpdateStatus,
  t: (key: string, options?: Record<string, unknown>) => string,
  i18n: { language?: string; changeLanguage?: (l: string) => void },
  ctx: BodyContext,
) {
  switch (status.state) {
    case 'idle':
    case 'checking':
      return (
        <CheckingView
          title={t('update.title')}
          message={t('update.checking')}
          showSpinner={status.state === 'checking'}
        />
      );

    case 'upToDate':
    // ⭐ v1.0.37 / plan 161 —— `gated`（控制面说「这台设备现在不用更新」）
    //   与 `upToDate` **渲染完全相同**（「已是最新版本」）⇒ 不暴露灰度。
    case 'gated':
      return (
        <UpToDateView
          title={t('update.title')}
          message={t('update.latestMessage')}
          currentVersion={ctx.currentVersion}
          onCheck={ctx.onCheck}
          onDismiss={ctx.onDismiss}
          checkLabel={t('update.checkNow')}
          dismissLabel={t('update.later')}
        />
      );

    case 'skipped':
      return (
        <UpToDateView
          title={t('update.title')}
          message={t('update.skippedMessage', { version: status.version })}
          currentVersion={ctx.currentVersion}
          onCheck={ctx.onCheck}
          onDismiss={ctx.onDismiss}
          checkLabel={t('update.checkNow')}
          dismissLabel={t('update.later')}
        />
      );

    case 'available':
      return (
        <AvailableView
          title={t('update.title')}
          message={t('update.availableMessage')}
          currentVersion={ctx.currentVersion}
          latestVersion={status.version}
          notes={status.notes}
          pubDate={status.pubDate}
          onDownload={ctx.onDownload}
          onDismiss={ctx.onDismiss}
          onSkip={ctx.onSkip ? () => ctx.onSkip!(status.version) : undefined}
          downloadLabel={t('update.updateNow')}
          skipLabel={t('update.skipVersion')}
          dismissLabel={t('update.later')}
          i18n={i18n}
        />
      );

    case 'downloading':
      return (
        <DownloadingView
          title={t('update.title')}
          latestVersion={status.version}
          percent={status.percent}
          label={t('update.downloading')}
        />
      );

    case 'downloaded':
      return (
        <DownloadedView
          title={t('update.titleDownloaded')}
          message={t('update.readyToRestart')}
          currentVersion={ctx.currentVersion}
          latestVersion={status.version}
          onInstall={ctx.onInstall}
          onDismiss={ctx.onDismiss}
          installLabel={t('update.restartNow')}
          dismissLabel={t('update.later')}
        />
      );

    // ⭐ 2026-11-03 —— 「连不上更新服务器」：**中性视图**，不是红色错误视图。
    //   用户反馈：「链接的网络不可访问，不应该弹出错误，提示不可用即可」。
    //   ⇒ 复用「重新检查 / 稍后」两个出口，但不显示红叉、不说「更新出错」。
    case 'unavailable':
      return (
        <UnavailableView
          title={t('update.titleUnavailable')}
          message={t('update.messageUnavailable')}
          currentVersion={ctx.currentVersion}
          onCheck={ctx.onCheck}
          onDismiss={ctx.onDismiss}
          checkLabel={t('update.checkNow')}
          dismissLabel={t('update.later')}
        />
      );

    case 'error':
      return (
        <ErrorView
          title={t('update.titleError')}
          kind={status.kind}
          message={status.message}
          onRetry={ctx.onRetry}
          onDismiss={ctx.onDismiss}
          onOpenExternal={ctx.onOpenExternal}
          retryLabel={t('update.retry')}
          dismissLabel={t('update.later')}
          goToWebsiteLabel={t('update.errorGoToWebsite')}
          goToWebsiteHint={t('update.errorGoToWebsiteHint')}
        />
      );

    default: {
      const _exhaustive: never = status;
      return null;
    }
  }
}

// ── view primitives ──────────────────────────────────────────────────

function Header({ icon, title, subtitle }: { icon: React.ReactNode; title: string; subtitle?: string }) {
  return (
    <div className="px-5 pt-5 pb-3">
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-claude-accent/10">
        {icon}
      </div>
      <h3 className="text-center text-base font-semibold text-claude-text dark:text-claude-darkText">
        {title}
      </h3>
      {subtitle && (
        <p className="mt-1 text-center text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
          {subtitle}
        </p>
      )}
    </div>
  );
}

function VersionBlock({ currentVersion, latestVersion, pubDate, t, i18n }: {
  currentVersion?: string | null;
  latestVersion?: string;
  pubDate?: string;
  t: (k: string) => string;
  i18n?: { language?: string };
}) {
  const formattedDate = pubDate
    ? formatPubDate(pubDate, i18n.language)
    : undefined;
  return (
    <div className="mt-3 rounded-xl border border-claude-border/80 bg-claude-surface px-4 py-3 text-sm dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/40">
      {currentVersion && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
            {t('update.currentVersion')}
          </span>
          <span className="font-semibold text-claude-text dark:text-claude-darkText">v{currentVersion}</span>
        </div>
      )}
      {latestVersion && (
        <div className={`flex items-center justify-between gap-3 ${currentVersion ? 'mt-2' : ''}`}>
          <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
            {t('update.latestVersion')}
          </span>
          <span className="font-semibold text-amber-600 dark:text-amber-400">v{latestVersion}</span>
        </div>
      )}
      {formattedDate && (
        <div className={`flex items-center justify-between gap-3 ${latestVersion || currentVersion ? 'mt-2' : ''}`}>
          <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
            {t('update.publishedAt')}
          </span>
          <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary text-xs">
            {formattedDate}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Format an RFC 3339 `pub_date` for the user's locale. Falls back to
 * the raw string if `Date` can't parse it.
 */
function formatPubDate(pubDate: string, locale?: string): string {
  const d = new Date(pubDate);
  if (isNaN(d.getTime())) return pubDate;
  try {
    return d.toLocaleDateString(locale || 'zh-CN', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return pubDate;
  }
}

function Footer({ children }: { children: React.ReactNode }) {
  return <div className="px-5 pb-5 flex items-center justify-end gap-2 flex-wrap">{children}</div>;
}

function Btn({ variant = 'primary', children, onClick, disabled }: { variant?: 'primary' | 'secondary' | 'ghost'; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  const base = 'px-3 py-1.5 text-sm rounded-lg transition-colors';
  if (variant === 'primary') {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={`${base} bg-claude-accent text-white hover:bg-claude-accentHover disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        {children}
      </button>
    );
  }
  if (variant === 'ghost') {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={`${base} text-claude-textSecondary hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover`}
      >
        {children}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${base} text-claude-textSecondary hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover`}
    >
      {children}
    </button>
  );
}

function CheckingView({ title, message, showSpinner }: { title: string; message: string; showSpinner: boolean }) {
  return (
    <>
      <Header
        icon={<ArrowPathIcon className={`h-6 w-6 text-claude-accent ${showSpinner ? 'animate-spin' : ''}`} />}
        title={title}
      />
      <div className="px-5 pb-5 text-center text-sm text-claude-textSecondary dark:text-claude-darkTextSecondary">
        {message}
      </div>
    </>
  );
}

/**
 * ⭐ 2026-11-03 —— 「更新服务器暂时连不上」的中性视图。
 *
 * ⚠️ 刻意**不**复用 `ErrorView`：那个视图是红色警示 + 「前往官网下载」，
 *   暗示「出了故障、需要你处理」；而「连不上」这件事用户**无能为力**
 *   （换域名 / 传产物是服务端的事）⇒ 这里只说明现状 + 给一个「重新检查」。
 */
function UnavailableView({ title, message, currentVersion, onCheck, onDismiss, checkLabel, dismissLabel }: {
  title: string; message: string; currentVersion: string | null;
  onCheck: () => void; onDismiss: () => void; checkLabel: string; dismissLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Header
        icon={<SignalSlashIcon className="h-6 w-6 text-claude-textSecondary dark:text-claude-darkTextSecondary" />}
        title={title}
        subtitle={message}
      />
      <div className="px-5">
        <VersionBlock currentVersion={currentVersion} t={t} />
      </div>
      <Footer>
        <Btn variant="secondary" onClick={onDismiss}>{dismissLabel}</Btn>
        <Btn variant="primary" onClick={onCheck}>{checkLabel}</Btn>
      </Footer>
    </>
  );
}

function UpToDateView({ title, message, currentVersion, onCheck, onDismiss, checkLabel, dismissLabel }: {
  title: string; message: string; currentVersion: string | null;
  onCheck: () => void; onDismiss: () => void; checkLabel: string; dismissLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Header
        icon={<CheckCircleIcon className="h-6 w-6 text-emerald-500" />}
        title={title}
        subtitle={message}
      />
      <div className="px-5">
        <VersionBlock currentVersion={currentVersion} t={t} />
      </div>
      <Footer>
        <Btn variant="secondary" onClick={onDismiss}>{dismissLabel}</Btn>
        <Btn variant="primary" onClick={onCheck}>{checkLabel}</Btn>
      </Footer>
    </>
  );
}

function AvailableView({ title, message, currentVersion, latestVersion, notes, pubDate, onDownload, onSkip, onDismiss, downloadLabel, skipLabel, dismissLabel, i18n }: {
  title: string; message: string; currentVersion: string | null; latestVersion: string;
  notes?: string; pubDate?: string;
  onDownload: () => void; onDismiss: () => void;
  onSkip?: () => void;
  downloadLabel: string; skipLabel?: string; dismissLabel: string;
  i18n: { language?: string };
}) {
  const { t } = useTranslation();
  return (
    <>
      <Header
        icon={<RocketLaunchIcon className="h-6 w-6 text-claude-accent" />}
        title={title}
        subtitle={message}
      />
      <div className="px-5">
        <VersionBlock
          currentVersion={currentVersion}
          latestVersion={latestVersion}
          pubDate={pubDate}
          t={t}
          i18n={i18n}
        />
        {notes && (
          <div className="mt-3 max-h-32 overflow-y-auto rounded-lg border border-claude-border/60 bg-claude-bg/40 p-3 text-xs text-claude-textSecondary dark:border-claude-darkBorder/60 dark:bg-claude-darkBg/40 dark:text-claude-darkTextSecondary">
            {notes}
          </div>
        )}
      </div>
      <Footer>
        {onSkip && skipLabel && (
          <Btn variant="ghost" onClick={onSkip}>
            <span className="inline-flex items-center gap-1.5">
              <EyeSlashIcon className="h-4 w-4" />
              {skipLabel}
            </span>
          </Btn>
        )}
        <Btn variant="secondary" onClick={onDismiss}>{dismissLabel}</Btn>
        <Btn variant="primary" onClick={onDownload}>
          <span className="inline-flex items-center gap-1.5">
            <ArrowDownTrayIcon className="h-4 w-4" />
            {downloadLabel}
          </span>
        </Btn>
      </Footer>
    </>
  );
}

function DownloadingView({ title, latestVersion, percent, label }: { title: string; latestVersion: string; percent: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <>
      <Header
        icon={<ArrowPathIcon className="h-6 w-6 text-claude-accent animate-spin" />}
        title={title}
        subtitle={latestVersion ? `v${latestVersion}` : undefined}
      />
      <div className="px-5 pb-5 space-y-3">
        <div className="h-2 w-full overflow-hidden rounded-full bg-claude-surfaceHover dark:bg-claude-darkSurfaceHover">
          <div
            className="h-full rounded-full bg-claude-accent transition-all duration-300"
            style={{ width: `${clamped}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
          <span>{label}</span>
          <span className="font-semibold text-claude-text dark:text-claude-darkText">{clamped}%</span>
        </div>
      </div>
    </>
  );
}

function DownloadedView({ title, message, currentVersion, latestVersion, onInstall, onDismiss, installLabel, dismissLabel }: {
  title: string; message: string; currentVersion: string | null; latestVersion: string;
  onInstall: () => void; onDismiss: () => void; installLabel: string; dismissLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Header
        icon={<CheckCircleIcon className="h-6 w-6 text-emerald-500" />}
        title={title}
        subtitle={message}
      />
      <div className="px-5">
        <VersionBlock currentVersion={currentVersion} latestVersion={latestVersion} t={t} />
      </div>
      <Footer>
        <Btn variant="secondary" onClick={onDismiss}>{dismissLabel}</Btn>
        <Btn variant="primary" onClick={onInstall}>{installLabel}</Btn>
      </Footer>
    </>
  );
}

function ErrorView({ title, kind, message, onRetry, onDismiss, onOpenExternal, retryLabel, dismissLabel, goToWebsiteLabel, goToWebsiteHint }: {
  title: string; kind: import('../../services/appUpdate').UpdateErrorKind; message: string;
  onRetry: () => void; onDismiss: () => void;
  onOpenExternal?: (url: string) => void;
  retryLabel: string; dismissLabel: string;
  goToWebsiteLabel: string; goToWebsiteHint: string;
}) {
  const { t } = useTranslation();
  // Subtitle carries the kind-level headline plus the raw error so the
  // user sees the actual reason (e.g. "error sending request: ...")
  // the moment the dialog opens, without having to expand the
  // collapsible details panel.
  const subtitle = formatUpdateErrorMessage(kind, message);
  // The "go to website" handler falls back to a direct `window.open`
  // when the host shell helper isn't wired in (e.g. tests). The URL is
  // a constant above; clicking the button is always safe.
  const handleGoToWebsite = () => {
    if (onOpenExternal) {
      onOpenExternal(OFFICIAL_DOWNLOAD_URL);
    } else {
      window.open(OFFICIAL_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
    }
  };
  return (
    <>
      <Header
        icon={<ExclamationTriangleIcon className="h-6 w-6 text-red-500" />}
        title={title}
        subtitle={subtitle}
      />
      {/* Recovery hint (v1.0.28): make the "download manually from the
          official site" recommendation visible *above* the fold so the
          user doesn't have to read the raw error to find a way out.
          Auto-update failures are often non-retryable (signature
          mismatch, bad pubkey, manifest corruption), so the next-best
          step is always to fetch a clean installer manually. */}
      <div className="mx-5 mb-3 flex items-start gap-2 rounded-lg border border-claude-accent/30 bg-claude-accent/5 p-3 text-xs text-claude-text dark:text-claude-darkText">
        <ArrowTopRightOnSquareIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-claude-accent" />
        <div className="min-w-0 flex-1 leading-relaxed">
          {goToWebsiteHint}
        </div>
      </div>
      {/* The full message is mirrored inside a collapsible <details> so
          power users can grab the raw error text (e.g. for filing an
          issue) without it dominating the headline area. Defaults to
          open when the user has provided a localized summary so the
          first thing they see is the real diagnostic, not a click
          target. */}
      <details
        open
        className="mx-5 mb-3 cursor-pointer rounded-lg border border-claude-border/60 bg-claude-bg/40 p-2 text-xs text-claude-textSecondary dark:border-claude-darkBorder/60 dark:bg-claude-darkBg/40 dark:text-claude-darkTextSecondary"
      >
        <summary className="select-none">{t('update.details')}</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all text-[11px] leading-snug">
          {message || t('update.noDetails')}
        </pre>
      </details>
      <Footer>
        <Btn variant="secondary" onClick={onDismiss}>{dismissLabel}</Btn>
        <Btn variant="ghost" onClick={onRetry}>{retryLabel}</Btn>
        <Btn variant="primary" onClick={handleGoToWebsite}>
          <span className="inline-flex items-center gap-1.5">
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
            {goToWebsiteLabel}
          </span>
        </Btn>
      </Footer>
    </>
  );
}

export default AppUpdateDialog;
