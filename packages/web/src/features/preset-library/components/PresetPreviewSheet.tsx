import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  XMarkIcon,
  UserCircleIcon,
  CheckBadgeIcon,
} from '@heroicons/react/24/solid';
import type { AgentPreset } from '@clawdao/shared-types';

interface PresetPreviewSheetProps {
  preset: AgentPreset;
  onClose: () => void;
  onUse: () => void;
}

/**
 * v1.0.34 适配：shared-types AgentPreset.skills 是 string[]（不是带 level
 * 的对象），且没有 `capabilities` 字段（只有 `defaultCapabilities?: string[]`）。
 * ponytail: 不假装字段存在；capabilities 段直接删掉（不是核心浏览信息，
 * 用户选 preset 主要看 roleBackstory），skills 渲染为字符串 chip。
 */
export const PresetPreviewSheet: React.FC<PresetPreviewSheetProps> = ({
  preset,
  onClose,
  onUse,
}) => {
  const { t } = useTranslation();

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />

      <div className="relative w-full max-w-lg bg-white rounded-xl shadow-2xl flex flex-col max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl"
              style={{ backgroundColor: `${preset.color}20` }}
            >
              {preset.icon}
            </div>
            <div>
              <h3 className="font-semibold text-claude-text">{preset.name}</h3>
              <span
                className="px-2 py-0.5 rounded-full text-xs font-medium"
                style={{ backgroundColor: `${preset.color}15`, color: preset.color }}
              >
                {t(`presetLibrary.filter.${preset.category}`)}
              </span>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4 space-y-6">
          <div>
            <p className="text-sm text-claude-textSecondary mb-2">
              {t('presetLibrary.preview.description')}
            </p>
            <p className="text-claude-text">{preset.description ?? ''}</p>
          </div>

          {preset.roleBackstory && (
            <div>
              <div className="flex items-center gap-2 mb-2">
                <UserCircleIcon className="w-4 h-4 text-claude-accent" />
                <span className="text-sm font-medium text-claude-text">
                  {t('presetLibrary.preview.backstory')}
                </span>
              </div>
              <p className="text-sm text-claude-textSecondary bg-claude-surfaceInset rounded-lg p-3">
                {preset.roleBackstory}
              </p>
            </div>
          )}

          {preset.skills && preset.skills.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <CheckBadgeIcon className="w-4 h-4 text-claude-accent" />
                <span className="text-sm font-medium text-claude-text">
                  {t('presetLibrary.preview.skills')}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {preset.skills.map((skill) => (
                  <span
                    key={skill}
                    className="px-2.5 py-1 bg-claude-surfaceInset text-claude-text text-sm rounded-lg"
                  >
                    {skill}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-claude-border">
          <button
            onClick={onUse}
            className="w-full py-2.5 bg-claude-accent text-white rounded-lg font-medium hover:bg-claude-accent/90 transition-colors"
          >
            {t('presetLibrary.actions.use')}
          </button>
        </div>
      </div>
    </div>
  );
};
