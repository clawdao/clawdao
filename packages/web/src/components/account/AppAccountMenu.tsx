// @ts-nocheck
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowTopRightOnSquareIcon,
  ArrowPathIcon,
  Cog6ToothIcon,
  InformationCircleIcon,
  MegaphoneIcon,
  SparklesIcon,
  TrashIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import {
  createDdnClientHubMenuItems,
  type DdnClientHubMenuItemKey,
} from '@clawdao/ddn-client-hub';
import { i18nService } from '../../services/i18n';
import type { DdnHubAccountSession } from '../../services/accountBridge';
import AccountAvatar from './AccountAvatar';

interface AppAccountMenuProps {
  accountSession: DdnHubAccountSession | null;
  updateVersion?: string | null;
  defaultOpen?: boolean;
  onOpenLogin: () => void;
  onOpenProducts: () => void;
  onOpenFeedback: () => void;
  onOpenAbout: () => void;
  onOpenSettings: () => void;
  onOpenUpdate: () => void;
  onClearAccount: () => void;
  variant?: 'full' | 'compact';
}

const menuItemIcons: Record<DdnClientHubMenuItemKey, React.ComponentType<{ className?: string }>> = {
  login: UserCircleIcon,
  sync: ArrowPathIcon,
  clear: TrashIcon,
  products: SparklesIcon,
  feedback: MegaphoneIcon,
  update: ArrowTopRightOnSquareIcon,
  about: InformationCircleIcon,
  settings: Cog6ToothIcon,
};

