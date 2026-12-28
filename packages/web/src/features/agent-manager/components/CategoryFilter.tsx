import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CategoryConfig, AgentCategory } from '../types';

interface CategoryFilterProps {
  categories: CategoryConfig[];
  selected: AgentCategory | 'all';
  onChange: (category: AgentCategory | 'all') => void;
}

export const CategoryFilter: React.FC<CategoryFilterProps> = ({
  categories,
  selected,
  onChange,
}) => {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <button
        onClick={() => onChange('all')}
        className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
          selected === 'all'
            ? 'bg-claude-accent text-white'
            : 'bg-claude-surfaceInset text-claude-text hover:bg-claude-surfaceMuted'
        }`}
      >
        {t('common.all')}
      </button>
      {categories.map((category) => (
        <button
          key={category.id}
          onClick={() => onChange(category.id)}
          className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
            selected === category.id
              ? `${category.bgColor} ${category.color} ring-2 ring-offset-1 ring-current`
              : 'bg-claude-surfaceInset text-claude-text hover:bg-claude-surfaceMuted'
          }`}
        >
          {category.label}
        </button>
      ))}
    </div>
  );
};