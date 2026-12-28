import React from 'react';
import { ArrowRightIcon } from '@heroicons/react/24/solid';
import { useAppSelector } from '../store/hooks';
import { selectAllEmployees } from '../store/slices/employee.slice';
import { selectCurrentOrg } from '../store/slices/org.slice';

interface OrgChartProps {
  onNavigateToEditor?: () => void;
}

export const OrgChart: React.FC<OrgChartProps> = ({ onNavigateToEditor }) => {
  const employees = useAppSelector(selectAllEmployees);
  const currentOrg = useAppSelector(selectCurrentOrg);

  const directors = employees.filter((e) => e.role === 'director');
  const managers = employees.filter((e) => e.role === 'manager');
  const members = employees.filter((e) => e.role === 'member');

  if (!currentOrg) {
    return (
      <div className="text-center py-8 text-claude-textSecondary text-sm">
        请先创建组织
      </div>
    );
  }

  if (employees.length === 0) {
    return (
      <div className="text-center py-8 text-claude-textSecondary text-sm">
        暂无员工，请先添加员工
      </div>
    );
  }

  const EmployeeNode: React.FC<{
    name: string;
    title?: string;
    status?: string;
  }> = ({ name, title, status }) => (
    <div className="bg-claude-surface border border-claude-border rounded-lg px-4 py-3 text-center min-w-[120px]">
      <div className="w-8 h-8 rounded-full bg-claude-accent/10 flex items-center justify-center text-xs font-medium text-claude-accent mx-auto mb-1">
        {name.charAt(0).toUpperCase()}
      </div>
      <div className="text-sm font-medium text-claude-text">{name}</div>
      {title && (
        <div className="text-xs text-claude-textSecondary mt-0.5">{title}</div>
      )}
      {status && (
        <div
          className={`text-xs mt-1 px-2 py-0.5 rounded-full inline-block ${
            status === 'working' || status === 'ready'
              ? 'bg-green-500/10 text-green-500'
              : 'bg-gray-500/10 text-gray-500'
          }`}
        >
          {status}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-8">
      {/* 顶部操作栏 */}
      <div className="flex items-center justify-end">
        {onNavigateToEditor && (
          <button
            onClick={onNavigateToEditor}
            className="flex items-center gap-1 px-3 py-1.5 text-sm text-claude-accent hover:bg-claude-accent/10 rounded-lg transition-colors"
          >
            新版画布
            <ArrowRightIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* CEO Row */}
      {directors.length > 0 && (
        <div className="flex justify-center">
          <div className="flex flex-col items-center gap-2">
            <EmployeeNode
              name={directors[0].name}
              title={directors[0].title}
              status={directors[0].status}
            />
            <div className="w-0.5 h-6 bg-claude-border" />
          </div>
        </div>
      )}

      {/* Manager Row */}
      {managers.length > 0 && (
        <>
          <div className="flex justify-center">
            <div className="w-full max-w-[60%]">
              <div className="flex items-center justify-center gap-4">
                {directors.length > 0 && (
                  <div className="flex-1 border-t border-claude-border" />
                )}
                {managers.map((mgr, i) => (
                  <React.Fragment key={mgr.id}>
                    <div className="flex flex-col items-center gap-2">
                      <EmployeeNode
                        name={mgr.name}
                        title={mgr.title}
                        status={mgr.status}
                      />
                      <div className="w-0.5 h-6 bg-claude-border" />
                    </div>
                    {i < managers.length - 1 && (
                      <div className="flex-1 border-t border-claude-border" />
                    )}
                  </React.Fragment>
                ))}
                {directors.length > 0 && (
                  <div className="flex-1 border-t border-claude-border" />
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Members Row */}
      {members.length > 0 && (
        <div className="flex justify-center">
          <div className="flex flex-wrap justify-center gap-4 max-w-[80%]">
            {members.map((m) => (
              <EmployeeNode
                key={m.id}
                name={m.name}
                title={m.title}
                status={m.status}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
