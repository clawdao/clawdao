/**
 * UpdateTab — Settings panel tab for the Tauri updater.
 *
 * Lets the user toggle:
 *   * `autoCheck` — periodic background check on startup + every 12h
 *                   (recommended ON; disabling means the only check
 *                   happens when the user explicitly clicks
 *                   "Check for updates"). When a newer manifest is
 *                   found, a red-dot badge on the account avatar in
 *                   the sidebar surfaces it; the user clicks the
 *   badge to open the update dialog.
 *   * `autoDownload` — when ON, a newly-detected version starts
 *                     downloading in the background without waiting
 *                     for the user. The badge flips to a spinner;
 *                     click the badge to open the dialog and restart
 *                     once the bundle is staged. Default OFF so first-
 *                     time users opt in explicitly.
 *
 * Also surfaces the "skipped version" the user dismissed from the
 * update dialog, with a "Restore" button to undo the skip. The user
 * can always skip a NEW version from the dialog — this is just a way
 * to clear a previous skip.
 *
 * Settings are persisted via `setUpdateSettings` (tauri-plugin-store
 * on the Rust side).
 */
import { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CloudArrowDownIcon,
  EyeSlashIcon,
  MagnifyingGlassCircleIcon,
  ArrowPathIcon,
  BeakerIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  getUpdateSettings,
  setUpdateSettings,
  type UpdateChannel,
  type UpdateSettings,
  DEFAULT_UPDATE_SETTINGS,
} from '../../services/appUpdate';

