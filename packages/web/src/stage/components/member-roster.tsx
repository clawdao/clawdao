import React, { useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { spotlightSet } from '../../store/slices/stage.slice';
import { selectEmployeesByOrg } from '../../store/slices/employee.slice';
import { selectCurrentOrg } from '../../store/slices/org.slice';

interface MemberRosterProps {
  onSelect?: (employeeId: string) => void;
}

export const MemberRoster: React.FC<MemberRosterProps> = ({ onSelect }) => {
  const dispatch = useAppDispatch();
  const currentOrg = useAppSelector(selectCurrentOrg);
  const employees = useAppSelector(
    currentOrg ? selectEmployeesByOrg(currentOrg.id) : () => []
  );

  const handleClick = useCallback(
    (id: string) => {
      dispatch(spotlightSet(id));
      onSelect?.(id);
    },
    [dispatch, onSelect]
  );

  return (
    <div className="space-y-1">
      {employees.length === 0 ? (
        <div className="text-center py-8 text-claude-textSecondary text-sm">
          暂无成员，请先在成员面板添加
        </div>
      ) : (
        employees.map((emp) => (
          <button
            key={emp.id}
            onClick={() => handleClick(emp.id)}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-claude-surfaceInset transition-colors text-left"
          >
            <div className="relative">
              <div className="w-9 h-9 rounded-full bg-claude-accent/10 flex items-center justify-center text-sm font-medium text-claude-accent">
                {emp.name.charAt(0).toUpperCase()}
              </div>
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-claude-surface ${
                  emp.status === 'working' || emp.status === 'ready'
                    ? 'bg-green-500'
                    : emp.status === 'idle'
                    ? 'bg-yellow-500'
                    : 'bg-gray-500'
                }`}
              />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-claude-text truncate">
                {emp.name}
              </div>
              <div className="text-xs text-claude-textSecondary truncate">
                {emp.title || emp.role}
              </div>
            </div>
          </button>
        ))
      )}
    </div>
  );
};