const AppAccountMenu: React.FC<AppAccountMenuProps> = ({
  accountSession,
  updateVersion,
  defaultOpen = false,
  onOpenLogin,
  onOpenProducts,
  onOpenFeedback,
  onOpenAbout,
  onOpenSettings,
  onOpenUpdate,
  onClearAccount,
  variant = 'full',
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const isCompact = variant === 'compact';

  useEffect(() => {
    if (!isOpen) {
      setMenuPosition(null);
      return;
    }

    const updateMenuPosition = () => {
      const buttonRect = buttonRef.current?.getBoundingClientRect();
      if (!buttonRect) {
        return;
      }

      const menuWidth = 320;
      const viewportPadding = 12;
      const top = Math.max(viewportPadding, buttonRect.bottom + 12);
      const preferredLeft = isCompact
        ? buttonRect.left
        : buttonRect.right - menuWidth;
      const left = Math.min(
        Math.max(viewportPadding, preferredLeft),
        window.innerWidth - menuWidth - viewportPadding,
      );

      setMenuPosition({ top, left });
    };

    updateMenuPosition();

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleViewportChange = () => {
      updateMenuPosition();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [isCompact, isOpen]);

  const preferredAccountName = accountSession?.username
    || ((accountSession?.displayName && accountSession.displayName !== accountSession.daoName)
      ? accountSession.displayName
      : '');
  const accountTitle = preferredAccountName || i18nService.t('accountMenuTitle');
  const connectedContextSummary = accountSession
    ? [
        preferredAccountName || accountSession.displayName || accountSession.username,
        accountSession.daoName || i18nService.t('accountMenuConnectedFallbackDao'),
        accountSession.roleLabel || i18nService.t('accountMenuConnectedFallbackRole'),
      ].filter(Boolean).join(' · ')
    : '';
  const accountSubtitle = updateVersion
    ? i18nService.t('accountMenuStatusUpdate').replace('{version}', updateVersion)
    : accountSession
      ? [
          accountSession.daoName || i18nService.t('accountMenuConnectedFallbackDao'),
          accountSession.roleLabel || i18nService.t('accountMenuConnectedFallbackRole'),
        ].join(' · ')
      : i18nService.t('accountMenuStatusIdle');

  const menuItems = useMemo(() => {
    const baseItems = createDdnClientHubMenuItems({
      accountSession: accountSession ? {
        displayName: accountSession.displayName,
        email: accountSession.email,
        daoName: accountSession.daoName,
        roleLabel: accountSession.roleLabel,
      } : null,
      updateVersion,
      copy: {
        loginLabel: i18nService.t('accountMenuLogin'),
        loginDescription: i18nService.t('accountMenuLoginDescription'),
        syncLabel: i18nService.t('accountMenuSync'),
        syncConnectedLabel: i18nService.t('accountMenuSyncConnected'),
        syncDescription: i18nService.t('accountMenuSyncDescription'),
        syncConnectedDescription: i18nService.t('accountMenuSyncDescriptionConnected'),
        clearLabel: i18nService.t('accountMenuClear'),
        clearDescription: i18nService.t('accountMenuClearDescription'),
        productsLabel: i18nService.t('accountMenuProducts'),
        productsDescription: i18nService.t('accountMenuProductsDescription'),
        feedbackLabel: i18nService.t('accountMenuFeedback'),
        feedbackDescription: i18nService.t('accountMenuFeedbackDescription'),
        updateLabel: i18nService.t('accountMenuUpdate'),
        updateDescription: i18nService.t('accountMenuUpdateDescription'),
        updateIdleDescription: i18nService.t('accountMenuUpdateDescriptionIdle'),
        aboutLabel: i18nService.t('accountMenuAbout'),
        aboutDescription: i18nService.t('accountMenuAboutDescription'),
        settingsLabel: i18nService.t('accountMenuSettings'),
        settingsDescription: i18nService.t('accountMenuSettingsDescription'),
      },
    }).filter((item) => item.key !== 'sync');

    const settingsItem = baseItems.find((item) => item.key === 'settings');
    const remainingItems = baseItems.filter((item) => item.key !== 'settings');
    if (!settingsItem) {
      return remainingItems;
    }

    const filteredItems = [
      remainingItems[0],
      settingsItem,
      ...remainingItems.slice(1),
    ].filter(Boolean);

    // Filter out login and clear from the main list as they are now in the header
    return filteredItems.filter((item) => {
      if (item.key === 'login' || item.key === 'clear') {
        return false;
      }
      return true;
    });
  }, [accountSession, updateVersion]);

  const handleMenuItemClick = (key: DdnClientHubMenuItemKey) => {
    switch (key) {
      case 'login':
        onOpenLogin();
        break;
      case 'clear':
        onClearAccount();
        break;
      case 'products':
        onOpenProducts();
        break;
      case 'feedback':
        onOpenFeedback();
        break;
      case 'update':
        onOpenUpdate();
        break;
      case 'about':
        onOpenAbout();
        break;
      case 'settings':
        onOpenSettings();
        break;
    }
  };

  const menuContent = isOpen ? (
    <div
      ref={menuRef}
      className="non-draggable fixed z-[9999] w-[320px] overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-popover popover-enter dark:border-claude-darkBorder dark:bg-claude-darkSurface"
      style={menuPosition ? { top: menuPosition.top, left: menuPosition.left } : undefined}
      role="menu"
    >
      <div className="border-b border-claude-border/80 bg-gradient-to-br from-sky-500/12 via-transparent to-emerald-500/12 px-4 py-4 dark:border-claude-darkBorder/80">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-claude-text dark:text-claude-darkText">
              {i18nService.t('accountMenuTitle')}
            </div>
            {accountSession && (
              <div className="mt-1.5 text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                <span className="font-medium">{i18nService.t('accountMenuConnectedContext')}</span>
                <span className="ml-1">{connectedContextSummary}</span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                if (accountSession) {
                  onClearAccount();
                } else {
                  onOpenLogin();
                }
              }}
              className="inline-flex h-8 items-center rounded-lg bg-sky-500/10 px-3 text-xs font-bold text-sky-600 transition-colors hover:bg-sky-500/20 active:scale-95 dark:bg-sky-400/10 dark:text-sky-400"
            >
              {accountSession ? i18nService.t('accountMenuClear') : i18nService.t('accountMenuLogin')}
            </button>
            {accountSession && (
              <span className="inline-flex h-6 items-center rounded-md border border-emerald-400/35 bg-emerald-500/15 px-1.5 text-[10px] font-bold text-emerald-700 dark:border-emerald-300/20 dark:text-emerald-200">
                {i18nService.t('accountMenuConnectedBadge')}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="p-2">
        {menuItems.map((item) => {
          const Icon = menuItemIcons[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setIsOpen(false);
                handleMenuItemClick(item.key);
              }}
              className={`flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors ${
                item.highlight
                  ? 'bg-amber-500/10 hover:bg-amber-500/15 dark:bg-amber-400/10 dark:hover:bg-amber-400/15'
                  : 'hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
              }`}
              role="menuitem"
            >
              <span className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                item.highlight
                  ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-200'
                  : 'bg-claude-surfaceHover text-claude-textSecondary dark:bg-claude-darkSurfaceHover dark:text-claude-darkTextSecondary'
              }`}>
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-claude-text dark:text-claude-darkText">
                  {item.label}
                </span>
                <span className="mt-1 block text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                  {item.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen((current) => !current)}
        className={isCompact
          ? 'non-draggable inline-flex items-center justify-center rounded-2xl border border-claude-border/70 bg-white/70 p-1.5 shadow-sm transition-colors hover:bg-white dark:border-claude-darkBorder/70 dark:bg-claude-darkSurface/70 dark:hover:bg-claude-darkSurface'
          : 'non-draggable inline-flex items-center gap-3 rounded-2xl border border-claude-border/80 bg-white/85 px-3 py-2 text-left shadow-sm transition-colors hover:bg-white dark:border-claude-darkBorder/80 dark:bg-claude-darkSurface/90 dark:hover:bg-claude-darkSurface'}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={i18nService.t('accountMenuLabel')}
      >
        <span className="relative">
          <AccountAvatar avatarUrl={accountSession?.avatarUrl} size={isCompact ? 'sm' : 'md'} />
          {updateVersion && (
            <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-white bg-amber-500 dark:border-claude-darkSurface" />
          )}
        </span>
        {!isCompact && (
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-claude-text dark:text-claude-darkText">
              {accountTitle}
            </span>
            <span className="block truncate text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
              {accountSubtitle}
            </span>
          </span>
        )}
      </button>

      {menuContent && typeof document !== 'undefined'
        ? createPortal(menuContent, document.body)
        : menuContent}
    </div>
  );
};

export default AppAccountMenu;