// @ts-nocheck
import React, { useState } from 'react';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
// ⭐ 批注（2026-12-13 十五次）—— 隐私政策 / 用户协议的入口在「关于」里（全文按需查看）。
import { LegalDocumentDialog, type LegalDocumentKind } from '../legal/LegalDocumentDialog';

interface AboutProps {
  /**
   * Current app version. Sourced from `services/appVersion.ts` (which
   * prefers the **native IPC** `get_app_version` ⇒ Rust's `CARGO_PKG_VERSION`
   * ⇒ the version of the binary the user actually installed).
   *
   * `null` means "couldn't be read" — the row then shows the "unknown"
   * label instead of a fake `0.0.0`.
   */
  currentVersion: string | null;
  /**
   * Why the version couldn't be read (if it couldn't). Surfaced as a
   * tooltip so the row doesn't look broken for no reason.
   */
  currentVersionError?: string | null;
  /**
   * Whether the version lookup is still in flight. While `true` the row
   * shows the "fetching…" placeholder.
   */
  isVersionLoading?: boolean;
  /**
   * Latest version reported by the upgrade endpoint
   * (`checkForAppUpdate` → S3 updater manifest via the Tauri proxy).
   * `null` when the user is already on the latest version (or the
   * endpoint returned no newer release).
   */
  latestVersion?: string | null;
  /**
   * State of the latest-version check.
   *
   * ⭐ v1.0.33 fix-28：从「一个布尔量」改成**四态** —— 旧写法把
   * 「还没查」「在查」「查完了」混在一起 ⇒ 弹窗里那一行会永远停在
   * 「获取中…」（既没有结论也没有错误），用户看着像坏了。
   *
   * ⭐ 2026-11-03：加**第五态 `unavailable`** —— 「更新服务器连不上」。
   *   它**不是错误**（用户无能为力）⇒ 显示成中性的「暂时无法检查」，
   *   **不**用红色、**不**写「检查失败」。
   */
  latestCheckState?: 'idle' | 'checking' | 'done' | 'error' | 'unavailable';
  /**
   * If the last check failed (network, signature, etc.), the message is
   * surfaced here so the user knows the row reflects a transport
   * failure rather than "already up to date".
   */
  updateCheckError?: string | null;
  /** Re-run the update check (the "check again" affordance). */
  onCheckUpdate?: () => void;
  onClose: () => void;
  onOpenLink: (url: string) => void;
  onOpenEmbeddedBrowser?: (url: string) => void;
}

const ABOUT_LINKS: Array<{ labelKey: string; url: string }> = [
  { labelKey: 'aboutHubOpenHome', url: 'https://limschain.com' },
  { labelKey: 'aboutHubOpenProducts', url: 'https://limschain.com/products' },
  { labelKey: 'aboutHubOpenHelp', url: 'https://limschain.com/helps' },
  { labelKey: 'aboutHubOpenFeedback', url: 'https://limschain.com/feedback' },
];

