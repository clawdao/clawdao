import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';

export const MemoryTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);

  if (!settings) return <div className="text-claude-textSecondary">{t('common.loading')}</div>;

  const memory = settings.memory || {
    shortTermEnabled: true,
    shortTermThreshold: 20,
    longTermEnabled: false,
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-medium text-claude-text">{t('settingsMemory.title')}</h2>

      <div className="space-y-3">
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <h3 className="text-sm font-medium text-claude-text mb-2">{t('settingsMemory.shortTerm')}</h3>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={memory.shortTermEnabled}
              onChange={(e) =>
                dispatch(updateSettings({ memory: { ...memory, shortTermEnabled: e.target.checked } }))
              }
              className="w-4 h-4 rounded accent-claude-accent"
            />
            <span className="text-sm text-claude-textSecondary">启用短期记忆压缩</span>
          </label>
        </div>

        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <h3 className="text-sm font-medium text-claude-text mb-2">{t('settingsMemory.longTerm')}</h3>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={memory.longTermEnabled}
              onChange={(e) =>
                dispatch(updateSettings({ memory: { ...memory, longTermEnabled: e.target.checked } }))
              }
              className="w-4 h-4 rounded accent-claude-accent"
            />
            <span className="text-sm text-claude-textSecondary">启用长期记忆存储</span>
          </label>
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsMemory.compressThreshold')}</label>
          <input
            type="number"
            value={memory.shortTermThreshold}
            onChange={(e) =>
              dispatch(updateSettings({ memory: { ...memory, shortTermThreshold: parseInt(e.target.value, 10) } }))
            }
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
          <p className="text-xs text-claude-textSecondary mt-1">消息数达到阈值后触发压缩</p>
        </div>
      </div>
    </div>
  );
};
