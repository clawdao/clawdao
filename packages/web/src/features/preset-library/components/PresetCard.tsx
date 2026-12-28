import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  EyeIcon,
  PencilSquareIcon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import type { AgentPreset } from '@clawdao/shared-types';

interface PresetCardProps {
  preset: AgentPreset;
  onPreview: (preset: AgentPreset) => void;
  onEdit: (preset: AgentPreset) => void;
  onDelete?: (preset: AgentPreset) => void;
  onUse: (preset: AgentPreset) => void;
}

export const PresetCard: React.FC<PresetCardProps> = ({
  preset,
  onPreview,
  onEdit,
  onDelete,
  onUse,
}) => {
  const { t } = useTranslation();

  return (
    <div className="bg-claude-surfaceInset rounded-xl p-4 hover:shadow-lg transition-all duration-200 group">
      <div className="flex items-start gap-3 mb-3">
        <div
          className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl shrink-0"
          style={{ backgroundColor: `${preset.color}20` }}
        >
          {preset.icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-claude-text truncate">{preset.name}</h3>
            {preset.isBuiltIn && (
              <span className="px-1.5 py-0.5 bg-claude-accent/10 text-claude-accent text-xs rounded">
                {t('presetLibrary.builtin')}
              </span>
            )}
          </div>
          <p className="text-sm text-claude-textSecondary line-clamp-2 mt-0.5">
            {preset.description ?? ''}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 mb-3">
        <span
          className="px-2 py-1 rounded-full text-xs font-medium"
          style={{ backgroundColor: `${preset.color}15`, color: preset.color }}
        >
          {t(`presetLibrary.filter.${preset.category}`)}
        </span>
      </div>

      <div className="flex items-center justify-between pt-3 border-t border-claude-border">
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            onClick={() => onPreview(preset)}
            className="p-2 rounded-lg hover:bg-claude-surfaceMuted text-claude-textSecondary hover:text-claude-text transition-colors"
            title={t('presetLibrary.actions.preview')}
          >
            <EyeIcon className="w-4 h-4" />
          </button>
          <button
            onClick={() => onEdit(preset)}
            className="p-2 rounded-lg hover:bg-claude-surfaceMuted text-claude-textSecondary hover:text-claude-text transition-colors"
            title={t('presetLibrary.actions.edit')}
          >
            <PencilSquareIcon className="w-4 h-4" />
          </button>
          {onDelete && !preset.isBuiltIn && (
            <button
              onClick={() => onDelete(preset)}
              className="p-2 rounded-lg hover:bg-red-50 text-claude-textSecondary hover:text-red-500 transition-colors"
              title={t('presetLibrary.actions.delete')}
            >
              <TrashIcon className="w-4 h-4" />
            </button>
          )}
        </div>
        <button
          onClick={() => onUse(preset)}
          className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accent/90 transition-colors"
        >
          {t('presetLibrary.actions.use')}
        </button>
      </div>
    </div>
  );
};
