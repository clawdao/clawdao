/**
 * OrgSwitcher - 组织切换组件
 * 舞台顶部显示当前组织名称 + 切换按钮
 */

import React, { useState, useRef, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { BuildingOfficeIcon, ChevronDownIcon, MagnifyingGlassIcon } from '@heroicons/react/24/solid';
import { ChevronUpIcon } from '@heroicons/react/24/outline';
import type { RootState, AppDispatch } from '../../store';
import { setCurrentOrg } from '../../store/slices/org.slice';
import { selectAllEmployees } from '../../store/slices/employee.slice';
import type { Organization } from '@clawdao/shared-types';
import { CreateOrgModal } from '../../components/common/CreateOrgModal';
// UI 改版 v4 —— 把原右栏「成员」tab（员工列表）整块挂进「直播组织」弹窗。
// RightPanel 的 members 变体复用其全部 state/handler，逻辑不变。
import { RightPanel } from './right-panel';

/**
 * `default` —— 顶栏按钮样式（圆角带边框），原有调用点不变。
 * `drawer`  —— 会话列顶部的抽屉横条样式，照员工页 `OrgMemberCollapsible`：
 *              图标 + 组织名 + 数量徽标 + chevron，`w-full`、无边框、hover 变色。
 *              仅样式差异，弹窗内容与行为完全一致。
 */
export type OrgSwitcherVariant = 'default' | 'drawer';

export interface OrgSwitcherProps {
  variant?: OrgSwitcherVariant;
}

export const OrgSwitcher: React.FC<OrgSwitcherProps> = ({ variant = 'default' }) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const employees = useSelector(selectAllEmployees);
  const isDrawer = variant === 'drawer';
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const currentOrg = useSelector((state: RootState) => state.org.currentOrg);
  const organizations = useSelector((state: RootState) => state.org.organizations);
  const loading = useSelector((state: RootState) => state.org.loading);

  // 过滤组织
  const filteredOrgs = organizations.filter((org) =>
    org.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // 切换组织
  const handleSelectOrg = (org: Organization) => {
    dispatch(setCurrentOrg(org));
    setIsOpen(false);
    setSearchQuery('');
  };

  // 创建新组织成功回调
  const handleCreateSuccess = (orgId: string) => {
    // 创建成功后会自动通过 redux 设置 currentOrg，这里可以添加其他逻辑
    console.log('组织创建成功:', orgId);
  };

  if (!currentOrg && organizations.length === 0) {
    return (
      <>
        <button
          onClick={() => setShowCreateModal(true)}
          className={
            isDrawer
              ? 'w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors'
              : 'flex items-center gap-2 px-3 py-1.5 rounded-lg bg-claude-surface border border-claude-border hover:border-claude-accent/50 transition-colors'
          }
        >
          <BuildingOfficeIcon className={isDrawer ? 'w-3.5 h-3.5 text-claude-accent' : 'w-4 h-4 text-claude-accent'} />
          <span className={isDrawer ? 'flex-1 text-left text-xs' : 'text-sm font-medium text-claude-text'}>
            创建组织
          </span>
        </button>

        <CreateOrgModal
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          onSuccess={handleCreateSuccess}
        />
      </>
    );
  }

  return (
    <>
      <div className="relative w-full" ref={dropdownRef}>
        {/* Trigger Button —— default: 顶栏圆角按钮；drawer: 员工页抽屉横条样式 */}
        {isDrawer ? (
          <button
            onClick={() => setIsOpen(!isOpen)}
            className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
              isOpen
                ? 'bg-claude-accent/10 text-claude-accent'
                : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
            }`}
            title={isOpen ? '收起直播组织' : '展开直播组织'}
            data-testid="boss-org-drawer-trigger"
          >
            <BuildingOfficeIcon className="w-3.5 h-3.5 text-claude-accent shrink-0" />
            <span className="flex-1 text-left truncate">{currentOrg?.name || '选择组织'}</span>
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${
                isOpen
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textTertiary'
              }`}
            >
              {employees.length}
            </span>
            <ChevronDownIcon
              className={`w-3.5 h-3.5 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
            />
          </button>
        ) : (
          <button
            onClick={() => setIsOpen(!isOpen)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-claude-surface border border-claude-border hover:border-claude-accent/50 transition-colors"
          >
            <BuildingOfficeIcon className="w-4 h-4 text-claude-accent" />
            <span className="text-sm font-medium text-claude-text">
              {currentOrg?.name || '选择组织'}
            </span>
            {isOpen ? (
              <ChevronUpIcon className="w-4 h-4 text-claude-textSecondary" />
            ) : (
              <ChevronDownIcon className="w-4 h-4 text-claude-textSecondary" />
            )}
          </button>
        )}

        {/* Dropdown —— drawer 在顶部，向下展开；default 保持原 top-full right-0 */}
        {isOpen && (
          <div
            className={`absolute top-full mt-1 bg-claude-surface border border-claude-border rounded-lg shadow-lg z-50 ${
              isDrawer ? 'left-0 w-80 max-w-[calc(100vw-2rem)]' : 'right-0 w-80'
            }`}
          >
            {/* Search */}
            <div className="p-2 border-b border-claude-border">
              <div className="relative">
                <MagnifyingGlassIcon className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索组织..."
                  className="w-full pl-8 pr-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-sm focus:outline-none focus:border-claude-accent"
                  autoFocus
                />
              </div>
            </div>

            {/* Org List */}
            <div className="max-h-64 overflow-y-auto py-1">
              {loading ? (
                <div className="px-3 py-2 text-sm text-claude-textSecondary text-center">
                  加载中...
                </div>
              ) : filteredOrgs.length === 0 ? (
                <div className="px-3 py-2 text-sm text-claude-textSecondary text-center">
                  {organizations.length === 0 ? '暂无组织' : '没有找到匹配的组织'}
                </div>
              ) : (
                filteredOrgs.map((org) => (
                  <button
                    key={org.id}
                    onClick={() => handleSelectOrg(org)}
                    className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-claude-surfaceInset transition-colors ${
                      currentOrg?.id === org.id ? 'bg-claude-accent/5' : ''
                    }`}
                  >
                    <div className="w-8 h-8 rounded bg-claude-accent/10 flex items-center justify-center">
                      <BuildingOfficeIcon className="w-4 h-4 text-claude-accent" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-claude-text truncate">
                        {org.name}
                     </div>
                      {org.description && (
                        <div className="text-xs text-claude-textSecondary truncate">
                          {org.description}
                        </div>
                      )}
                    </div>
                    {currentOrg?.id === org.id && (
                      <span className="w-2 h-2 rounded-full bg-claude-accent shrink-0" />
                    )}
                  </button>
                ))
              )}
            </div>

            {/* UI 改版 v4 —— 员工列表（原右栏「成员」tab 整块），按钮/操作不变 */}
            <div className="border-t border-claude-border max-h-72 overflow-y-auto p-2">
              <RightPanel variant="members" />
            </div>

            {/* Create New / 组织编排 */}
            <div className="p-2 border-t border-claude-border">
              <button
                onClick={() => {
                  setIsOpen(false);
                  // 通过自定义事件通知 App.tsx 跳转到员工 Tab 并展开组织画布
                  window.dispatchEvent(new CustomEvent('navigate-to-employees', {
                    detail: { subView: 'org-chart' }
                  }));
                }}
                className="w-full flex items-center justify-center gap-1 px-3 py-1.5 text-sm text-claude-accent hover:bg-claude-accent/5 rounded transition-colors"
              >
                <span className="text-base">↗</span>
                <span>组织编排</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Create Org Modal */}
      <CreateOrgModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onSuccess={handleCreateSuccess}
      />
    </>
  );
};

export default OrgSwitcher;