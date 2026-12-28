import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';

export const PermissionsTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);

  if (!settings) return <div className="text-claude-textSecondary">{t('common.loading')}</div>;

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsPermissions.allowPlugins')}</label>
          <textarea
            value={settings.permissions.allowPlugins.join('\n')}
            onChange={(e) =>
              dispatch(
                updateSettings({
                  permissions: {
                    ...settings.permissions,
                    allowPlugins: e.target.value.split('\n').filter(Boolean),
                  },
                })
              )
            }
            placeholder={t('settingsPermissions.onePerLine')}
            rows={4}
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent resize-none"
          />
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsPermissions.denyPlugins')}</label>
          <textarea
            value={settings.permissions.denyPlugins.join('\n')}
            onChange={(e) =>
              dispatch(
                updateSettings({
                  permissions: {
                    ...settings.permissions,
                    denyPlugins: e.target.value.split('\n').filter(Boolean),
                  },
                })
              )
            }
            placeholder={t('settingsPermissions.onePerLine')}
            rows={4}
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent resize-none"
          />
        </div>

        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <h3 className="text-sm font-medium text-claude-text mb-2">{t('settingsPermissions.selfEvolution')}</h3>
          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoEvolve}
                onChange={(e) =>
                  dispatch(updateSettings({ autoEvolve: e.target.checked }))
                }
                className="w-4 h-4 rounded accent-claude-accent"
              />
              <span className="text-sm text-claude-textSecondary">
                {t('settingsPermissions.autoEvolve')}
              </span>
            </label>

            <div className="flex items-center gap-2">
              <span className="text-sm text-claude-textSecondary">{t('settingsPermissions.learningMode')}:</span>
              <select
                value={settings.learningMode}
                onChange={(e) =>
                  dispatch(
                    updateSettings({ learningMode: e.target.value as 'off' | 'observe' | 'active' })
                  )
                }
                className="px-2 py-1 rounded bg-claude-surfaceInset border border-claude-border text-claude-text text-sm"
              >
                <option value="off">{t('settingsPermissions.off')}</option>
                <option value="observe">{t('settingsPermissions.observe')}</option>
                <option value="active">{t('settingsPermissions.active')}</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
