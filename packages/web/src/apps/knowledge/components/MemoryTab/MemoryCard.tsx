/**
 * MemoryCard — Phase 6 refactor (#25).
 *
 * Renders one memory row with its chips, content, predicate, tags, and the
 * Edit/Delete buttons. Pure presentational — caller wires the handlers.
 */

import React from 'react';
import { PencilSquareIcon, TrashIcon } from '@heroicons/react/24/solid';
import type { SemanticMemory } from '../../../../services/memory/types';
import { MEMORY_TYPE_LABELS, MEMORY_SCOPE_LABELS } from '../../../../services/memory/types';

export const Chip: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary border border-claude-border">
    {children}
  </span>
);

export interface MemoryCardProps {
  memory: SemanticMemory;
  onEdit: (m: SemanticMemory) => void;
  onDelete: (m: SemanticMemory) => void;
}

export const MemoryCard: React.FC<MemoryCardProps> = ({ memory: m, onEdit, onDelete }) => {
  const expiry = m.expiresAt ? new Date(m.expiresAt) : null;
  const expiresSoon = expiry && expiry.getTime() - Date.now() < 86_400_000 * 2;
  return (
    <div className="p-4 rounded-lg border border-claude-border bg-claude-surface hover:bg-claude-surfaceHover transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1 mb-2">
            <Chip>{MEMORY_TYPE_LABELS[m.type]}</Chip>
            <Chip>{MEMORY_SCOPE_LABELS[m.scope]}{m.scopeOwner ? `:${m.scopeOwner.slice(0, 6)}` : ''}</Chip>
            <Chip>{m.priority}</Chip>
            <Chip>conf {m.confidence.toFixed(2)}</Chip>
            <Chip>imp {m.importanceScore.toFixed(2)}</Chip>
            {m.accessCount > 0 && <Chip>访问 {m.accessCount}</Chip>}
            {m.kbSourceIds.length > 0 && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent border border-claude-accent/30">
                📚 {m.kbSourceIds.length} KB
              </span>
            )}
            {expiresSoon && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700">
                ⚠ 即将过期
              </span>
            )}
            <span className="ml-auto text-[10px] text-claude-textSecondary">
              {(m.source ?? 'unknown')}
            </span>
          </div>
          <p className="text-sm text-claude-text whitespace-pre-wrap break-words">{m.content}</p>
          {(m.subject || m.predicate) && (
            <p className="mt-1 text-[11px] text-claude-textSecondary">
              {m.subject ?? ''}{m.subject && m.predicate ? ' · ' : ''}{m.predicate ?? ''}
            </p>
          )}
          {m.tags.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-2">
              {m.tags.map((t) => (
                <span
                  key={t}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent"
                >
                  #{t}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <button
            onClick={() => onEdit(m)}
            className="p-1 rounded text-claude-textSecondary hover:text-claude-text"
            title="编辑"
          >
            <PencilSquareIcon className="w-4 h-4" />
          </button>
          <button
            onClick={() => onDelete(m)}
            className="p-1 rounded text-claude-textSecondary hover:text-red-500"
            title="删除"
          >
            <TrashIcon className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
