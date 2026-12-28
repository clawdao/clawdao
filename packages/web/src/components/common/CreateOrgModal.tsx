/**
 * 创建组织弹窗组件
 * 用于在舞台页面快速创建新组织
 */

import React, { useState } from 'react';
import { useDispatch } from 'react-redux';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { BuildingOfficeIcon } from '@heroicons/react/24/solid';
import { createOrg } from '../../store/slices/org.slice';
import { AppDispatch } from '../../store';

interface CreateOrgModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (orgId: string) => void;
}

export const CreateOrgModal: React.FC<CreateOrgModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      setError('请输入组织名称');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await dispatch(createOrg({
        name: name.trim(),
        description: description.trim() || undefined,
      })).unwrap();

      onSuccess?.(result.id);
      onClose();
      setName('');
      setDescription('');
    } catch (err: any) {
      setError(err?.message || '创建组织失败');
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    if (loading) return;
    onClose();
    setName('');
    setDescription('');
    setError(null);
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop bg-black/50"
      onClick={handleClose}
    >
      <div
        className="mx-4 w-full max-w-md overflow-hidden rounded-xl border border-claude-border bg-claude-surface shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-claude-border px-4 py-3">
          <div className="flex items-center gap-2">
            <BuildingOfficeIcon className="w-5 h-5 text-claude-accent" />
            <h2 className="text-base font-semibold text-claude-text">
              创建新组织
            </h2>
          </div>
          <button
            onClick={handleClose}
            disabled={loading}
            className="rounded-lg p-1 text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors disabled:opacity-50"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-4">
          {/* 组织名称 */}
          <div className="mb-4">
            <label className="mb-1.5 block text-sm font-medium text-claude-text">
              组织名称 <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              placeholder="请输入组织名称"
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/20 transition-colors"
              autoFocus
              maxLength={50}
            />
          </div>

          {/* 组织描述 */}
          <div className="mb-4">
            <label className="mb-1.5 block text-sm font-medium text-claude-text">
              组织描述 <span className="text-claude-textSecondary font-normal">(可选)</span>
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="请输入组织描述（可选）"
              rows={3}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/20 transition-colors resize-none"
              maxLength={200}
            />
          </div>

          {/* 错误提示 */}
          {error && (
            <div className="mb-4 px-3 py-2 bg-red-500/10 border border-red-500/30 rounded-lg text-sm text-red-500">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={loading}
              className="px-4 py-2 text-sm text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset rounded-lg transition-colors disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={loading || !name.trim()}
              className="px-4 py-2 text-sm font-medium text-white bg-claude-accent hover:bg-claude-accent/90 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? '创建中...' : '创建'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateOrgModal;