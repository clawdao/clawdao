// AccountSessionModal — ddn-hub account panel.
// v1.x → Plan 063: 客户端三个登录 tab（用户名/手机/微信）全部下线，
// 唯一登录入口是「网页登录」按钮（点击 → 系统浏览器 → ddn-hub 登录页
// → deep-link 回调 → DesktopAuthCallbackHandler 接收）。
// 已登录面板保留：avatar、刷新、切换 DAO、访问官网。

import React, { useEffect, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import type { DdnHubAccountSession } from '../../services/accountBridge';
import AccountAvatar from './AccountAvatar';

interface AccountSessionModalProps {
  session: DdnHubAccountSession | null;
  /**
   * 会话读取是否已**完成**（无论结论是「已登录」还是「确认未登录」）。
   *
   * ⚠️ 2026-10-11：`session` 曾经只有二值（`null` = 没登录），
   *   于是一次瞬时读取失败就把**已登录**用户弹成了登录表单
   *   （实测截图：点「打开账号中心」出来的是登录页，不是用户中心）。
   *   ⇒ 弹窗需要三态：已登录 / **还没读到** / 确认未登录。
   *   未读到时**不渲染登录表单** —— 那是在说一件还不知道的事（Δ70）。
   */
  sessionResolved?: boolean;
  onClose: () => void;
  onOpenWebsite: () => void;
  onLoginWeb: () => void | Promise<void>;
  onRefresh: () => Promise<void>;
  onSwitchDao: (daoId: string) => Promise<void>;
}

const AccountSessionModal: React.FC<AccountSessionModalProps> = ({
  session,
  sessionResolved = false,
  onClose,
  onOpenWebsite,
  onLoginWeb,
  onRefresh,
  onSwitchDao,
}) => {
  const [error, setError] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [selectedCredentialDaoId, setSelectedCredentialDaoId] = useState('');
  const [webLoginPending, setWebLoginPending] = useState(false);

  useEffect(() => {
    setSelectedCredentialDaoId(session?.daoId ?? '');
    setError(null);
    setWebLoginPending(false);
  }, [session]);

  const handleWebLogin = async () => {
    setError(null);
    setWebLoginPending(true);
    try {
      await Promise.resolve(onLoginWeb());
    } catch (loginError) {
      console.error('Failed to launch web login:', loginError);
      setError(loginError instanceof Error ? loginError.message : i18nService.t('accountBridgeLoginFailed'));
    } finally {
      // ponytail 2026-10-10：原来只在 catch 里复位 `webLoginPending`，
      // 于是**成功路径把它永久留在 true**。按钮是 `disabled={webLoginPending}`，
      // 第一次点完登录按钮就再也点不动了 —— 除非关掉弹窗重新打开。
      //
      // 这个 pending 的职责只是「别在浏览器还没打开时重复点击」，
      // 而 `onLoginWeb()` 一 resolve 就代表浏览器已经开出去了，
      // 所以 finally 里复位既保留了防抖、又不至于把按钮焊死。
      setWebLoginPending(false);
    }
  };

  const handleRefresh = async () => {
    setIsSyncing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (refreshError) {
      console.error('Failed to refresh DDN Hub account session:', refreshError);
      setError(refreshError instanceof Error ? refreshError.message : i18nService.t('accountBridgeRefreshFailed'));
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSwitchDao = async () => {
    if (!selectedCredentialDaoId.trim()) {
      setError(i18nService.t('accountBridgeDaoSwitchRequired'));
      return;
    }

    setIsSyncing(true);
    setError(null);
    try {
      await onSwitchDao(selectedCredentialDaoId.trim());
    } catch (switchError) {
      console.error('Failed to switch current DDN Hub DAO:', switchError);
      setError(switchError instanceof Error ? switchError.message : i18nService.t('accountBridgeDaoSwitchFailed'));
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop" onClick={onClose}>
      <div
        className="modal-content w-full max-w-2xl mx-4 overflow-hidden rounded-2xl shadow-modal dark:bg-claude-darkSurface bg-claude-surface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-3 border-b border-claude-border/80 dark:border-claude-darkBorder/80">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
                {i18nService.t('accountBridgeTitle')}
              </h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
              aria-label={i18nService.t('close')}
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="px-5 py-4 space-y-4">
          {session && (
            <div className="rounded-2xl border border-sky-400/20 bg-gradient-to-r from-sky-500/10 via-white/70 to-emerald-500/10 px-4 py-4 dark:from-sky-400/10 dark:via-claude-darkBg/60 dark:to-emerald-400/10">
              <div className="flex items-center gap-3">
                <AccountAvatar avatarUrl={session.avatarUrl} size="lg" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-claude-text dark:text-claude-darkText">
                    {session.displayName}
                  </div>
                  <div className="mt-1 text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {[session.daoName || i18nService.t('accountMenuConnectedFallbackDao'), session.roleLabel || i18nService.t('accountMenuConnectedFallbackRole')].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ⚠️ 2026-10-11：只在**已确认读毕且确实没有会话**时才说「请登录」。
              「还没读到」那一帧渲染下面那个占位，不谎称未登录（Δ70）。 */}
          {session === null && !sessionResolved && (
            <div className="rounded-2xl border border-claude-border bg-claude-surfaceInset/50 px-4 py-6 text-center text-sm text-claude-textSecondary dark:text-claude-darkTextSecondary">
              正在读取账号信息…
            </div>
          )}

          {session === null && sessionResolved && (
            <div className="rounded-2xl border border-sky-400/25 bg-sky-500/8 px-4 py-4 dark:border-sky-300/20">
              <div className="text-sm font-semibold text-claude-text dark:text-claude-darkText">
                {i18nService.t('accountBridgeWebLoginTitle')}
              </div>
              <div className="mt-1 text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('accountBridgeWebLoginDescription')}
              </div>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => void handleWebLogin()}
                  disabled={webLoginPending}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-700 disabled:opacity-70"
                >
                  {webLoginPending
                    ? i18nService.t('accountBridgeWebLoginPending')
                    : i18nService.t('accountBridgeWebLoginAction')}
                </button>
              </div>
            </div>
          )}

          {session && (
            <>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  className="px-3 py-2 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover disabled:opacity-70"
                  disabled={isSyncing || session?.source !== 'credentials'}
                >
                  {i18nService.t('accountBridgeRefreshAction')}
                </button>
              </div>

              {session?.source === 'credentials' && (session.availableDaos?.length ?? 0) > 0 && (
                <div className="mt-4 rounded-xl border border-claude-border/80 bg-white/70 px-3 py-3 dark:border-claude-darkBorder/80 dark:bg-claude-darkBg/40">
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {i18nService.t('accountBridgeDaoSwitchTitle')}
                  </div>
                  <div className="mt-1 text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {i18nService.t('accountBridgeDaoSwitchDescription')}
                  </div>

                  <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end">
                    <label className="block flex-1 space-y-1.5">
                      <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">
                        {i18nService.t('accountBridgeDaoSwitchLabel')}
                      </span>
                      <select
                        value={selectedCredentialDaoId}
                        onChange={(event) => setSelectedCredentialDaoId(event.target.value)}
                        className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
                        disabled={isSyncing}
                      >
                        {session.availableDaos?.map((dao) => (
                          <option key={dao.daoId || dao.daoName} value={dao.daoId}>
                            {[dao.daoName || dao.daoId, dao.roleLabel || i18nService.t('accountMenuConnectedFallbackRole'), dao.isCurrent ? i18nService.t('accountBridgeDaoSwitchCurrent') : ''].filter(Boolean).join(' · ')}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleSwitchDao()}
                      className="px-3 py-2 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover disabled:opacity-70"
                      disabled={isSyncing || !selectedCredentialDaoId || selectedCredentialDaoId === session.daoId}
                    >
                      {i18nService.t('accountBridgeDaoSwitchAction')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {error && (
            <div className="rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:border-red-400/20 dark:text-red-300">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 pb-5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenWebsite}
            className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
          >
            {i18nService.t('accountBridgeOpenWebsite')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-sm rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
            >
              {i18nService.t('cancel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AccountSessionModal;
