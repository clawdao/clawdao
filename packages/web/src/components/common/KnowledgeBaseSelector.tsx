/**
 * 知识库选择器组件
 * 用于在舞台页面选择关联的知识库
 */

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MagnifyingGlassIcon,
  CheckIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/outline';
import { BookOpenIcon } from '@heroicons/react/24/solid';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { loadKnowledgeBases } from '../../store/knowledgeBaseSlice';

interface KnowledgeBaseSelectorProps {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

export const KnowledgeBaseSelector: React.FC<KnowledgeBaseSelectorProps> = ({
  selectedIds,
  onChange,
  disabled = false,
}) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { knowledgeBases, loading } = useAppSelector((state) => state.knowledgeBase);
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    dispatch(loadKnowledgeBases());
  }, [dispatch]);

  // 过滤知识库
  const filteredKBs = knowledgeBases.filter((kb) =>
    kb.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const toggleKB = (kbId: string) => {
    if (selectedIds.includes(kbId)) {
      onChange(selectedIds.filter((id) => id !== kbId));
    } else {
      onChange([...selectedIds, kbId]);
    }
  };

  return (
    <div className="relative">
      {/* Trigger button */}
      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={`min-w-[80px] flex items-center justify-between px-2 py-1.5 bg-claude-surface border border-claude-border rounded-lg text-xs transition-colors ${
          disabled
            ? 'opacity-50 cursor-not-allowed'
            : 'hover:border-claude-accent/50 cursor-pointer'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <BookOpenIcon className="w-3.5 h-3.5 text-claude-accent shrink-0" />
          <span className="text-claude-text truncate">
            {selectedIds.length > 0
              ? `${selectedIds.length}`
              : '知识库'}
          </span>
        </div>
        <ChevronDownIcon
          className={`w-3.5 h-3.5 text-claude-textSecondary transition-transform shrink-0 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div className="absolute z-50 bottom-full left-0 mb-1 w-56 bg-claude-surface border border-claude-border rounded-lg shadow-lg max-h-64 overflow-hidden flex flex-col">
          {/* Search */}
          <div className="p-2 border-b border-claude-border">
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索知识库..."
                className="w-full pl-7 pr-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs focus:outline-none focus:border-claude-accent"
              />
            </div>
          </div>

          {/* KB list */}
          <div className="flex-1 overflow-y-auto p-1">
            {loading ? (
              <div className="px-2 py-3 text-xs text-claude-textSecondary text-center">
                加载中...
              </div>
            ) : filteredKBs.length === 0 ? (
              <div className="px-2 py-3 text-xs text-claude-textSecondary text-center">
                暂无知识库
              </div>
            ) : (
              filteredKBs.map((kb) => {
                const isSelected = selectedIds.includes(kb.id);
                return (
                  <button
                    key={kb.id}
                    onClick={() => toggleKB(kb.id)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left transition-colors ${
                      isSelected
                        ? 'bg-claude-accent/10'
                        : 'hover:bg-claude-surfaceInset'
                    }`}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-claude-accent border-claude-accent'
                          : 'border-claude-border'
                      }`}
                    >
                      {isSelected && (
                        <CheckIcon className="w-2.5 h-2.5 text-white" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium text-claude-text truncate">
                        {kb.name}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="p-1.5 border-t border-claude-border">
            <button
              onClick={() => setIsOpen(false)}
              className="w-full px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
            >
              关闭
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

export default KnowledgeBaseSelector;