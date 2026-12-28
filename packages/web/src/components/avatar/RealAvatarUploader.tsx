/**
 * RealAvatarUploader
 * Photo / video upload component for real avatar creation.
 */

import React, { useState, useCallback, useRef } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { readFile } from '@tauri-apps/plugin-fs';

export type UploadSourceType = 'photo' | 'video';

interface RealAvatarUploaderProps {
  sourceType: UploadSourceType;
  onFileSelected: (filePath: string, previewUrl: string) => void;
  disabled?: boolean;
}

const MAX_PHOTO_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_VIDEO_SIZE = 100 * 1024 * 1024; // 100MB

export const RealAvatarUploader: React.FC<RealAvatarUploaderProps> = ({
  sourceType,
  onFileSelected,
  disabled = false,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const validateAndProcess = useCallback(
    async (filePath: string) => {
      setError(null);

      try {
        const fileData = await readFile(filePath);
        const fileSize = fileData.length;

        if (sourceType === 'photo') {
          if (fileSize > MAX_PHOTO_SIZE) {
            setError(`照片大小超过 10MB 限制`);
            return;
          }
          const ext = filePath.split('.').pop()?.toLowerCase();
          if (!['jpg', 'jpeg', 'png'].includes(ext || '')) {
            setError('仅支持 jpg、jpeg、png 格式');
            return;
          }
        } else {
          if (fileSize > MAX_VIDEO_SIZE) {
            setError(`视频大小超过 100MB 限制`);
            return;
          }
          const ext = filePath.split('.').pop()?.toLowerCase();
          if (!['mp4', 'mov'].includes(ext || '')) {
            setError('仅支持 mp4、mov 格式');
            return;
          }
        }

        // Create preview URL
        const blob = new Blob([fileData]);
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
        onFileSelected(filePath, url);
      } catch (e) {
        setError(`读取文件失败: ${e}`);
      }
    },
    [sourceType, onFileSelected]
  );

  const handleOpenDialog = useCallback(async () => {
    if (disabled) return;

    const selected = await open({
      multiple: false,
      filters:
        sourceType === 'photo'
          ? [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }]
          : [{ name: 'Videos', extensions: ['mp4', 'mov'] }],
    });

    if (selected && typeof selected === 'string') {
      await validateAndProcess(selected);
    }
  }, [sourceType, disabled, validateAndProcess]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      if (disabled) return;

      const file = e.dataTransfer.files[0];
      if (file) {
        // Note: In Tauri, drag-drop file path access requires specific handling
        // For now, we guide users to use the button
        setError('请使用「选择文件」按钮上传');
      }
    },
    [disabled]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  return (
    <div className="space-y-3">
      {/* Upload area */}
      <div
        onClick={handleOpenDialog}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`relative border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
          isDragging
            ? 'border-claude-accent bg-claude-accent/5'
            : 'border-claude-border bg-claude-surface hover:border-claude-accent/50'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
      >
        <input
          ref={inputRef}
          type="file"
          className="hidden"
          accept={sourceType === 'photo' ? 'image/*' : 'video/*'}
        />
        <div className="text-4xl mb-3">{sourceType === 'photo' ? '📷' : '🎥'}</div>
        <p className="text-sm text-claude-text font-medium">
          {sourceType === 'photo' ? '点击上传正面高清照片' : '点击上传正脸视频'}
        </p>
        <p className="text-xs text-claude-textSecondary mt-1">
          {sourceType === 'photo'
            ? '支持 jpg、png，建议 512×512 以上，≤10MB'
            : '支持 mp4、mov，需 ≥8 秒，≤100MB'}
        </p>
      </div>

      {/* Error message */}
      {error && (
        <div className="p-3 rounded-lg bg-red-500/10 text-red-400 text-sm">
          ⚠️ {error}
        </div>
      )}

      {/* Preview */}
      {previewUrl && (
        <div className="p-3 rounded-lg bg-claude-surface border border-claude-border">
          <p className="text-xs text-claude-textSecondary mb-2">素材预览</p>
          {sourceType === 'photo' ? (
            <img
              src={previewUrl}
              alt="Preview"
              className="w-full max-h-64 object-contain rounded-lg"
            />
          ) : (
            <video
              src={previewUrl}
              controls
              className="w-full max-h-64 rounded-lg"
            />
          )}
        </div>
      )}
    </div>
  );
};
