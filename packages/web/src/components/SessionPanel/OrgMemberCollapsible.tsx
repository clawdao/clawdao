/**
 * components/SessionPanel/OrgMemberCollapsible.tsx — v1.0.27
 *
 * SessionPanel 侧边栏底部的「当前组织成员」折叠区。默认折叠（不抢视觉），
 * 展开后显示当前 org 的员工列表（来自 employeeSlice.items + orgSlice.currentOrg）。
 *
 * 操作：
 *   - 点击员工 = 切换到该员工的会话（通过 ensureDefaultSession 走 reducer）
 *   - 拖拽员工卡到 chat input = 邀请该员工加入当前会话（multi-agent 协作流）
 *   - 折叠状态持久化到 localStorage（'clawdao.session.orgMembersCollapsed'）
 *
 * @see /tmp/clawdao-designs/v1027-input-actions-design.html §4.7
 */
import React, { useEffect, useState, useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectAllEmployees, fetchEmployees } from '../../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations, setCurrentOrg } from '../../store/slices/org.slice';
import { switchActiveSession } from '../../store/sessionSlice';

const STORAGE_KEY = 'clawdao.session.orgMembersCollapsed';

export interface OrgMemberCollapsibleProps {
  /** 拖拽是用 HTML5 DnD 共享 MIME type — SessionPanel 的 chat input 外层 div
   * 通过 onDragOver/onDrop 接住（不依赖这个 prop 回调）。保留 prop 仅为未来扩展。 */
  onDropToChatInput?: (employeeId: string) => void;
}

export const OrgMemberCollapsible: React.FC<OrgMemberCollapsibleProps> = () => {
  const dispatch = useAppDispatch();
  const employees = useAppSelector(selectAllEmployees);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem(STORAGE_KEY) !== 'false'; // 默认折叠
  });

  // ⭐⭐ v1.0.34 / plan 092 W2 —— 展开时**重拉一次**员工列表。
  //
  // ⚠️ 老行为：`employees.length === 0` 才拉 ⇒ 列表一旦非空就**再也不刷新**
  //   ⇒ CEO 在对话里建的员工（走的是裸 invoke，绕过了 redux thunk）
  //   **永远不出现**在这个计数与列表里（真机 2026-11-05）。
  //
  // ⚠️ 依赖里**不许**放 `employees.length` ⇒ 否则 fetch → items 变 → 依赖变
  //   → 再 fetch ⇒ 无限循环。
  useEffect(() => {
    if (!currentOrg) {
      if (organizations.length > 0) {
        dispatch(setCurrentOrg(organizations[0]));
      }
      return;
    }
    if (collapsed) return; // 折叠着不拉（省一次 IPC）
    void dispatch(fetchEmployees(currentOrg.id));
  }, [dispatch, currentOrg, organizations, collapsed]);

  useEffect(() => {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, String(collapsed));
  }, [collapsed]);

  const handleEmployeeClick = useCallback(
    (employeeId: string) => {
      // 简化：切到该 employee 的最新 session（如果有）；否则 host 应该显示创建提示
      const emp = employees.find((e) => e.id === employeeId);
      const sessionId = (emp as any)?.activeSessionId;
      if (sessionId) {
        dispatch(switchActiveSession(sessionId));
      }
    },
    [dispatch, employees],
  );

  const handleDragStart = useCallback((e: React.DragEvent<HTMLDivElement>, employeeId: string) => {
    e.dataTransfer.setData('application/x-clawdao-employee', employeeId);
    e.dataTransfer.effectAllowed = 'copy';
  }, []);

  const toggle = useCallback(() => setCollapsed((c) => !c), []);

  if (!currentOrg) return null;

  // 2026-10-13 — 这个区块被提到侧栏**固定底栏**（宿主 flex 列的
  // `shrink-0` 兄弟节点），不再随会话列表滚走 ⇒ 折叠按钮永远可见。
  // 自身只负责内容：
  //   - 顶部边框 / 底色交给宿主（与其它 sticky 栏一致，见 index.tsx）
  //   - 展开后成员列表限高 + 自身滚动，避免员工多时把底栏顶到屏幕外
  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
          collapsed
            ? 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
            : 'bg-claude-accent/10 text-claude-accent'
        }`}
        title={collapsed ? '展开当前组织成员' : '折叠'}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h2M13 9h2M9 13h2M13 13h2M9 17h2M13 17h2" />
        </svg>
        <span className="flex-1 text-left truncate">{currentOrg.name}</span>
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded-full ${
            collapsed
              ? 'bg-claude-surfaceInset text-claude-textTertiary'
              : 'bg-claude-accent text-white'
          }`}
        >
          {employees.length}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={`transition-transform ${collapsed ? '' : 'rotate-180'}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {!collapsed && (
        <>
          {/* 只让成员列表自己滚；底部提示固定在底栏内，不会被滚走 */}
          <div
            className="mt-1.5 max-h-[38vh] overflow-y-auto overscroll-contain space-y-0.5 pr-0.5"
            data-testid="org-member-list"
          >
            {employees.length === 0 ? (
              <div className="px-2 py-2 text-[11px] text-claude-textTertiary text-center">
                暂无员工
              </div>
            ) : (
              employees.map((emp: any) => (
                <div
                  key={emp.id}
                  draggable
                  onDragStart={(e) => handleDragStart(e, emp.id)}
                  onClick={() => handleEmployeeClick(emp.id)}
                  className="flex items-center gap-1.5 px-1.5 py-1 rounded-md cursor-pointer hover:bg-claude-surfaceInset transition-colors"
                  title={`点击切到 ${emp.name} · 拖到对话框 = 邀请加入`}
                >
                  <div
                    className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[10px] font-semibold shrink-0"
                    style={{ background: emp.avatarColor ?? 'var(--accent, #c97b3f)' }}
                  >
                    {emp.name?.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[11px] font-medium text-claude-text truncate">
                      {emp.name}
                    </div>
                    <div className="text-[10px] text-claude-textTertiary truncate">
                      {emp.title || emp.role || '员工'}
                    </div>
                  </div>
                  {emp.isDirector && (
                    <span className="text-[9px] font-semibold text-claude-accent">CEO</span>
                  )}
                </div>
              ))
            )}
          </div>
          <div className="mt-1 text-[10px] text-claude-textTertiary px-1.5">
            💡 拖员工到对话框 = 邀请加入
          </div>
        </>
      )}
    </div>
  );
};

export default OrgMemberCollapsible;
