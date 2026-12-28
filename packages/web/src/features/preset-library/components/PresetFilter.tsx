import React from 'react';
import { useTranslation } from 'react-i18next';
import { MagnifyingGlassIcon, FunnelIcon } from '@heroicons/react/24/solid';
import { PRESET_CATEGORIES } from '../constants';
import type { AgentPresetCategory } from '@clawdao/shared-types';

interface PresetFilterProps {
  searchQuery: string;
  selectedCategory: AgentPresetCategory | 'all';
  onSearchChange: (query: string) => void;
  onCategoryChange: (category: AgentPresetCategory | 'all') => void;
}

export const PresetFilter: React.FC<PresetFilterProps> = ({
  searchQuery,
  selectedCategory,
  onSearchChange,
  onCategoryChange,
}) => {
  const { t } = useTranslation();

  return (
    <div className="space-y-3">
      <div className="relative">
        <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={t('presetLibrary.searchPlaceholder')}
          className="w-full pl-10 pr-4 py-2.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-2 focus:ring-claude-accent/50 focus:border-claude-accent transition-colors"
        />
      </div>

      <div className="flex items-center gap-2">
        <FunnelIcon className="w-4 h-4 text-claude-textSecondary shrink-0" />
        <div className="flex flex-wrap gap-1.5 overflow-x-auto pb-1">
          {PRESET_CATEGORIES.map((category) => (
            <button
              key={category.value}
              onClick={() => onCategoryChange(category.value as AgentPresetCategory | 'all')}
              className={`px-2.5 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                selectedCategory === category.value
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:bg-claude-surfaceMuted hover:text-claude-text'
              }`}
            >
              {t(category.labelKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
