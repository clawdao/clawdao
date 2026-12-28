import React, { useMemo } from 'react';
import { useAppSelector, useAppDispatch } from '../store/hooks';
import {
  selectAllEmployees,
  deleteEmployee,
} from '../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations } from '../store/slices/org.slice';
import { CharacterSettingsModal } from '../stage/components/CharacterSettingsModal';
import { AgentGrid } from '../features/agent-manager/components/AgentGrid';
import { employeeToAgentCardView } from '../features/agent-manager/types';
import type { AgentPreset } from '@clawdao/shared-types';

export const EmployeeManagerPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [editingEmployeeId, setEditingEmployeeId] = React.useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = React.useState<string | null>(null);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const employees = useAppSelector(selectAllEmployees);

  const agents = useMemo(() => employees.map(employeeToAgentCardView), [employees]);

  const handleEdit = (id: string) => {
    setEditingEmployeeId(id);
  };

  const handleDelete = (id: string) => {
    setDeleteConfirmId(id);
  };

  const confirmDelete = () => {
    if (deleteConfirmId) {
      void dispatch(deleteEmployee(deleteConfirmId));
      setDeleteConfirmId(null);
    }
  };

  const handleUsePreset = (_preset: AgentPreset) => {
    setShowCreateModal(true);
  };

  const orgId = currentOrg?.id || organizations[0]?.id;

  return (
    <div className="h-full flex flex-col bg-claude-bg">
      <AgentGrid
        agents={agents}
        loading={false}
        onCreate={() => setShowCreateModal(true)}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onUsePreset={handleUsePreset}
        hideMonitorButton
      />

      {/* 创建员工弹窗 */}
      {showCreateModal && (
        <CharacterSettingsModal
          mode="create"
          orgId={orgId}
          onClose={() => setShowCreateModal(false)}
        />
      )}

      {/* 编辑员工弹窗 */}
      {editingEmployeeId && (
        <CharacterSettingsModal
          mode="edit"
          employeeId={editingEmployeeId}
          orgId={orgId}
          onClose={() => setEditingEmployeeId(null)}
        />
      )}

      {/* 删除确认弹窗 */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setDeleteConfirmId(null)}
          />
          <div className="relative bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full">
            <h3 className="text-lg font-semibold text-claude-text mb-2">确认删除</h3>
            <p className="text-sm text-claude-textSecondary mb-6">
              确定要删除该员工吗？此操作不可恢复。
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setDeleteConfirmId(null)}
                className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
              >
                取消
              </button>
              <button
                onClick={confirmDelete}
                className="px-4 py-2 bg-red-500 text-white rounded-lg text-sm hover:bg-red-600 transition-colors"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
