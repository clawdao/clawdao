/**
 * TooLargePreview.tsx —— v1.0.37 / plan 148：**大文件预览的两块 UI**。
 *
 * ① `TooLargePreview` —— 文件超预算时的卡片：
 *    **不读、不渲染**（卡死发生在渲染，不在读），只给三条出口：
 *    「只看开头」/「用默认应用打开」/「在访达中显示」。
 *
 * ② `TruncatedHeadBanner` —— 「只看开头」模式下的横幅：
 *    明说**只读**（截断内容绝不能被自动保存回文件 —— 那会毁掉原文件）。
 *
 * ⚠️ 这两个组件**只在预览区内部**用，不复用别处 ⇒ 文案里不写死「JSON」，
 *   任何走 RichEditor 的文本类文件（md / yaml / 代码 / txt）都一样。
 */
import React from 'react';
import { formatMediaSize } from '../../../services/chat/mediaArtifacts';
import { PREVIEW_HEAD_BYTES, PREVIEW_TEXT_MAX_BYTES } from '../../../services/preview/previewLimits';

interface TooLargeProps {
  /** 文件真实体积（字节）。 */
  sizeBytes: number;
  /** 「只看开头」的入口。 */
  onShowHead: () => void;
  /** 用系统默认应用打开。 */
  onOpenExternal: () => void;
  /** 在访达中显示。 */
  onShowInFinder: () => void;
}

const TooLargePreview: React.FC<TooLargeProps> = ({
  sizeBytes,
  onShowHead,
  onOpenExternal,
  onShowInFinder,
}) => {
  return (
    <div
      className="h-full flex items-center justify-center p-6"
      data-testid="preview-too-large"
    >
      <div className="max-w-md text-center">
        <div className="text-4xl mb-3">🧱</div>
        <h3 className="text-sm font-medium text-claude-text mb-2">
          文件过大，已停止加载
        </h3>
        <p className="text-xs text-claude-textSecondary leading-relaxed">
          这份文件有 <span className="font-medium">{formatMediaSize(sizeBytes)}</span>
          ，超过预览上限 {formatMediaSize(PREVIEW_TEXT_MAX_BYTES)}。
          <br />
          为避免界面卡死，<span className="font-medium">没有把它读进来</span>
          （大文件在本机 WebView 里排版可能要十几秒）。
        </p>
        <div className="mt-4 flex flex-col items-center gap-2">
          <button
            onClick={onShowHead}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-claude-accent text-white rounded text-sm hover:opacity-90 transition-opacity"
          >
            只看开头 {formatMediaSize(PREVIEW_HEAD_BYTES)}
          </button>
          <div className="flex items-center gap-3 text-xs">
            <button
              onClick={onOpenExternal}
              className="text-claude-accent hover:underline"
            >
              用默认应用打开
            </button>
            <button
              onClick={onShowInFinder}
              className="text-claude-accent hover:underline"
            >
              在访达中显示
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface TruncatedHeadBannerProps {
  /** 文件真实体积（字节）。 */
  sizeBytes: number;
  /** 退出「只看开头」模式。 */
  onExit: () => void;
}

/**
 * 「只看开头」模式的横幅 —— ⭐ 明说「只读」，避免用户以为能编辑。
 */
const TruncatedHeadBanner: React.FC<TruncatedHeadBannerProps> = ({ sizeBytes, onExit }) => {
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 text-xs border-b border-claude-border bg-claude-surfaceInset/40 shrink-0"
      data-testid="preview-head-banner"
    >
      <span className="text-claude-textSecondary">
        ⚠️ 只显示前 {formatMediaSize(PREVIEW_HEAD_BYTES)}
        （全文 {formatMediaSize(sizeBytes)}）· <span className="font-medium">只读</span>
        ，不会写回文件
      </span>
      <button
        onClick={onExit}
        className="ml-auto text-claude-accent hover:underline shrink-0"
      >
        退出
      </button>
    </div>
  );
};

export { TooLargePreview, TruncatedHeadBanner };
