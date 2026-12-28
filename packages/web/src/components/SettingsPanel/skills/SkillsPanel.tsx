/**
 * SkillsPanel.tsx — v1.0.34 改读 skillService（不再硬编码）
 *
 * 历史：原版用 14 项硬编码 SYSTEM_SKILLS（文件/浏览器/AI 等），与
 * src/skills/ 下的 SKILL.md 扫描结果不一致——真实技能源是 skillService（17
 * 项扫描 + 系统内置兜底 + 用户安装）。v1.0.34 改读 skillService.getSkills()，
 * 真正能反映「安装了哪些技能」。
 *
 * Skill 接口（扁平）vs 旧 ParsedSkill（带 parameters/body/relatedSkills）：
 * 旧 detail modal 里那些字段 Skill 接口根本没有数据，删除——避免编造空
 * 内容，留 description + category + tags 已够用户判断技能用途。toolName /
 * handler / system 等用 isOfficial + isBuiltIn 推断（ponytail: 二者都 ≈
 * "系统自带"，不要分两个标签）。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MagnifyingGlassIcon,
  InformationCircleIcon,
  ChevronRightIcon,
  PuzzlePieceIcon,
} from '@heroicons/react/24/solid';
import { skillService, SKILL_CATEGORIES, type Skill } from '../../../services/skills';

interface SkillView {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  isOfficial: boolean;
  isBuiltIn: boolean;
  isUserInstalled: boolean;
  version: string;
}

function skillToView(s: Skill): SkillView {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    category: s.category ?? 'other',
    tags: s.tags ?? [],
    isOfficial: s.isOfficial,
    isBuiltIn: s.isBuiltIn,
    isUserInstalled: !s.isBuiltIn && !s.isOfficial,
    version: s.version ?? '1.0.0',
  };
}

export const SkillsPanel: React.FC = () => {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedSkill, setSelectedSkill] = useState<SkillView | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await skillService.init();
      if (cancelled) return;
      setSkills(skillService.getSkills().map(skillToView));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredSkills = skills.filter((skill) => {
    if (selectedCategory !== 'all' && skill.category !== selectedCategory) {
      return false;
    }
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      return (
        skill.name.toLowerCase().includes(query) ||
        skill.description.toLowerCase().includes(query) ||
        skill.tags.some((tag) => tag.toLowerCase().includes(query))
      );
    }
    return true;
  });

  const getCategoryName = (categoryId: string): string => {
    const cat = SKILL_CATEGORIES.find((c) => c.id === categoryId);
    return cat?.name_zh ?? cat?.name ?? categoryId;
  };

  const visibleCategories = SKILL_CATEGORIES.filter((c) => {
    if (c.id === 'all') return true;
    return skills.some((s) => s.category === c.id);
  });

  if (loading) {
    return (
      <div className="text-center py-8 text-claude-textSecondary">
        {t('settings.capabilities.skills.loading')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 搜索框 */}
      <div className="relative">
        <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={t('settings.capabilities.skills.searchPlaceholder')}
          className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
        />
      </div>

      {/* 分类筛选 */}
      <div className="flex flex-wrap gap-2">
        {visibleCategories.map((cat) => (
          <button
            key={cat.id}
            onClick={() => setSelectedCategory(cat.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              selectedCategory === cat.id
                ? 'bg-claude-accent text-white'
                : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
            }`}
          >
            {cat.name_zh ?? cat.name} ({cat.id === 'all' ? skills.length : skills.filter((s) => s.category === cat.id).length})
          </button>
        ))}
      </div>

      {/* 技能列表 */}
      {filteredSkills.length === 0 ? (
        <div className="text-center py-8 text-claude-textSecondary">
          {t('settings.capabilities.skills.noSkills')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredSkills.map((skill) => (
            <div
              key={skill.id}
              onClick={() => setSelectedSkill(skill)}
              className={`p-4 rounded-lg border cursor-pointer transition-colors ${
                selectedSkill?.id === skill.id
                  ? 'border-claude-accent bg-claude-accent/5'
                  : 'border-claude-border bg-claude-surface hover:border-claude-accent/50'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <PuzzlePieceIcon className="w-4 h-4 text-claude-accent shrink-0" />
                    <h4 className="font-medium text-claude-text truncate">{skill.name}</h4>
                    {(skill.isOfficial || skill.isBuiltIn) && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600">
                        系统
                      </span>
                    )}
                    {skill.isUserInstalled && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600">
                        用户
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-claude-textSecondary mt-1 line-clamp-2">
                    {skill.description}
                  </p>
                  <div className="flex items-center gap-2 mt-2">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                      {getCategoryName(skill.category)}
                    </span>
                    {skill.tags.slice(0, 2).map((tag) => (
                      <span
                        key={tag}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <ChevronRightIcon className="w-4 h-4 text-claude-textSecondary shrink-0 ml-2" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 技能详情弹窗 */}
      {selectedSkill && (
        <SkillDetailModal skill={selectedSkill} onClose={() => setSelectedSkill(null)} />
      )}

      {/* 帮助信息 */}
      <div className="flex items-start gap-2 p-3 rounded-lg bg-claude-surfaceInset border border-claude-border">
        <InformationCircleIcon className="w-4 h-4 text-claude-accent shrink-0 mt-0.5" />
        <div className="text-xs text-claude-textSecondary">
          <p>{t('settings.capabilities.skills.helpText1')}</p>
          <p className="mt-1">{t('settings.capabilities.skills.helpText2')}</p>
        </div>
      </div>
    </div>
  );
};

// 技能详情弹窗
interface SkillDetailModalProps {
  skill: SkillView;
  onClose: () => void;
}

const SkillDetailModal: React.FC<SkillDetailModalProps> = ({ skill, onClose }) => {
  const { t } = useTranslation();

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-claude-surface rounded-xl shadow-modal w-[90vw] max-w-lg max-h-[80vh] overflow-hidden flex flex-col">
        <div className="flex items-start justify-between p-6 border-b border-claude-border">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-medium text-claude-text">{skill.name}</h3>
              {(skill.isOfficial || skill.isBuiltIn) && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600">
                  系统技能
                </span>
              )}
              {skill.isUserInstalled && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600">
                  用户安装
                </span>
              )}
            </div>
            <p className="text-sm text-claude-textSecondary mt-1">{skill.description}</p>
          </div>
          <button onClick={onClose} className="text-claude-textSecondary hover:text-claude-text">
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="space-y-2">
            <h4 className="text-sm font-medium text-claude-text">基本信息</h4>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-claude-textSecondary">分类</span>
                <span className="text-claude-text">{skill.category}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-claude-textSecondary">版本</span>
                <span className="text-claude-text font-mono">{skill.version}</span>
              </div>
            </div>
          </div>

          {skill.tags.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-sm font-medium text-claude-text">标签</h4>
              <div className="flex flex-wrap gap-1">
                {skill.tags.map((tag) => (
                  <span
                    key={tag}
                    className="text-xs px-2 py-1 rounded bg-claude-surfaceInset text-claude-textSecondary"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-claude-border">
          <button
            onClick={onClose}
            className="w-full px-4 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors"
          >
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SkillsPanel;