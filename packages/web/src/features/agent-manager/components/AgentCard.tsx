import React from 'react';
import { useTranslation } from 'react-i18next';
import { PencilIcon, TrashIcon } from '@heroicons/react/24/solid';
import { EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
import type { AgentCardViewData } from '../types';
import { getCategoryConfig } from '../constants';

interface AgentCardProps {
  agent: AgentCardViewData;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onViewDetail?: (id: string) => void;
}

export const AgentCard: React.FC<AgentCardProps> = ({ agent, onEdit, onDelete, onViewDetail }) => {
  const { t } = useTranslation();
  
  const categoryConfig = agent.category ? getCategoryConfig(agent.category) : null;
  
  // 状态颜色映射
  const statusColors: Record<string, string> = {
    online: 'bg-green-500',
    offline: 'bg-gray-400',
    busy: 'bg-yellow-500',
  };

  return (
    <div className="bg-white rounded-xl border border-claude-border p-4 hover:shadow-md transition-all duration-200 group">
      {/* 顶部彩色条 */}
      <div 
        className="h-1 rounded-t-xl mb-3" 
        style={{ backgroundColor: agent.color || '#3B82F6' }}
      />
      
      <div className="flex items-start gap-3">
        {/* 图标 */}
        <div className="relative">
          <div
            className="w-12 h-12 rounded-lg flex items-center justify-center text-2xl"
            style={{ backgroundColor: `${agent.color || '#3B82F6'}15` }}
          >
            {agent.icon || '👤'}
          </div>
          {/* 状态指示器 */}
          <span className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-white ${statusColors[agent.status]}`} />
        </div>

        {/* 信息区域 */}
        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-claude-text truncate">
            {agent.name}
          </h3>
          {agent.roleTitle && (
            <p className="text-xs text-claude-textSecondary truncate">
              {agent.roleTitle}
            </p>
          )}
          {agent.roleGoal && (
            <p className="text-xs text-claude-textSecondary mt-1 line-clamp-2">
              {agent.roleGoal}
            </p>
          )}
        </div>
      </div>

      {/* 分类标签 + 操作按钮（右下角） */}
      <div className="mt-3 flex items-center justify-between">
        {categoryConfig && (
          <span className={`text-xs px-2 py-0.5 rounded-full ${categoryConfig.bgColor} ${categoryConfig.color}`}>
            {categoryConfig.label}
          </span>
        )}
        <div className="flex items-center gap-1">
          <button
            onClick={() => onEdit(agent.id)}
            className="p-1.5 rounded-md hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-accent transition-colors"
            title={t('common.edit')}
          >
            <PencilIcon className="w-4 h-4" />
          </button>
          <button
            onClick={() => onDelete(agent.id)}
            className="p-1.5 rounded-md hover:bg-red-50 text-claude-textSecondary hover:text-red-500 transition-colors"
            title={t('common.delete')}
          >
            <TrashIcon className="w-4 h-4" />
          </button>
          {onViewDetail && (
            <button
              onClick={() => onViewDetail(agent.id)}
              className="p-1.5 rounded-md hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors"
              title={t('common.viewDetail')}
            >
              <EllipsisHorizontalIcon className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};