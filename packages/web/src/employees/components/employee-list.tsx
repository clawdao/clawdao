import React, { useState, useEffect, useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  fetchEmployees,
  deleteEmployee,
  selectAllEmployees,
} from '../../store/slices/employee.slice';
import { selectCurrentOrg } from '../../store/slices/org.slice';

export const EmployeeList: React.FC = () => {
  const dispatch = useAppDispatch();
  const employees = useAppSelector(selectAllEmployees);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  useEffect(() => {
    if (currentOrg) {
      dispatch(fetchEmployees(currentOrg.id));
    }
  }, [dispatch, currentOrg]);

  const handleDelete = useCallback(
    (id: string) => {
      dispatch(deleteEmployee(id));
      setDeleteConfirm(null);
    },
    [dispatch]
  );

  const filtered = employees.filter((emp) => {
    const matchesSearch =
      emp.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (emp.title || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchesRole = roleFilter === 'all' || emp.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  return (
    <div className="p-4 space-y-4">
      {/* Search + Filter */}
      <div className="flex gap-2">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="搜索员工..."
          className="flex-1 bg-claude-surfaceInset border border-claude-border rounded px-3 py-1.5 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
        />
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
        >
          <option value="all">全部角色</option>
          <option value="director">CEO</option>
          <option value="manager">经理</option>
          <option value="member">成员</option>
        </select>
      </div>

      {/* Employee Cards */}
      {filtered.length === 0 ? (
        <div className="text-center py-12 text-claude-textSecondary text-sm">
          {employees.length === 0
            ? '暂无员工，点击上方"添加员工"创建'
            : '没有匹配的员工'}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((emp) => (
            <div
              key={emp.id}
              className="bg-claude-surface border border-claude-border rounded-lg p-3 flex items-center gap-3"
            >
              <div className="w-10 h-10 rounded-full bg-claude-accent/10 flex items-center justify-center text-sm font-medium text-claude-accent shrink-0">
                {emp.name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-claude-text truncate">
                    {emp.name}
                  </span>
                  <span
                    className={`text-xs px-1.5 py-0.5 rounded-full ${
                      emp.status === 'working' || emp.status === 'ready'
                        ? 'bg-green-500/10 text-green-500'
                        : emp.status === 'idle'
                        ? 'bg-yellow-500/10 text-yellow-500'
                        : emp.status === 'error'
                        ? 'bg-red-500/10 text-red-500'
                        : 'bg-gray-500/10 text-gray-500'
                    }`}
                  >
                    {emp.status}
                  </span>
                </div>
                <div className="text-xs text-claude-textSecondary truncate">
                  {emp.title || emp.role}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  className="text-xs bg-claude-surfaceInset border border-claude-border rounded px-2 py-1 text-claude-textSecondary hover:text-claude-text transition-colors"
                  title="编辑"
                >
                  编辑
                </button>
                {deleteConfirm === emp.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleDelete(emp.id)}
                      className="text-xs bg-red-500 text-white rounded px-2 py-1"
                    >
                      确认
                    </button>
                    <button
                      onClick={() => setDeleteConfirm(null)}
                      className="text-xs bg-claude-surfaceInset border border-claude-border rounded px-2 py-1 text-claude-textSecondary"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setDeleteConfirm(emp.id)}
                    className="text-xs bg-claude-surfaceInset border border-claude-border rounded px-2 py-1 text-red-500 hover:bg-red-500/10 transition-colors"
                    title="删除"
                  >
                    删除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
