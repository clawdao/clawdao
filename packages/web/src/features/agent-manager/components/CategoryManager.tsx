import React from 'react';
import { useTranslation } from 'react-i18next';
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/solid';
import type { CategoryConfig, AgentCategory } from '../types';
import { DEFAULT_COLORS } from '../constants';

interface CategoryManagerProps {
  categories: CategoryConfig[];
  onAddCategory: (category: Omit<CategoryConfig, 'id'>) => void;
  onRemoveCategory: (categoryId: AgentCategory) => void;
}

export const CategoryManager: React.FC<CategoryManagerProps> = ({
  categories,
  onAddCategory,
  onRemoveCategory,
}) => {
  const { t } = useTranslation();
  const [newLabel, setNewLabel] = React.useState('');
  const [selectedColor, setSelectedColor] = React.useState(DEFAULT_COLORS[0]);

  const handleAdd = () => {
    if (!newLabel.trim()) return;
    
    const newCategory: Omit<CategoryConfig, 'id'> = {
      label: newLabel.trim(),
      color: `text-${selectedColor.replace('#', '')}`,
      bgColor: `bg-${selectedColor.replace('#', '')}15`,
    };
    
    onAddCategory(newCategory);
    setNewLabel('');
  };

  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-claude-text">{t('agentManager.categoryManager')}</h3>
      
      {/* 现有分类 */}
      <div className="space-y-2">
        {categories.map((category) => (
          <div
            key={category.id}
            className="flex items-center justify-between p-2 bg-claude-surfaceInset rounded-lg"
          >
            <div className="flex items-center gap-3">
              <div
                className="w-3 h-3 rounded-full"
                style={{ backgroundColor: category.color.replace('text-', '#') }}
              />
              <span className="text-sm text-claude-text">{category.label}</span>
            </div>
            {category.id !== 'custom' && (
              <button
                onClick={() => onRemoveCategory(category.id)}
                className="p-1 rounded hover:bg-claude-surfaceMuted text-claude-textSecondary hover:text-red-500 transition-colors"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      
      {/* 添加新分类 */}
      <div className="border-t border-claude-border pt-4">
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder={t('agentManager.newCategoryPlaceholder')}
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
          />
          <div className="flex items-center gap-1">
            {DEFAULT_COLORS.map((color) => (
              <button
                key={color}
                onClick={() => setSelectedColor(color)}
                className={`w-6 h-6 rounded-full transition-transform ${
                  selectedColor === color ? 'ring-2 ring-offset-1 ring-claude-accent scale-110' : ''
                }`}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <button
            onClick={handleAdd}
            disabled={!newLabel.trim()}
            className="p-2 bg-claude-accent text-white rounded-lg hover:bg-claude-accentHover transition-colors disabled:opacity-50"
            title={t('common.add')}
          >
            <PlusIcon className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};