import React, { useState, useCallback } from 'react';
import { useAppDispatch } from '../store/hooks';
import { createOrg, updateOrg, setCurrentOrg } from '../store/slices/org.slice';
import type { Organization } from '@clawdao/shared-types';

interface OrgWizardProps {
  existing?: Organization | null;
  onComplete?: () => void;
}

export const OrgWizard: React.FC<OrgWizardProps> = ({ existing, onComplete }) => {
  const dispatch = useAppDispatch();
  const [name, setName] = useState(existing?.name || '');
  const [description, setDescription] = useState(existing?.description || '');
  const [logoUrl, setLogoUrl] = useState(existing?.logoUrl || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!name.trim()) return;

      setLoading(true);
      setError(null);

      try {
        if (existing) {
          await dispatch(
            updateOrg({
              id: existing.id,
              name: name.trim(),
              description: description.trim() || undefined,
              logoUrl: logoUrl.trim() || undefined,
            })
          ).unwrap();
        } else {
          const result = await dispatch(
            createOrg({
              name: name.trim(),
              description: description.trim() || undefined,
              logoUrl: logoUrl.trim() || undefined,
            })
          ).unwrap();
          dispatch(setCurrentOrg(result));
        }
        onComplete?.();
      } catch (err: any) {
        setError(err?.value || err?.message || (typeof err === 'string' ? err : String(err)) || '操作失败，请重试');
      } finally {
        setLoading(false);
      }
    },
    [dispatch, existing, name, description, logoUrl, onComplete]
  );

  return (
    <form onSubmit={handleSubmit} className="max-w-md mx-auto space-y-4">
      <h3 className="text-base font-semibold text-claude-text">
        {existing ? '编辑组织' : '创建组织'}
      </h3>

      {error && (
        <div className="bg-red-500/10 border border-red-500/20 rounded px-3 py-2 text-sm text-red-500">
          {error}
        </div>
      )}

      <div>
        <label className="block text-xs text-claude-textSecondary mb-1">
          组织名称 *
        </label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="输入组织名称"
          required
          className="w-full bg-claude-surfaceInset border border-claude-border rounded px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
        />
      </div>

      <div>
        <label className="block text-xs text-claude-textSecondary mb-1">
          描述
        </label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="输入组织描述（可选）"
          rows={3}
          className="w-full bg-claude-surfaceInset border border-claude-border rounded px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
        />
      </div>

      <div>
        <label className="block text-xs text-claude-textSecondary mb-1">
          Logo URL
        </label>
        <input
          type="url"
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          placeholder="输入 Logo URL（可选）"
          className="w-full bg-claude-surfaceInset border border-claude-border rounded px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onComplete}
          className="bg-claude-surfaceInset border border-claude-border rounded px-4 py-2 text-sm text-claude-text hover:bg-claude-surface transition-colors"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={loading || !name.trim()}
          className="bg-claude-accent text-white rounded px-4 py-2 text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {loading ? '保存中...' : existing ? '保存' : '创建'}
        </button>
      </div>
    </form>
  );
};