export const UpdateTab: React.FC = () => {
  const { t } = useTranslation();
  const [settings, setLocal] = useState<UpdateSettings>(DEFAULT_UPDATE_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    getUpdateSettings()
      .then((s) => { if (!cancelled) { setLocal(s); setLoading(false); } })
      .catch((e) => {
        console.warn('[UpdateTab] Failed to load settings:', e);
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const persist = useCallback(async (next: UpdateSettings) => {
    setLocal(next);
    setSaving(true);
    try {
      await setUpdateSettings(next);
      setSavedAt(Date.now());
    } catch (e) {
      console.error('[UpdateTab] Failed to save settings:', e);
    } finally {
      setSaving(false);
    }
  }, []);

  const toggleAutoCheck = useCallback(() => {
    void persist({ ...settings, autoCheck: !settings.autoCheck });
  }, [persist, settings]);

  const toggleAutoDownload = useCallback(() => {
    void persist({ ...settings, autoDownload: !settings.autoDownload });
  }, [persist, settings]);

  const clearSkippedVersion = useCallback(() => {
    void persist({ ...settings, skippedVersion: null });
  }, [persist, settings]);

  // ⭐ v1.0.37 / plan 161 —— **更新通道**（稳定 / 测试）。
  const selectChannel = useCallback((channel: UpdateChannel) => {
    if (channel === settings.channel) return;
    void persist({ ...settings, channel });
  }, [persist, settings]);

  if (loading) {
    return (
      <div className="text-sm text-claude-textSecondary">…</div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
        <div className="flex items-center gap-3 mb-3">
          <div className="w-9 h-9 rounded-lg bg-claude-accent/10 flex items-center justify-center">
            <CloudArrowDownIcon className="w-5 h-5 text-claude-accent" />
          </div>
          <div>
            <p className="text-xs text-claude-textSecondary">
              {t('update.settingsDescription')}
            </p>
          </div>
        </div>

        <div className="space-y-3 mt-4">
          <SettingRow
            icon={<MagnifyingGlassCircleIcon className="w-4 h-4" />}
            title={t('update.autoCheckTitle')}
            description={t('update.autoCheckDescription')}
            checked={settings.autoCheck}
            onChange={toggleAutoCheck}
            disabled={saving}
          />
          <SettingRow
            icon={<ArrowPathIcon className="w-4 h-4" />}
            title={t('update.autoDownloadTitle')}
            description={t('update.autoDownloadDescription')}
            checked={settings.autoDownload}
            onChange={toggleAutoDownload}
            disabled={saving}
          />
          {/* ⭐ v1.0.37 / plan 161 —— 更新通道（稳定 / 测试）。
              ⛔ 这里**不放 CID**（用户拍板：身份标识只出现在账号菜单底部）。 */}
          <ChannelRow
            title={t('update.channelTitle')}
            description={t('update.channelDescription')}
            value={settings.channel}
            onChange={selectChannel}
            disabled={saving}
            stableLabel={t('update.channelStable')}
            betaLabel={t('update.channelBeta')}
          />
        </div>

        {settings.skippedVersion && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
            <div className="flex items-start gap-2 min-w-0">
              <EyeSlashIcon className="mt-0.5 w-4 h-4 flex-shrink-0 text-amber-500" />
              <div className="min-w-0">
                <div className="text-xs font-medium text-claude-text">
                  {t('update.skippedVersionTitle', { version: settings.skippedVersion })}
                </div>
                <div className="text-[11px] text-claude-textSecondary">
                  {t('update.skippedVersionDescription')}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={clearSkippedVersion}
              disabled={saving}
              className="flex-shrink-0 inline-flex items-center gap-1 rounded-md border border-claude-border bg-claude-surface px-2 py-1 text-xs text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover disabled:opacity-50"
            >
              <XMarkIcon className="w-3 h-3" />
              {t('update.skippedVersionRestore')}
            </button>
          </div>
        )}

        {savedAt && (
          <div className="mt-3 text-[11px] text-claude-textSecondary">
            {t('update.settingsSaved')}
          </div>
        )}
      </div>
    </div>
  );
};

function SettingRow({
  icon,
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={`flex items-start gap-3 p-3 rounded-lg border border-claude-border/60 bg-claude-surfaceInset cursor-pointer transition-colors hover:bg-claude-surfaceHover ${
        disabled ? 'opacity-50 cursor-not-allowed' : ''
      }`}
    >
      <div className="mt-0.5 text-claude-textSecondary">{icon}</div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-claude-text">{title}</div>
        <div className="mt-0.5 text-xs text-claude-textSecondary">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={(e) => {
          e.preventDefault();
          if (!disabled) onChange();
        }}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-claude-accent' : 'bg-claude-border'
        } ${disabled ? 'opacity-50' : ''}`}
      >
        {/* ADR-025: animate `left` instead of `transform: translate-x` for
            macOS 13 / Safari 16.0-16.3 compat. See CharacterSettingsModal
            toggle comment for full rationale. w-9 = 36px, knob = 16px, so
            left-4 = 16px (right-aligned) vs left-0.5 = 2px (left-aligned). */}
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow absolute top-0.5 transition-[left] duration-200 ${
            checked ? 'left-[18px]' : 'left-0.5'
          }`}
        />
      </button>
    </label>
  );
}

function ChannelRow({
  title,
  description,
  value,
  onChange,
  disabled,
  stableLabel,
  betaLabel,
}: {
  title: string;
  description: string;
  value: UpdateChannel;
  onChange: (channel: UpdateChannel) => void;
  disabled?: boolean;
  stableLabel: string;
  betaLabel: string;
}) {
  const options: Array<{ value: UpdateChannel; label: string }> = [
    { value: 'stable', label: stableLabel },
    { value: 'beta', label: betaLabel },
  ];
  return (
    <div
      className={`flex items-start gap-3 p-3 rounded-lg border border-claude-border/60 bg-claude-surfaceInset transition-colors ${
        disabled ? 'opacity-50' : ''
      }`}
    >
      <div className="mt-0.5 text-claude-textSecondary">
        <BeakerIcon className="w-4 h-4" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-claude-text">{title}</div>
        <div className="mt-0.5 text-xs text-claude-textSecondary">{description}</div>
        <div className="mt-2 flex items-center gap-4">
          {options.map((option) => (
            <label key={option.value} className="flex items-center gap-1.5 text-xs text-claude-text cursor-pointer">
              <input
                type="radio"
                name="update-channel"
                value={option.value}
                checked={value === option.value}
                disabled={disabled}
                onChange={() => { if (!disabled) onChange(option.value); }}
                className="accent-claude-accent"
              />
              {option.label}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

export default UpdateTab;
