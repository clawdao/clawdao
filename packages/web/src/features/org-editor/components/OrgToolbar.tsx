import React from 'react';
import { useTranslation } from 'react-i18next';
import { PlusIcon, Squares2X2Icon, LockClosedIcon, LockOpenIcon } from '@heroicons/react/24/solid';
import type { EdgeType } from '../types';
import { EDGE_TYPES } from '../constants';

interface OrgToolbarProps {
  onAddNode: () => void;
  onAutoLayout: () => void;
  isLayoutLocked: boolean;
  onToggleLayoutLock: () => void;
  selectedEdgeType: EdgeType;
  onEdgeTypeChange: (type: EdgeType) => void;
}

export const OrgToolbar: React.FC<OrgToolbarProps> = ({
  onAddNode,
  onAutoLayout,
  isLayoutLocked,
  onToggleLayoutLock,
  selectedEdgeType,
  onEdgeTypeChange,
}) => {
  const { t } = useTranslation();

  return (
    <div className="absolute top-4 left-4 z-10 flex flex-col gap-2">
      {/* 节点操作 + 连线操作 — 横着排列 */}
      <div className="flex items-center gap-2">
        <div className="bg-white rounded-xl shadow-lg border border-claude-border p-2">
          <button
            onClick={onAddNode}
            className="w-10 h-10 rounded-lg bg-claude-accent text-white flex items-center justify-center hover:bg-claude-accentHover transition-colors"
            title={t('orgEditor.addNode')}
          >
            <PlusIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="bg-white rounded-xl shadow-lg border border-claude-border p-2 flex items-center gap-1">
          <button
            onClick={onAutoLayout}
            className="w-10 h-10 rounded-lg bg-claude-surfaceInset text-claude-text flex items-center justify-center hover:bg-claude-surfaceMuted transition-colors"
            title={t('orgEditor.autoLayout')}
          >
            <Squares2X2Icon className="w-5 h-5" />
          </button>

          <button
            onClick={onToggleLayoutLock}
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors ${
              isLayoutLocked
                ? 'bg-amber-50 text-amber-600'
                : 'bg-claude-surfaceInset text-claude-text hover:bg-claude-surfaceMuted'
            }`}
            title={isLayoutLocked ? t('orgEditor.unlockLayout') : t('orgEditor.lockLayout')}
          >
            {isLayoutLocked ? <LockOpenIcon className="w-5 h-5" /> : <LockClosedIcon className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* 连线类型选择 — 横着排列 */}
      <div className="bg-white rounded-xl shadow-lg border border-claude-border p-2">
        <div className="text-xs text-claude-textSecondary px-2 mb-2">{t('orgEditor.edgeType')}</div>
        <div className="flex items-center gap-1">
          {EDGE_TYPES.map((edgeType) => (
            <button
              key={edgeType.type}
              onClick={() => onEdgeTypeChange(edgeType.type)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-2 ${
                selectedEdgeType === edgeType.type
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'text-claude-text hover:bg-claude-surfaceInset'
              }`}
            >
              <span
                className={`w-3 h-0.5 ${edgeType.style === 'dashed' ? 'border-t-2 border-dashed' : 'bg-current'}`}
                style={{ color: edgeType.color }}
              />
              {edgeType.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};