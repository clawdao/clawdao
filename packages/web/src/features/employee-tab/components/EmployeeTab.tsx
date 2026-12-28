import React, { useState, lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { UsersIcon, Squares2X2Icon, DocumentDuplicateIcon } from '@heroicons/react/24/solid';
import { ChartBarIcon, QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { ReactFlowProvider } from '@xyflow/react';
import { useSelector } from 'react-redux';
import { RuntimeMonitor } from '../../role-settings';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../contextMenu/usePageContextMenu';
import { writeClipboard } from '../../contextMenu/editOps';
import { HelpDrawer } from './HelpDrawer';
// ⭐ v1.0.37 / plan 147 —— 「有问题需要回答」的三级提示（员工 Tab 这一级）。
import { PendingQuestionBadge } from '../../../components/common/PendingQuestionBadge';
import {
  indexPendingQuestions,
  type PendingQuestion,
  type RootStateLike,
} from '../../../store/slices/askQuestion.slice';
import type { RootState } from '../../../store';
import type { Employee } from '@clawdao/shared-types';

const EmployeeManager = lazy(() =>
  import('../../../employees/EmployeeManager').then((m) => ({ default: m.EmployeeManagerPanel })),
);
const EmployeeTemplatePanel = lazy(() =>
  import('./EmployeeTemplatePanel').then((m) => ({ default: m.EmployeeTemplatePanel })),
);
const OrgEditorCanvas = lazy(() => import('../../org-editor/components/OrgEditorCanvas'));

type EmployeeTabView = 'employees' | 'templates' | 'org-chart' | 'monitor';

const tabs: Array<{ key: EmployeeTabView; label: string; icon: typeof UsersIcon }> = [
  { key: 'employees', label: '员工列表', icon: UsersIcon },
  { key: 'org-chart', label: '组织画布', icon: Squares2X2Icon },
  { key: 'templates', label: '员工模板', icon: DocumentDuplicateIcon },
  { key: 'monitor', label: '运行监控', icon: ChartBarIcon },
];

const PanelLoadingFallback: React.FC<{ label: string }> = ({ label }) => (
  <div className="h-full flex items-center justify-center text-claude-textSecondary">
    <div className="text-center">
      <div className="animate-spin text-2xl mb-2">⏳</div>
      <p className="text-sm">{label}</p>
    </div>
  </div>
);

/** 稳定空数组（`?? []` 每次新建引用 ⇒ `useSelector` 会一直认为变了）。 */
const EMPTY_PENDING: PendingQuestion[] = [];
const EMPTY_EMPLOYEES: Employee[] = [];

export const EmployeeTab: React.FC = () => {
  const [activeSubView, setActiveSubView] = useState<EmployeeTabView>('employees');
  const [collapsed, setCollapsed] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  // ⭐ v1.0.37 / plan 147 —— 「有问题需要回答」的第一级提示（员工 Tab）。
  //
  // 判据：**待答问题的员工 = 员工卡片的 id**（`pending.employeeId`；
  // 清单里没带 employeeId 时从 `sessionKey` 反解 ⇒ 同一份真值）。
  const pending = useSelector((state: RootStateLike) => state.askQuestion?.pending ?? EMPTY_PENDING);
  const employees = useSelector(
    (state: RootState) => (state.employee?.items ?? EMPTY_EMPLOYEES) as Employee[],
  );
  const pendingEmployeeCount = useMemo(() => {
    const index = indexPendingQuestions(pending);
    const cardIds = new Set(employees.map((e) => e.id));
    let total = 0;
    for (const [employeeId, count] of index.byEmployeeId) {
      // 员工列表还没加载出来时不按卡片过滤（否则徽标会凭空消失）
      if (cardIds.size === 0 || cardIds.has(employeeId)) total += count;
    }
    return total;
  }, [pending, employees]);

  // 监听从舞台跳转过来的事件（点击"组织编排"按钮）
  useEffect(() => {
    const targetSubView = sessionStorage.getItem('targetEmployeeSubView') as EmployeeTabView | null;
    if (targetSubView && tabs.some(t => t.key === targetSubView)) {
      setActiveSubView(targetSubView);
      sessionStorage.removeItem('targetEmployeeSubView');
    }
  }, []);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'employees',
    items: [
      {
        id: 'employees.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  return (
    <div ref={rootRef} className="h-full flex">
      {/* Left Sidebar */}
      <div
        className={`${collapsed ? 'w-14' : 'w-56'} border-r border-claude-border bg-claude-surface flex flex-col transition-all duration-200`}
      >
        <div className="flex items-center justify-between px-3 py-3 border-b border-claude-border">
          {!collapsed && <span className="text-sm font-semibold text-claude-text">员工管理</span>}
          <div className="flex items-center gap-1">
            <button
              onClick={() => setShowHelp(true)}
              className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
              title="使用帮助"
            >
              <QuestionMarkCircleIcon className="w-4 h-4" />
            </button>
            <button
              onClick={() => setCollapsed(!collapsed)}
              className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
              title={collapsed ? '展开' : '折叠'}
            >
              {collapsed ? <ChevronRightIcon className="w-4 h-4" /> : <ChevronLeftIcon className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto py-2">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeSubView === tab.key;
            // ⭐ v1.0.37 / plan 147 —— 「员工列表」这一级挂「有问题需要回答」徽标
            //   （其余 subview 不涉及员工 ⇒ 不挂）。
            const badgeCount = tab.key === 'employees' ? pendingEmployeeCount : 0;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveSubView(tab.key)}
                className={`w-full text-left px-3 py-2.5 text-sm font-medium transition-colors flex items-center gap-3 ${
                  isActive
                    ? 'bg-claude-accent/10 text-claude-accent border-r-2 border-claude-accent'
                    : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
                }`}
                title={tab.label}
              >
                <Icon className="w-5 h-5 shrink-0" />
                {!collapsed && <span>{tab.label}</span>}
                {/*
                  ⭐⭐⭐ plan 147 —— 这一级**只能**用紧凑角标。
                  ⚠️ 真机视觉验收（2026-11-24）：带文案的胶囊（「有问题需要回答 ②」）
                    放在 `w-56`（224px）的导航里 ⇒ 把「员工列表」挤成**两行**
                    ⇒ nav 布局爆掉 ⇒ 改用 compact 角标。
                  ⇒ 「有问题需要回答」这句**文案不丢**：它在
                    ① 标签的 title / aria-label（悬停可见）
                    ② Tab 内容区顶部的**独立 Tip 条**（一眼可见）。
                */}
                <PendingQuestionBadge
                  count={badgeCount}
                  compact
                  testId="employee-tab-pending-badge"
                />
              </button>
            );
          })}
        </nav>
      </div>

      {/* Right Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* ⭐⭐⭐ v1.0.37 / plan 147 —— 「有问题需要回答」的**独立 Tip 条**。
         *
         * ⭐ 为什么不在导航按钮里放带文案的胶囊？
         *   真机视觉验收（2026-11-24）：`w-56`（224px）的导航塞不下
         *   「有问题需要回答 ②」（~105px）⇒ 把「员工列表」挤成两行 ⇒ 布局爆掉。
         *   ⇒ 导航只放**紧凑数字角标**；**文案**在这里（一眼可见）。
         */}
        {pendingEmployeeCount > 0 && (
          <div
            className="flex items-center gap-2 border-b border-claude-border bg-red-500/10 px-4 py-2 text-xs text-claude-text"
            data-testid="employee-tab-pending-tip"
            role="status"
          >
            <PendingQuestionBadge
              count={pendingEmployeeCount}
              testId="employee-tab-pending-tip-badge"
            />
            <span className="text-claude-textSecondary">
              有员工在等你拍板 · 在「应用」分组里按会话标题可逐级找到
            </span>
          </div>
        )}
        <div className="flex-1 overflow-auto">
          <Suspense fallback={<PanelLoadingFallback label="加载中..." />}>
            {activeSubView === 'employees' && <EmployeeManager />}
            {activeSubView === 'templates' && <EmployeeTemplatePanel />}
            {activeSubView === 'org-chart' && (
              <ReactFlowProvider>
                <OrgEditorCanvas />
              </ReactFlowProvider>
            )}
            {activeSubView === 'monitor' && <RuntimeMonitor embedded />}
          </Suspense>
        </div>
      </div>

      {/* 帮助抽屉 */}
      <HelpDrawer
        page={activeSubView}
        isOpen={showHelp}
        onClose={() => setShowHelp(false)}
      />
    </div>
  );
};

export default EmployeeTab;
