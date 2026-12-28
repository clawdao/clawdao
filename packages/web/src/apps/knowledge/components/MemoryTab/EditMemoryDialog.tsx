/**
 * EditMemoryDialog — Phase 6 refactor (#25).
 *
 * Modal for editing a single memory's content. Reads + writes via the
 * caller's `onSave` handler; the dialog itself is stateless. Supports Esc
 * to cancel (review feedback #25).
 */

import React, { useEffect } from 'react';
import type { SemanticMemory } from '../../../../services/memory/types';
import { MEMORY_TYPE_LABELS, MEMORY_SCOPE_LABELS } from '../../../../services/memory/types';
import { Chip } from './MemoryCard';

export interface EditMemoryDialogProps {
  memory: SemanticMemory;
  content: string;
  onContentChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

export const EditMemoryDialog: React.FC<EditMemoryDialogProps> = ({
  memory: m, content, onContentChange, onSave, onCancel,
}) => {
  // Esc-to-cancel — addresses the no-keyboard-support note from the review.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-claude-bg w-full max-w-lg rounded-lg border border-claude-border p-4 space-y-3">
        <h3 className="text-sm font-medium text-claude-text">编辑记忆</h3>
        <div className="text-xs text-claude-textSecondary flex flex-wrap gap-2">
          <Chip>{MEMORY_TYPE_LABELS[m.type]}</Chip>
          <Chip>{MEMORY_SCOPE_LABELS[m.scope]}</Chip>
          <Chip>{m.priority}</Chip>
          {m.subject && <Chip>subject: {m.subject}</Chip>}
          {m.predicate && <Chip>predicate: {m.predicate}</Chip>}
        </div>
        <textarea
          value={content}
          onChange={(e) => onContentChange(e.target.value)}
          className="w-full h-32 p-3 bg-claude-surface border border-claude-border rounded text-sm focus:outline-none focus:border-claude-accent"
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 text-sm rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
          >
            取消 (Esc)
          </button>
          <button
            onClick={onSave}
            className="px-3 py-1.5 text-sm rounded bg-claude-accent text-white hover:bg-claude-accent/90"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