const About: React.FC<AboutProps> = ({
  currentVersion,
  currentVersionError = null,
  isVersionLoading = false,
  latestVersion,
  latestCheckState = 'idle',
  updateCheckError = null,
  onCheckUpdate,
  onClose,
  onOpenLink,
  onOpenEmbeddedBrowser,
}) => {
  // 法律文本查看器（隐私政策 / 用户协议）—— 关掉首启弹窗后，这是**唯一**入口。
  const [legalKind, setLegalKind] = useState<LegalDocumentKind | null>(null);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop" onClick={onClose}>
      <div
        className="modal-content mx-4 flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-claude-border/80 bg-gradient-to-r from-sky-500/10 via-transparent to-cyan-500/10 px-5 py-4 dark:border-claude-darkBorder/80">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="text-base font-semibold text-claude-text dark:text-claude-darkText">
                {i18nService.t('aboutHubTitle')}
              </div>
              <div className="mt-2 max-w-3xl text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('aboutHubDescription')}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
            >
              {i18nService.t('close')}
            </button>
          </div>
        </div>

        <div className="overflow-y-auto px-5 py-5">
          <div className="mx-auto flex w-full max-w-md flex-col gap-4">
            <section className="rounded-2xl border border-claude-border/80 bg-white/80 p-4 dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/60">
              <div className="text-xs font-medium uppercase tracking-[0.18em] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('aboutHubVersionTitle')}
              </div>
              <div className="mt-3 space-y-3 text-sm text-claude-text dark:text-claude-darkText">
                <div>
                  <div className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {i18nService.t('aboutHubCurrentVersion')}
                  </div>
                  <div
                    className="mt-1 font-semibold"
                    title={currentVersionError ?? undefined}
                  >
                    {isVersionLoading
                      ? i18nService.t('aboutHubCurrentVersionLoading')
                      : currentVersion
                        ? currentVersion
                        : (
                          <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                            {i18nService.t('aboutHubCurrentVersionUnknown')}
                          </span>
                        )}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {i18nService.t('aboutHubLatestVersion')}
                  </div>
                  <div className="mt-1 flex items-center gap-2 font-semibold">
                    {latestCheckState === 'checking' && (
                      <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {i18nService.t('aboutHubLatestVersionFallback')}
                      </span>
                    )}
                    {latestCheckState === 'idle' && (
                      <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {i18nService.t('aboutHubLatestVersionNotChecked')}
                      </span>
                    )}
                    {latestCheckState === 'done' && latestVersion && (
                      <span className="text-amber-600 dark:text-amber-400">{latestVersion}</span>
                    )}
                    {latestCheckState === 'done' && !latestVersion && (
                      <span className="text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {i18nService.t('aboutHubLatestVersionUpToDate')}
                      </span>
                    )}
                    {latestCheckState === 'error' && (
                      <span
                        className="text-red-500 dark:text-red-400"
                        title={updateCheckError ?? undefined}
                      >
                        {i18nService.t('aboutHubLatestVersionCheckFailed')}
                      </span>
                    )}
                    {/* ⭐ 2026-11-03 —— 「连不上更新服务器」是**中性状态**，
                        不是错误 ⇒ 不用红色、不写「检查失败」（用户无能为力）。 */}
                    {latestCheckState === 'unavailable' && (
                      <span
                        className="text-claude-textSecondary dark:text-claude-darkTextSecondary"
                        title={updateCheckError ?? undefined}
                      >
                        {i18nService.t('aboutHubLatestVersionUnavailable')}
                      </span>
                    )}
                    {onCheckUpdate && latestCheckState !== 'checking' && (
                      <button
                        type="button"
                        onClick={onCheckUpdate}
                        className="rounded-md px-1.5 py-0.5 text-xs font-medium text-sky-600 transition-colors hover:bg-claude-surfaceHover dark:text-sky-400 dark:hover:bg-claude-darkSurfaceHover"
                      >
                        {i18nService.t('aboutHubCheckUpdate')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-claude-border/80 bg-white/80 p-4 dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/60">
              <div className="text-xs font-medium uppercase tracking-[0.18em] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('aboutHubLinksTitle')}
              </div>
              <div className="mt-3 flex flex-col gap-2">
                {ABOUT_LINKS.map((entry) => (
                  <div key={entry.labelKey} className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenLink(entry.url)}
                      className="inline-flex flex-1 items-center justify-between rounded-lg border border-claude-border px-3 py-2 text-sm font-medium text-claude-text transition-colors hover:bg-claude-surfaceHover dark:border-claude-darkBorder dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover"
                    >
                      <span>{i18nService.t(entry.labelKey)}</span>
                      <ArrowTopRightOnSquareIcon className="h-4 w-4" />
                    </button>
                    {onOpenEmbeddedBrowser && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenEmbeddedBrowser(entry.url);
                        }}
                        className="inline-flex items-center rounded-lg border border-claude-border px-3 py-2 text-xs font-medium text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:border-claude-darkBorder dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
                        title={i18nService.t('productHubOpenInline')}
                      >
                        {i18nService.t('productHubOpenInline')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* ⭐ 批注（2026-12-13 十五次）—— 法律条款：两个文字链接 + 默认同意说明。
                不再用首启弹窗打断用户（与多数桌面客户端一致：装好即用，协议随时可查）。 */}
            <section
              className="rounded-2xl border border-claude-border/80 bg-white/80 p-4 dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/60"
              data-testid="about-legal-section"
            >
              <div className="text-xs font-medium uppercase tracking-[0.18em] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                法律条款
              </div>
              <div className="mt-3 flex flex-col gap-2">
                {([
                  { kind: 'terms' as const, label: '用户协议' },
                  { kind: 'privacy' as const, label: '隐私政策' },
                ]).map((entry) => (
                  <button
                    key={entry.kind}
                    type="button"
                    onClick={() => setLegalKind(entry.kind)}
                    className="inline-flex flex-1 items-center justify-between rounded-lg border border-claude-border px-3 py-2 text-sm font-medium text-claude-text transition-colors hover:bg-claude-surfaceHover dark:border-claude-darkBorder dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover"
                    data-testid={`about-legal-open-${entry.kind}`}
                  >
                    <span>{entry.label}</span>
                    <span className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                      查看全文
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-[11px] leading-5 text-claude-textTertiary dark:text-claude-darkTextSecondary">
                首次创建团队时需要勾选同意《用户协议》与《隐私政策》才能继续；
                协议全文可随时通过上面的链接查阅。
              </p>
            </section>
          </div>
        </div>
      </div>

      {legalKind && (
        <LegalDocumentDialog kind={legalKind} onClose={() => setLegalKind(null)} />
      )}
    </div>
  );
};

export default About;
