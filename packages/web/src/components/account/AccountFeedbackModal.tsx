import React, { useMemo, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import type { DdnHubAccountSession } from '../../services/accountBridge';
import type { OfficialFeedbackPayload } from '../../services/officialSiteBridge';

interface AccountFeedbackModalProps {
  accountSession: DdnHubAccountSession | null;
  onClose: () => void;
  onSubmit: (payload: OfficialFeedbackPayload) => Promise<void>;
}

const AccountFeedbackModal: React.FC<AccountFeedbackModalProps> = ({
  accountSession,
  onClose,
  onSubmit,
}) => {
  const [form, setForm] = useState<OfficialFeedbackPayload>({
    name: accountSession?.displayName || '',
    email: accountSession?.email || '',
    phone: '',
    companyName: accountSession?.daoName || '',
    requirements: '',
    priority: 'medium',
    contactTime: 'anytime',
  });
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const connectedHint = useMemo(() => {
    if (!accountSession) {
      return null;
    }

    return `${accountSession.displayName} · ${accountSession.daoName || i18nService.t('accountMenuConnectedFallbackDao')}`;
  }, [accountSession]);

  const handleChange = <K extends keyof OfficialFeedbackPayload>(key: K, value: OfficialFeedbackPayload[K]) => {
    setForm((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const handleSubmit = async () => {
    if (!form.name.trim() || !form.email.trim() || !form.phone.trim() || !form.requirements.trim()) {
      setError(i18nService.t('feedbackHubValidationRequired'));
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        ...form,
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        companyName: form.companyName?.trim() || undefined,
        companyType: form.companyType?.trim() || undefined,
        requirements: form.requirements.trim(),
      });
      onClose();
    } catch (submitError) {
      console.error('Failed to submit feedback:', submitError);
      setError(submitError instanceof Error ? submitError.message : i18nService.t('feedbackHubSubmitFailed'));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop" onClick={onClose}>
      <div
        className="modal-content mx-4 flex w-full max-w-2xl max-h-[85vh] flex-col overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-claude-border/80 px-5 py-4 dark:border-claude-darkBorder/80">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-base font-semibold text-claude-text dark:text-claude-darkText">
                {i18nService.t('feedbackHubTitle')}
              </div>
              <div className="mt-2 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('feedbackHubDescription')}
              </div>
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
          {connectedHint && (
            <div className="mt-4 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-3 text-xs leading-5 text-emerald-800 dark:border-emerald-300/20 dark:text-emerald-100">
              {i18nService.t('feedbackHubConnectedHint')}
              {' '}
              {connectedHint}
            </div>
          )}
        </div>

        <div className="grid gap-4 overflow-y-auto px-5 py-5 md:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubName')}
            </span>
            <input
              value={form.name}
              onChange={(event) => handleChange('name', event.target.value)}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
              placeholder={i18nService.t('feedbackHubNamePlaceholder')}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubPhone')}
            </span>
            <input
              value={form.phone}
              onChange={(event) => handleChange('phone', event.target.value)}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
              placeholder={i18nService.t('feedbackHubPhonePlaceholder')}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubEmail')}
            </span>
            <input
              value={form.email}
              onChange={(event) => handleChange('email', event.target.value)}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
              placeholder={i18nService.t('feedbackHubEmailPlaceholder')}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubCompany')}
            </span>
            <input
              value={form.companyName ?? ''}
              onChange={(event) => handleChange('companyName', event.target.value)}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
              placeholder={i18nService.t('feedbackHubCompanyPlaceholder')}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubPriority')}
            </span>
            <select
              value={form.priority}
              onChange={(event) => handleChange('priority', event.target.value as OfficialFeedbackPayload['priority'])}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
            >
              <option value="high">{i18nService.t('feedbackHubPriorityHigh')}</option>
              <option value="medium">{i18nService.t('feedbackHubPriorityMedium')}</option>
              <option value="low">{i18nService.t('feedbackHubPriorityLow')}</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubContactTime')}
            </span>
            <select
              value={form.contactTime}
              onChange={(event) => handleChange('contactTime', event.target.value as OfficialFeedbackPayload['contactTime'])}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
            >
              <option value="morning">{i18nService.t('feedbackHubContactMorning')}</option>
              <option value="afternoon">{i18nService.t('feedbackHubContactAfternoon')}</option>
              <option value="anytime">{i18nService.t('feedbackHubContactAnytime')}</option>
            </select>
          </label>

          <label className="block space-y-1.5 md:col-span-2">
            <span className="text-sm font-medium text-claude-text dark:text-claude-darkText">
              {i18nService.t('feedbackHubRequirements')}
            </span>
            <textarea
              value={form.requirements}
              onChange={(event) => handleChange('requirements', event.target.value)}
              rows={6}
              className="w-full rounded-xl border border-claude-border bg-claude-bg px-3 py-2.5 text-sm outline-none transition-colors focus:border-claude-accent dark:border-claude-darkBorder dark:bg-claude-darkBg dark:text-claude-darkText"
              placeholder={i18nService.t('feedbackHubRequirementsPlaceholder')}
            />
          </label>
        </div>

        <div className="border-t border-claude-border/80 px-5 py-4 dark:border-claude-darkBorder/80">
          {error && (
            <div className="mb-3 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:border-red-300/20 dark:text-red-200">
              {error}
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs leading-5 text-claude-textSecondary dark:text-claude-darkTextSecondary">
              {i18nService.t('feedbackHubPrivacyHint')}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-2 text-sm text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
              >
                {i18nService.t('close')}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={isSubmitting}
                className="rounded-lg bg-claude-accent px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-claude-accentHover disabled:opacity-70"
              >
                {isSubmitting ? i18nService.t('feedbackHubSubmitting') : i18nService.t('feedbackHubSubmit')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AccountFeedbackModal;
