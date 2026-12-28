import React, { useEffect, useRef, useState } from 'react';

interface Props {
  kind: 'file' | 'folder';
  defaultName?: string;
  /** 建在哪个目录 —— 显示出来，避免"建完了不知道建哪去了" */
  targetLabel?: string;
  onConfirm: (name: string) => Promise<void>;
  onCancel: () => void;
}

const CreateEntryDialog: React.FC<Props> = ({
  kind, defaultName, targetLabel, onConfirm, onCancel,
}) => {
  const [name, setName] = useState(defaultName || '');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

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
      // 2026-09-10 hotfix-11: success → close. The dialog
      // stays mounted on the success path otherwise — the
      // file/folder is actually created (the list refreshes
      // because the parent dispatches `loadDirectory`), but
      // the modal overlay lingers and forces the user to
      // click the 取消 button to see the result. Hotfix-11
      // makes the success path symmetric with the cancel /
      // Escape path: success closes immediately, the user
      // sees the new entry in the file tree on the next
      // render. The `catch` branch above is left alone —
      // failure keeps the dialog open with the error so the
      // user can correct the name and retry.
      onCancel();
    } catch {
      setError(kind === 'file' ? '创建文件失败' : '创建文件夹失败');
    }
    setSubmitting(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') void handleSubmit();
    if (e.key === 'Escape') onCancel();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={onCancel}>
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-80"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-medium text-claude-text mb-2">
          {kind === 'file' ? '新建文件' : '新建文件夹'}
        </h3>
        {targetLabel && (
          <p className="text-xs text-claude-textSecondary mb-2 truncate" title={targetLabel}>
            位置:{targetLabel}
          </p>
        )}
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={handleKeyDown}
          placeholder={kind === 'file' ? '例如 notes.md' : '例如 docs'}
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
            onClick={() => void handleSubmit()}
            disabled={submitting}
            className="px-3 py-1 text-sm bg-claude-accent text-white rounded hover:opacity-90 disabled:opacity-50 transition-all"
          >
            {submitting ? '创建中...' : '创建'}
          </button>
        </div>
      </div>
    </div>
  );
};

export { CreateEntryDialog };
