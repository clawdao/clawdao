import React, { lazy, Suspense } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { OrgChart } from './org-chart';
import { OrgWizard } from './org-wizard';
import { useAppSelector } from '../store/hooks';
import { selectCurrentOrg } from '../store/slices/org.slice';

const OrgEditorCanvas = lazy(() =>
  import('../features/org-editor/components/OrgEditorCanvas').then((m) => ({
    default: m.OrgEditorCanvas,
  })),
);

export const OrgManagerPanel: React.FC = () => {
  const currentOrg = useAppSelector(selectCurrentOrg);
  const [showWizard, setShowWizard] = React.useState(false);
  const [showCanvas, setShowCanvas] = React.useState(false);

  return (
    <div className="h-full flex flex-col bg-claude-bg">
      <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border bg-claude-surface">
        <h2 className="text-base font-semibold text-claude-text">组织管理</h2>
        <div className="flex items-center gap-2">
          {currentOrg && (
            <button
              onClick={() => setShowCanvas(!showCanvas)}
              className="text-xs bg-claude-surfaceInset border border-claude-border rounded px-3 py-1.5 text-claude-textSecondary hover:text-claude-text transition-colors"
            >
              {showCanvas ? '静态架构' : '交互画布'}
            </button>
          )}
          <button
            onClick={() => setShowWizard(true)}
            className="bg-claude-accent text-white rounded px-3 py-1.5 text-xs hover:opacity-90 transition-opacity"
          >
            {currentOrg ? '编辑组织' : '创建组织'}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        {showWizard || !currentOrg ? (
          <OrgWizard
            existing={currentOrg}
            onComplete={() => setShowWizard(false)}
          />
        ) : showCanvas ? (
          <div className="h-[600px] border border-claude-border rounded-lg overflow-hidden">
            <ReactFlowProvider>
              <Suspense fallback={<div className="flex items-center justify-center h-full text-claude-textSecondary">加载画布中...</div>}>
                <OrgEditorCanvas />
              </Suspense>
            </ReactFlowProvider>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Org Info Header */}
            <div className="bg-claude-surface border border-claude-border rounded-lg p-4">
              <div className="flex items-center gap-4">
                {currentOrg.logoUrl ? (
                  <img
                    src={currentOrg.logoUrl}
                    alt={currentOrg.name}
                    className="w-16 h-16 rounded-lg object-cover"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-lg bg-claude-accent/10 flex items-center justify-center text-2xl font-bold text-claude-accent">
                    {currentOrg.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 className="text-lg font-semibold text-claude-text">
                    {currentOrg.name}
                  </h3>
                  {currentOrg.description && (
                    <p className="text-sm text-claude-textSecondary mt-1">
                      {currentOrg.description}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Org Chart */}
            <div>
              <h3 className="text-sm font-semibold text-claude-text mb-3">
                组织架构
              </h3>
              <OrgChart />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
