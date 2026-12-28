/**
 * `components/account/AccountClientIdRow.tsx` —— **账号菜单底部的 CID 行**
 * （v1.0.37 / plan 161 §7.6）。
 *
 * ── 位置（用户指定）──────────────────────────────────────────────────────
 * 左下角账号头像展开的菜单**最底部**（「关于」下面一行）。
 *
 * ── 只放什么 ────────────────────────────────────────────────────────────
 * `CID  <值>  [复制]` —— **就这三样**。
 * ⛔ **不加任何解释性文案**（「灰度白名单按它定向」这种是**运营侧概念**，
 *    对普通用户没有意义 ⇒ 不写）。
 * ⛔ **不放进「设置 → 更新」**（用户拍板：那里是更新设置页，
 *    塞一个身份标识是噪音）⇒ CID 全局只出现在这一处。
 *
 * ── 剪贴板 ──────────────────────────────────────────────────────────────
 * 复用仓内**现成**的 `writeClipboard`（`features/contextMenu/editOps.ts`，
 * navigator.clipboard + execCommand 降级）⇒ **不新建**剪贴板工具。
 *
 * @module components/account/AccountClientIdRow
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';

import { getClientId } from '../../services/clientIdentity';
import { showAppToast } from '../../services/toast';
import { writeClipboard } from '../../features/contextMenu/editOps';

export const AccountClientIdRow: React.FC = () => {
  const { t } = useTranslation();
  const [clientId, setClientId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getClientId().then((id) => {
      if (!cancelled) setClientId(id);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (!clientId) return;
    const copied = await writeClipboard(clientId);
    showAppToast(
      copied ? t('account.cidCopied') : t('account.cidCopyFailed'),
      copied ? 'info' : 'error',
    );
  }, [clientId, t]);

  return (
    <div
      data-testid="account-menu-client-id"
      className="flex items-center gap-2 px-3 py-2 text-xs text-claude-textTertiary"
    >
      <span className="shrink-0 font-medium tracking-wide">{t('account.cidLabel')}</span>
      <span
        title={clientId ?? undefined}
        className="min-w-0 flex-1 truncate font-mono text-claude-textSecondary"
      >
        {clientId || '—'}
      </span>
      <button
        type="button"
        onClick={() => { void handleCopy(); }}
        disabled={!clientId}
        title={t('account.cidCopy')}
        aria-label={t('account.cidCopy')}
        className="shrink-0 inline-flex items-center gap-1 rounded-md border border-claude-border bg-claude-surface px-1.5 py-0.5 text-[11px] text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover disabled:opacity-40"
      >
        <ClipboardDocumentIcon className="h-3 w-3" />
        {t('account.cidCopy')}
      </button>
    </div>
  );
};

export default AccountClientIdRow;
