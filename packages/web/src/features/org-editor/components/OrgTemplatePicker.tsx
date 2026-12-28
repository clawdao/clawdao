import React, { useMemo, useState } from 'react';
import type { OrgTemplate } from '@clawdao/shared-types';
import { orgTemplates } from '../data/orgTemplates';

interface OrgTemplatePickerProps {
  templates?: OrgTemplate[];
  onApply: (template: OrgTemplate) => void;
  onClose: () => void;
  isOpen: boolean;
}

export const OrgTemplatePicker: React.FC<OrgTemplatePickerProps> = ({
  templates = orgTemplates,
  onApply,
  onClose,
  isOpen,
}) => {
  const [selectedId, setSelectedId] = useState<string>(templates[0]?.id ?? '');
  const selected = useMemo(
    () => templates.find((t) => t.id === selectedId) ?? templates[0],
    [templates, selectedId],
  );

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
      <div className="bg-white rounded-2xl shadow-2xl w-[min(900px,90vw)] max-h-[80vh] overflow-hidden flex">
        <aside className="w-64 border-r border-claude-border bg-claude-surfaceInset/40 overflow-auto">
          <div className="px-4 py-3 border-b border-claude-border">
            <h3 className="text-sm font-semibold text-claude-text">组织模板</h3>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              一键复用预置组织结构
            </p>
          </div>
          <ul className="py-2">
            {templates.map((tpl) => (
              <li key={tpl.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(tpl.id)}
                  className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-colors ${
                    selectedId === tpl.id
                      ? 'bg-claude-accent/10 text-claude-accent'
                      : 'text-claude-text hover:bg-claude-surfaceInset'
                  }`}
                >
                  <span className="text-xl leading-none">{tpl.icon ?? '🏢'}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{tpl.name}</span>
                    <span className="block text-xs text-claude-textSecondary truncate">
                      {tpl.presetNodes.length} 角色 · {tpl.presetEdges.length} 连线
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <section className="flex-1 flex flex-col">
          <header className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
            <div>
              <h2 className="text-base font-semibold text-claude-text">
                {selected?.name ?? '选择模板'}
              </h2>
              {selected?.description && (
                <p className="text-xs text-claude-textSecondary mt-0.5">
                  {selected.description}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-sm text-claude-textSecondary hover:text-claude-text"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!selected}
                onClick={() => selected && onApply(selected)}
                className="px-4 py-1.5 text-sm font-medium bg-claude-accent text-white rounded-lg hover:bg-claude-accentHover disabled:opacity-50"
              >
                应用到画布
              </button>
            </div>
          </header>

          <div className="flex-1 overflow-auto p-5">
            {selected ? (
              <div className="space-y-5">
                <div>
                  <h4 className="text-xs uppercase tracking-wide text-claude-textSecondary mb-2">
                    角色 ({selected.presetNodes.length})
                  </h4>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {selected.presetNodes.map((node, idx) => (
                      <div
                        key={idx}
                        className="border border-claude-border rounded-xl p-3 bg-white"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-lg"
                            style={{
                              backgroundColor: `${node.color ?? '#3B82F6'}15`,
                            }}
                          >
                            {node.icon ?? '👤'}
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-claude-text truncate">
                              {node.name ?? node.roleTitle}
                            </div>
                            <div className="text-[11px] text-claude-textSecondary truncate">
                              {node.department} · L{node.level}
                            </div>
                          </div>
                        </div>
                        {node.roleGoal && (
                          <p className="mt-2 text-xs text-claude-textSecondary line-clamp-2">
                            {node.roleGoal}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs uppercase tracking-wide text-claude-textSecondary mb-2">
                    连线关系 ({selected.presetEdges.length})
                  </h4>
                  <ul className="text-xs text-claude-text space-y-1.5">
                    {selected.presetEdges.map((edge, idx) => {
                      const source = selected.presetNodes[edge.sourceIndex];
                      const target = selected.presetNodes[edge.targetIndex];
                      return (
                        <li
                          key={idx}
                          className="flex items-center gap-2 px-3 py-1.5 bg-claude-surfaceInset/60 rounded-lg"
                        >
                          <span className="font-medium">
                            {source?.name ?? source?.roleTitle}
                          </span>
                          <span className="text-claude-textSecondary">
                            →{' '}
                            <span className="uppercase tracking-wide text-[10px]">
                              {edge.edgeType}
                            </span>
                            {' →'}
                          </span>
                          <span className="font-medium">
                            {target?.name ?? target?.roleTitle}
                          </span>
                          {edge.label && (
                            <span className="ml-auto text-[11px] text-claude-textSecondary">
                              {edge.label}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-claude-textSecondary">
                暂无模板
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

export default OrgTemplatePicker;
