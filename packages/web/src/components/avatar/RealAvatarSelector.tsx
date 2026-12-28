/**
 * RealAvatarSelector
 * Model list with thumbnail, selection, and delete actions.
 */

import React from 'react';
import { ask } from '@tauri-apps/plugin-dialog';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import {
  setSelectedModel,
  removeRealAvatarModel,
} from '../../store/realAvatarSlice';
import { TrashIcon } from '@heroicons/react/24/solid';

interface RealAvatarSelectorProps {
  onCreateNew?: () => void;
}

export const RealAvatarSelector: React.FC<RealAvatarSelectorProps> = ({
  onCreateNew,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const { models, selectedModelId, loading } = useSelector(
    (state: RootState) => state.realAvatar
  );

  const handleSelect = (id: string) => {
    dispatch(setSelectedModel(id));
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const confirmed = await ask('确定要删除这个真人形象模型吗？', { title: '确认删除', kind: 'warning' });
    if (confirmed) {
      dispatch(removeRealAvatarModel(id));
    }
  };

  if (loading) {
    return (
      <div className="p-4 text-center text-claude-textSecondary text-sm">
        <div className="animate-spin inline-block w-5 h-5 border-2 border-claude-accent border-t-transparent rounded-full mb-2" />
        <p>加载中...</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h5 className="text-sm font-medium text-claude-text">我的真人形象</h5>
        {onCreateNew && (
          <button
            onClick={onCreateNew}
            className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
          >
            + 新建形象
          </button>
        )}
      </div>

      {models.length === 0 ? (
        <div className="p-6 rounded-lg bg-claude-surface border border-claude-border text-center">
          <div className="text-3xl mb-2">👤</div>
          <p className="text-sm text-claude-textSecondary">暂无真人形象模型</p>
          {onCreateNew && (
            <button
              onClick={onCreateNew}
              className="mt-3 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
            >
              创建第一个形象
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {models.map((model) => {
            const isSelected = selectedModelId === model.id;
            return (
              <div
                key={model.id}
                onClick={() => handleSelect(model.id)}
                className={`group relative rounded-xl border p-3 cursor-pointer transition-all hover:shadow-md hover:shadow-claude-accent/5 ${
                  isSelected
                    ? 'border-claude-accent bg-claude-accent/5 shadow-md shadow-claude-accent/5'
                    : 'border-claude-border bg-claude-surface hover:border-claude-accent/50'
                }`}
              >
                {/* Thumbnail */}
                <div className="aspect-[4/3] rounded-lg overflow-hidden bg-claude-surfaceInset mb-2 relative">
                  {model.thumbnailPath ? (
                    <img
                      src={model.thumbnailPath}
                      alt={model.name}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-claude-textSecondary">
                      <span className="text-2xl">👤</span>
                    </div>
                  )}
                  {/* Source type badge */}
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 bg-black/50 text-white text-[10px] rounded">
                    {model.sourceType === 'photo' ? '照片' : '视频'}
                  </span>
                </div>

                {/* Info */}
                <h3 className="font-medium text-claude-text text-sm truncate">
                  {model.name}
                </h3>
                <p className="text-xs text-claude-textSecondary mt-0.5">
                  {new Date(model.createdAt).toLocaleDateString()}
                </p>

                {/* Selected indicator */}
                {isSelected && (
                  <div className="mt-2 inline-flex items-center gap-1 text-xs text-claude-accent">
                    <span>✓</span>
                    <span>已选择</span>
                  </div>
                )}

                {/* Delete button */}
                <button
                  onClick={(e) => handleDelete(model.id, e)}
                  className="absolute top-2 right-2 p-1 rounded-md bg-black/30 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-500/80"
                  title="删除"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
