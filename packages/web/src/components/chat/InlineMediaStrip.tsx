/**
 * InlineMediaStrip.tsx — v1.0.33 / plan 078
 *
 * **消息级**媒体产物内联预览：这条消息产出了图片 / 短视频 / 音频，
 * 直接渲染在气泡正文下方（不用再走「产物胶囊 → Popover → Dock」三跳）。
 *
 * ⭐ 数据来源与「产物」胶囊**同一份**：
 *   `deriveArtifactsFromToolCalls`（`services/chat/artifactDerivation.ts`）
 *   ⇒ 内联预览看到的文件与胶囊列出的文件**必然一致**，不会各说各话。
 *
 * ⭐ 为什么不做「产物面板」：那个是**会话级**索引；这里是**消息级**上下文
 *   （"这一轮交付了什么"就在这一条消息下面），两者互补。
 *
 * ⭐ 体积闸门：`read_file_bytes_unrestricted` 是整文件 base64
 *   ⇒ 大视频会把渲染进程内存打爆 ⇒ 超过 `INLINE_MEDIA_LIMITS` 就**不内联**，
 *   降级成「在 Dock 打开」。
 */

import React, { useCallback, useMemo, useState } from 'react';
import { FolderOpenOutlined } from '@ant-design/icons';
import { openProductTarget } from '../../services/appDock/dockOpener';
import { ImageLightbox } from '../common/ImageLightbox';
import { useLocalMedia } from '../../hooks/useLocalMedia';
import { useMediaContext, useSafeDispatch, type MediaContext } from '../../hooks/useMediaContext';
import {
  deriveMediaArtifacts,
  formatMediaSize,
  resolveMediaPathCandidates,
  type MediaArtifact,
} from '../../services/chat/mediaArtifacts';
import type { ToolCallEntry } from '../../services/chat/types';

function basenameOf(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

/** 一个小 chip（加载中 / 不可读 / 过大）。 */
const MediaChip: React.FC<{ testId: string; children: React.ReactNode; tone?: 'muted' | 'warn' }> = ({
  testId,
  children,
  tone = 'muted',
}) => (
  <div
    data-testid={testId}
    className={
      tone === 'warn'
        ? 'text-[11px] text-claude-warning bg-claude-warning/10 rounded px-2 py-1 inline-flex items-center gap-1'
        : 'text-[11px] text-claude-textSecondary bg-claude-surfaceInset rounded px-2 py-1 inline-flex items-center gap-1'
    }
  >
    {children}
  </div>
);

/** 单个媒体产物。 */
const InlineMediaItem: React.FC<{ item: MediaArtifact; ctx: MediaContext }> = ({ item, ctx }) => {
  const dispatch = useSafeDispatch();
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const candidates = useMemo(
    () => resolveMediaPathCandidates(item.path, ctx.baseDirs),
    [item.path, ctx.baseDirs],
  );
  const { url, path, size, loading, error, tooLarge } = useLocalMedia(candidates, item.kind);

  const handleOpenInDock = useCallback(() => {
    const target = path ?? candidates[0];
    if (!target) return;
    void openProductTarget(target, {
      currentAppPath: ctx.appPath,
      spaceRootPath: ctx.spaceRootPath,
      dispatch,
    });
  }, [path, candidates, ctx.appPath, ctx.spaceRootPath, dispatch]);

  const fileName = basenameOf(path ?? item.path);

  // ── 降级态 ─────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div data-testid="inline-media-item" className="flex flex-col gap-1">
        <MediaChip testId="inline-media-loading">预览加载中…</MediaChip>
      </div>
    );
  }

  if (tooLarge) {
    return (
      <div data-testid="inline-media-item" className="flex flex-col gap-1">
        <MediaChip testId="inline-media-too-large" tone="warn">
          文件过大（{formatMediaSize(size ?? 0)}）· 未内联预览
        </MediaChip>
        <DockButton fileName={fileName} onClick={handleOpenInDock} />
      </div>
    );
  }

  if (error || !url) {
    return (
      <div data-testid="inline-media-item" className="flex flex-col gap-1">
        <MediaChip testId="inline-media-unreadable">文件不可读</MediaChip>
        <DockButton fileName={fileName} onClick={handleOpenInDock} />
      </div>
    );
  }

  // ── 正常内联 ───────────────────────────────────────────────────────
  return (
    <div data-testid="inline-media-item" className="flex flex-col gap-1 items-start">
      {item.kind === 'image' && (
        <>
          <img
            data-testid="inline-media-image"
            src={url}
            alt={fileName}
            title={fileName}
            className="max-h-[320px] max-w-full rounded-lg border border-claude-border cursor-zoom-in hover:opacity-95 transition-opacity"
            draggable={false}
            onClick={() => setLightboxSrc(url)}
          />
          {lightboxSrc && (
            <ImageLightbox
              src={lightboxSrc}
              alt={fileName}
              onClose={() => setLightboxSrc(null)}
            />
          )}
        </>
      )}

      {item.kind === 'video' && (
        <video
          data-testid="inline-media-video"
          src={url}
          controls
          preload="metadata"
          className="max-h-[360px] max-w-full rounded-lg border border-claude-border"
        />
      )}

      {item.kind === 'audio' && (
        <audio
          data-testid="inline-media-audio"
          src={url}
          controls
          preload="metadata"
          className="w-full max-w-md"
        />
      )}

      <DockButton fileName={fileName} onClick={handleOpenInDock} />
    </div>
  );
};

/** 「文件名 + 在 Dock 打开」那一行。 */
const DockButton: React.FC<{ fileName: string; onClick: () => void }> = ({ fileName, onClick }) => (
  <div className="flex items-center gap-2 min-w-0">
    <span className="text-[11px] text-claude-textTertiary truncate max-w-[280px]" title={fileName}>
      {fileName}
    </span>
    <button
      type="button"
      data-testid="inline-media-open-in-dock"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors shrink-0"
      title="在右侧 Dock 打开"
    >
      <FolderOpenOutlined />
      在 Dock 打开
    </button>
  </div>
);

/**
 * 消息级媒体内联预览条。
 *
 * @param toolCalls 这条消息的工具调用（实时与重载两条路径都有）
 */
export const InlineMediaStrip: React.FC<{ toolCalls?: ToolCallEntry[] }> = ({ toolCalls }) => {
  const ctx = useMediaContext();
  const media = useMemo(() => deriveMediaArtifacts(toolCalls), [toolCalls]);

  if (media.length === 0) return null;

  return (
    <div data-testid="inline-media-strip" className="mt-2 flex flex-col gap-2">
      {media.map((m) => (
        <InlineMediaItem key={`${m.kind}:${m.path}`} item={m} ctx={ctx} />
      ))}
    </div>
  );
};

export default InlineMediaStrip;
