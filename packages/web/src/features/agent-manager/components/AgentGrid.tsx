import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { PlusIcon, ArrowPathIcon, MagnifyingGlassIcon, ChartBarIcon, BuildingLibraryIcon } from '@heroicons/react/24/solid';
import { AgentCard } from './AgentCard';
import { CategoryFilter } from './CategoryFilter';
import type { AgentCardViewData, AgentCategory } from '../types';
import { CATEGORIES } from '../constants';
import { RuntimeMonitor } from '../../role-settings';
import { PresetLibraryPanel } from '../../preset-library';
import type { AgentPreset } from '@clawdao/shared-types';

interface AgentGridProps {
  agents: AgentCardViewData[];
  loading?: boolean;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onCreate: () => void;
  onRefresh?: () => void;
  onViewDetail?: (id: string) => void;
  onUsePreset?: (preset: AgentPreset) => void;
  hideMonitorButton?: boolean;
}

export const AgentGrid: React.FC<AgentGridProps> = ({
  agents,
  loading,
  onEdit,
  onDelete,
  onCreate,
  onRefresh,
  onViewDetail,
  onUsePreset,
  hideMonitorButton = false,
}) => {
  const { t } = useTranslation();
  const [selectedCategory, setSelectedCategory] = useState<AgentCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showMonitor, setShowMonitor] = useState(false);
  const [showPresetLibrary, setShowPresetLibrary] = useState(false);

  // 过滤后的代理列表
  const filteredAgents = useMemo(() => {
    return agents.filter((agent) => {
      // 分类过滤
      if (selectedCategory !== 'all' && agent.category !== selectedCategory) {
        return false;
      }
      // 搜索过滤
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        return (
          agent.name.toLowerCase().includes(query) ||
          agent.roleTitle?.toLowerCase().includes(query) ||
          agent.roleGoal?.toLowerCase().includes(query)
        );
      }
      return true;
    });
  }, [agents, selectedCategory, searchQuery]);

  // 按分类分组
  const groupedAgents = useMemo(() => {
    if (selectedCategory === 'all') {
      const groups: Record<string, AgentCardViewData[]> = {};
      CATEGORIES.forEach((cat) => {
        groups[cat.id] = filteredAgents.filter((a) => a.category === cat.id);
      });
      return groups;
    }
    return { [selectedCategory]: filteredAgents };
  }, [filteredAgents, selectedCategory]);

  const handleUsePreset = (preset: AgentPreset) => {
    onUsePreset?.(preset);
    setShowPresetLibrary(false);
  };

  return (
    <div className="h-full flex flex-col">
      {/* 顶部操作栏 */}
      <div className="flex flex-col gap-3 mb-6">
        {/* 第一行：搜索框 + 操作按钮 */}
        <div className="flex items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
            <input
              type="text"
              placeholder="搜索员工..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder:text-claude-textSecondary focus:outline-none focus:border-claude-accent"
            />
          </div>
          <div className="flex items-center gap-2 ml-4">
            {onRefresh && (
              <button
                onClick={onRefresh}
                disabled={loading}
                className="flex items-center gap-2 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors disabled:opacity-50"
              >
                <ArrowPathIcon className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                {t('common.refresh')}
              </button>
            )}
            <button
              onClick={() => setShowPresetLibrary(true)}
              className="flex items-center gap-2 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
            >
              <BuildingLibraryIcon className="w-4 h-4" />
              模板
            </button>
            {!hideMonitorButton && (
              <button
                onClick={() => setShowMonitor(true)}
                className="flex items-center gap-2 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
              >
                <ChartBarIcon className="w-4 h-4" />
                {t('agentManager.monitor')}
              </button>
            )}
            <button
              onClick={onCreate}
              className="flex items-center gap-2 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
            >
              <PlusIcon className="w-4 h-4" />
              新增员工
            </button>
          </div>
        </div>
        {/* 第二行：分类筛选 */}
        <div className="flex items-center">
          <CategoryFilter
            categories={CATEGORIES}
            selected={selectedCategory}
            onChange={setSelectedCategory}
          />
        </div>
      </div>
      
      {/* 网格内容 */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex justify-center items-center h-64">
            <div className="w-8 h-8 border-4 border-claude-accent/30 border-t-claude-accent rounded-full animate-spin" />
          </div>
        ) : filteredAgents.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-claude-textSecondary">
            <div className="text-6xl mb-4">👥</div>
            <p className="text-lg font-medium">{t('agentManager.emptyTitle')}</p>
            <p className="text-sm mt-1">{t('agentManager.emptyDescription')}</p>
            <div className="flex gap-2 mt-4">
              <button
                onClick={onCreate}
                className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
              >
                新增员工
              </button>
              <button
                onClick={() => setShowPresetLibrary(true)}
                className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
              >
                <BuildingLibraryIcon className="w-4 h-4 inline mr-1" />
                从模板创建
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {Object.entries(groupedAgents).map(([categoryId, categoryAgents]) => {
              if (categoryAgents.length === 0) return null;
              const category = CATEGORIES.find((c) => c.id === categoryId);
              return (
                <div key={categoryId}>
                  {selectedCategory === 'all' && category && (
                    <div className="flex items-center gap-2 mb-3">
                      <div 
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: category.color.replace('text-', '').replace('-600', '') }}
                      />
                      <h3 className="font-semibold text-claude-text">{category.label}</h3>
                      <span className="text-xs text-claude-textSecondary">({categoryAgents.length})</span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                    {categoryAgents.map((agent) => (
                      <AgentCard
                        key={agent.id}
                        agent={agent}
                        onEdit={onEdit}
                        onDelete={onDelete}
                        onViewDetail={onViewDetail}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      
      {/* 运行监控面板 */}
      <RuntimeMonitor
        isOpen={showMonitor}
        onClose={() => setShowMonitor(false)}
      />
      
      {/* 预设库面板 */}
      <PresetLibraryPanel
        isOpen={showPresetLibrary}
        onClose={() => setShowPresetLibrary(false)}
        onUsePreset={handleUsePreset}
      />
    </div>
  );
};

export default AgentGrid;