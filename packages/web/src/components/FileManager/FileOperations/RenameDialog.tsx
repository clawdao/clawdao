import React, { useState, useEffect, useRef } from 'react';

interface Props {
  currentName: string;
  onConfirm: (newName: string) => Promise<void>;
  onCancel: () => void;
}

const RenameDialog: React.FC<Props> = ({ currentName, onConfirm, onCancel }) => {
  const [name, setName] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    // Select the name without extension
    const dotIndex = currentName.lastIndexOf('.');
    if (dotIndex > 0 && inputRef.current) {
      inputRef.current.setSelectionRange(0, dotIndex);
    }
  }, [currentName]);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('名称不能为空');
      return;
    }
    if (trimmed.includes('/')) {
      setError('名称不能包含斜杠');
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm(trimmed);
    } catch {
      setError('重命名失败');
    }
    setSubmitting(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSubmit();
    if (e.key === 'Escape') onCancel();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={onCancel}>
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-80"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-medium text-claude-text mb-2">重命名</h3>
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={handleKeyDown}
          className="w-full px-2 py-1.5 text-sm bg-claude-bg border border-claude-border rounded focus:outline-none focus:border-claude-accent text-claude-text"
        />
        {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
        <div className="flex justify-end gap-2 mt-3">
          <button
            onClick={onCancel}
            className="px-3 py-1 text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="px-3 py-1 text-sm bg-claude-accent text-white rounded hover:opacity-90 disabled:opacity-50 transition-all"
          >
            {submitting ? '重命名中...' : '确认'}
          </button>
        </div>
      </div>
    </div>
  );
};

export { RenameDialog };
