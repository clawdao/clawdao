/**
 * 技能选择器组件
 * 用于在会话创建/编辑时选择关联的技能
 */

import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MagnifyingGlassIcon,
  CheckIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/outline';
import { PuzzlePieceIcon } from '@heroicons/react/24/solid';
import { skillService, type Skill } from '../../services/skills/skills';

interface SkillSelectorProps {
  selectedSkillIds: string[];
  onChange: (skillIds: string[]) => void;
  disabled?: boolean;
}

export const SkillSelector: React.FC<SkillSelectorProps> = ({
  selectedSkillIds,
  onChange,
  disabled = false,
}) => {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [skills, setSkills] = useState<Skill[]>([]);

  // 初始化加载技能
  useEffect(() => {
    const load = async () => {
      await skillService.init();
      setSkills(skillService.getSkills());
    };
    load();
  }, []);

  // 获取启用的技能
  const enabledSkills = useMemo(
    () => skills.filter((s) => s.enabled),
    [skills]
  );

  // 获取分类
  const categories = useMemo(() => skillService.getCategories(), [skills]);

  // 过滤技能
  const filteredSkills = useMemo(() => {
    let result = enabledSkills;

    if (selectedCategory !== 'all') {
      result = result.filter((s) => s.category === selectedCategory);
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description?.toLowerCase().includes(q) ||
          s.tags?.some((tag) => tag.toLowerCase().includes(q))
      );
    }

    return result;
  }, [enabledSkills, selectedCategory, searchQuery]);

  const toggleSkill = (skillId: string) => {
    if (selectedSkillIds.includes(skillId)) {
      onChange(selectedSkillIds.filter((id) => id !== skillId));
    } else {
      onChange([...selectedSkillIds, skillId]);
    }
  };

  // 获取类别显示名称（支持 i18n）
  const getCategoryName = (category: Skill['category']) => {
    const cat = categories.find((c) => c.id === category);
    if (!cat) return category;
    return i18n.language.startsWith('zh') ? cat.name_zh : cat.name;
  };

  return (
    <div className="relative">
      {/* Trigger button - 适配文字宽度 */}
      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={`min-w-[80px] flex items-center justify-between px-2.5 py-1.5 bg-claude-surface border border-claude-border rounded-lg text-sm transition-colors ${
          disabled
            ? 'opacity-50 cursor-not-allowed'
            : 'hover:border-claude-accent/50 cursor-pointer'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <PuzzlePieceIcon className="w-4 h-4 text-claude-accent shrink-0" />
          <span className="text-claude-text">
            {selectedSkillIds.length > 0
              ? t('settings.capabilities.skillSelector.selectedCount', { count: selectedSkillIds.length })
              : t('settings.capabilities.skillSelector.placeholder', '技能')}
          </span>
        </div>
        <ChevronDownIcon
          className={`w-4 h-4 text-claude-textSecondary transition-transform shrink-0 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Dropdown - 向上弹出 */}
      {isOpen && (
        <div className="absolute z-50 bottom-full left-0 mb-1 w-72 bg-claude-surface border border-claude-border rounded-lg shadow-lg max-h-80 overflow-hidden flex flex-col">
          {/* Search */}
          <div className="p-2 border-b border-claude-border">
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('settings.capabilities.skillSelector.searchPlaceholder', '搜索技能...')}
                className="w-full pl-8 pr-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-sm focus:outline-none focus:border-claude-accent"
              />
            </div>
          </div>

          {/* Category tabs */}
          <div className="flex flex-wrap gap-1 p-2 border-b border-claude-border">
            <button
              onClick={() => setSelectedCategory('all')}
              className={`px-2 py-0.5 rounded text-xs ${
                selectedCategory === 'all'
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
             全部
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-2 py-0.5 rounded text-xs ${
                  selectedCategory === cat.id
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                {i18n.language.startsWith('zh') ? cat.name_zh : cat.name}
              </button>
            ))}
          </div>

          {/* Skill list - 优化布局：类别标签在第二行 */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredSkills.length === 0 ? (
              <div className="text-center py-4 text-claude-textSecondary text-sm">
                {enabledSkills.length === 0
                  ? t('settings.capabilities.skillSelector.noSkills', '暂无可用技能')
                  : t('settings.capabilities.skillSelector.noMatch', '没有匹配的技能')}
              </div>
            ) : (
              filteredSkills.map((skill) => {
                const isSelected = selectedSkillIds.includes(skill.id);
                return (
                  <button
                    key={skill.id}
                    onClick={() => toggleSkill(skill.id)}
                    className={`w-full flex items-start gap-2 px-2 py-2 rounded text-left transition-colors ${
                      isSelected
                        ? 'bg-claude-accent/10 border border-claude-accent/30'
                        : 'hover:bg-claude-surfaceInset border border-transparent'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 mt-0.5 ${
                        isSelected
                          ? 'bg-claude-accent border-claude-accent'
                          : 'border-claude-border'
                      }`}
                    >
                      {isSelected && (
                        <CheckIcon className="w-3 h-3 text-white" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      {/* 第一行：技能名称 -完整显示，不截断 */}
                      <div className="text-sm font-medium text-claude-text">
                        {skill.name}
                      </div>
                      {/* 第二行：类别标签 + 描述 */}
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary shrink-0">
                          {getCategoryName(skill.category)}
                        </span>
                        {skill.description && (
                          <span className="text-[10px] text-claude-textSecondary truncate">
                            {skill.description}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="p-2 border-t border-claude-border flex justify-end">
            <button
              onClick={() => setIsOpen(false)}
              className="px-3 py-1 text-sm text-claude-textSecondary hover:text-claude-text"
            >
              {t('settings.capabilities.skillSelector.close', '关闭')}
            </button>
          </div>
        </div>
      )}

      {/* Click outside to close */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsOpen(false)}
        />
      )}
    </div>
  );
};

export default SkillSelector;