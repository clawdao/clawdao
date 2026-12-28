/**
 * 组织切换器组件
 * 用于在舞台顶部切换当前组织
 */

import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  BuildingOfficeIcon,
  ChevronDownIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from '@heroicons/react/24/solid';
import type { RootState, AppDispatch } from '../../store';
import { fetchOrganizations, setCurrentOrg } from '../../store/slices/org.slice';
import type { Organization } from '@clawdao/shared-types';

interface OrgSwitcherProps {
  className?: string;
  compact?: boolean;
}

export const OrgSwitcher: React.FC<OrgSwitcherProps> = ({
  className = '',
  compact = false,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const organizations = useSelector((state: RootState) => state.org.organizations);
  const currentOrg = useSelector((state: RootState) => state.org.currentOrg);

  useEffect(() => {
    dispatch(fetchOrganizations());
  }, [dispatch]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Filter organizations by search
  const filteredOrgs = organizations.filter((org: Organization) =>
    org.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSelectOrg = (org: Organization) => {
    dispatch(setCurrentOrg(org));
    setIsOpen(false);
    setSearchQuery('');
  };

  if (compact) {
    // Compact mode - just show current org name with dropdown arrow
    return (
      <div className={`relative ${className}`} ref={dropdownRef}>
        <button
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-claude-surfaceInset transition-colors"
        >
          <BuildingOfficeIcon className="w-4 h-4 text-claude-accent" />
          <span className="text-sm text-claude-text max-w-[120px] truncate">
            {currentOrg?.name || '选择组织'}
          </span>
          <ChevronDownIcon className={`w-3 h-3 text-claude-textSecondary transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>

        {isOpen && (
          <div className="absolute top-full left-0 mt-1 w-56 bg-claude-surface border border-claude-border rounded-lg shadow-lg z-50 overflow-hidden">
            {/* Search */}
            <div className="p-2 border-b border-claude-border">
              <div className="relative">
                <MagnifyingGlassIcon className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-claude-textSecondary" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索组织..."
                  className="w-full pl-7 pr-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-xs focus:outline-none focus:border-claude-accent"
                  autoFocus
                />
              </div>
            </div>

            {/* Org list */}
            <div className="max-h-48 overflow-y-auto py-1">
              {filteredOrgs.length === 0 ? (
                <div className="px-3 py-2 text-xs text-claude-textSecondary text-center">
                  暂无组织
                </div>
              ) : (
                filteredOrgs.map((org: Organization) => (
                  <button
                    key={org.id}
                    onClick={() => handleSelectOrg(org)}
                    className={`w-full flex items-center gap-2 px-3 py-2 hover:bg-claude-surfaceInset transition-colors ${
                      currentOrg?.id === org.id ? 'bg-claude-accent/10' : ''
                    }`}
                  >
                    <BuildingOfficeIcon className="w-4 h-4 text-claude-accent shrink-0" />
                    <div className="flex-1 min-w-0 text-left">
                      <div className="text-sm text-claude-text truncate">{org.name}</div>
                      {org.description && (
                        <div className="text-xs text-claude-textSecondary truncate">{org.description}</div>
                      )}
                    </div>
                    {currentOrg?.id === org.id && (
                      <span className="w-2 h-2 rounded-full bg-claude-accent shrink-0" />
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Full mode
  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 px-3 py-2 bg-claude-surface border border-claude-border rounded-lg hover:border-claude-accent/50 transition-colors"
      >
        <BuildingOfficeIcon className="w-5 h-5 text-claude-accent" />
        <div className="text-left">
          <div className="text-xs text-claude-textSecondary">当前组织</div>
          <div className="text-sm text-claude-text font-medium">
            {currentOrg?.name || '请选择组织'}
          </div>
        </div>
        <ChevronDownIcon className={`w-4 h-4 text-claude-textSecondary ml-2 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute top-full left-0 right-0 mt-2 bg-claude-surface border border-claude-border rounded-lg shadow-lg z-50 overflow-hidden">
          {/* Search */}
          <div className="p-2 border-b border-claude-border">
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索组织..."
                className="w-full pl-8 pr-3 py-2 bg-claude-surfaceInset border border-claude-border rounded text-sm focus:outline-none focus:border-claude-accent"
                autoFocus
              />
            </div>
          </div>

          {/* Org list */}
          <div className="max-h-64 overflow-y-auto py-1">
            {filteredOrgs.length === 0 ? (
              <div className="px-3 py-4 text-sm text-claude-textSecondary text-center">
                暂无组织
              </div>
            ) : (
              filteredOrgs.map((org: Organization) => (
                <button
                  key={org.id}
                  onClick={() => handleSelectOrg(org)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 hover:bg-claude-surfaceInset transition-colors ${
                    currentOrg?.id === org.id ? 'bg-claude-accent/10' : ''
                  }`}
                >
                  <BuildingOfficeIcon className="w-5 h-5 text-claude-accent shrink-0" />
                  <div className="flex-1 min-w-0 text-left">
                    <div className="text-sm font-medium text-claude-text truncate">{org.name}</div>
                    {org.description && (
                      <div className="text-xs text-claude-textSecondary truncate">{org.description}</div>
                    )}
                  </div>
                  {currentOrg?.id === org.id && (
                    <span className="w-2 h-2 rounded-full bg-claude-accent shrink-0" />
                  )}
                </button>
              ))
            )}
          </div>

          {/* Create new org */}
          <div className="p-2 border-t border-claude-border">
            <button
              onClick={() => {
                // TODO: Open create org modal
                setIsOpen(false);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-claude-accent hover:bg-claude-accent/10 rounded-lg transition-colors"
            >
              <PlusIcon className="w-4 h-4" />
              创建新组织
            </button>
          </div>
        </div>
      )}

      {/* Click outside overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsOpen(false)}
        />
      )}
    </div>
  );
};

export default OrgSwitcher;