/**
 * ImageAvatar — v1.0.40「图片形象」（2D 照片数字人）。
 *
 * 一张照片在舞台里当 2D 数字人形象：
 *  - 照片路径走 `useAssetUrl()`（asset:// 在 WebView 里 <img> 读不了，必须转 blob:）；
 *  - 按 `turn.state`（LISTENING / SPEAKING / PROCESSING / TRANSCRIBING）切状态动效
 *    （动画定义在 image-avatar.css，纯 transform / opacity）；
 *  - 没配照片时给出占位，不白屏（与 `none` 的降级口径一致）。
 *
 * ⚠️ 图片路径与 `real`（视频）**复用同一个字段** `avatarModelFilePath`，
 *    语义由 `avatarType` 区分 —— 不新增库字段，不动 sidecar / 员工包往返。
 *
 * @see packages/web/src/stage/components/spotlight-area.tsx
 */
import React from 'react';
import type { TurnState } from '@clawdao/shared-types';
import { useAssetUrl } from '../../hooks/useAssetUrl';
import './image-avatar.css';

/** 哪些回合状态算「有活干」—— 决定 data-avatar-state（= 有没有动效）。 */
const ACTIVE_TURN_STATES: readonly TurnState[] = [
  'LISTENING',
  'SPEAKING',
  'PROCESSING',
  'TRANSCRIBING',
];

export interface ImageAvatarProps {
  /** 照片路径（本地绝对路径 / asset:// / http(s) / blob: / data:）。 */
  imageUrl?: string | null;
  /** 该员工当前的回合状态（没有回合时传 null/undefined ⇒ 静态不动）。 */
  turnState?: TurnState | null;
  /** 员工名（alt 文本 + 空状态文案）。 */
  name?: string;
  className?: string;
}

export const ImageAvatar: React.FC<ImageAvatarProps> = ({
  imageUrl,
  turnState,
  name,
  className = '',
}) => {
  const resolvedUrl = useAssetUrl(imageUrl ?? null);

  // 只在「认识的回合状态」下动 —— 未知值 / 无回合一律按 idle 处理（不动）。
  const avatarState: TurnState | 'IDLE' =
    turnState && ACTIVE_TURN_STATES.includes(turnState) ? turnState : 'IDLE';

  // ⚠️ 本地照片是**异步**读出来的（useAssetUrl 要先把文件读成 blob:）⇒
  //    imageUrl 有值但 resolvedUrl 还没到时不能直接说「未设置照片形象」（那是在撒谎）。
  const hasImageUrl = !!imageUrl;

  return (
    <div
      className={`ia-stage ${className}`.trim()}
      data-avatar-state={avatarState}
      data-testid="image-avatar"
    >
      {resolvedUrl ? (
        <>
          <div className="ia-halo" aria-hidden="true" data-testid="image-avatar-halo" />
          <img
            src={resolvedUrl}
            alt={name ? `${name} 的形象` : '员工形象'}
            className="ia-photo"
            data-testid="image-avatar-photo"
            draggable={false}
          />
        </>
      ) : hasImageUrl ? (
        <div className="ia-empty" data-testid="image-avatar-loading">
          <span>加载形象中...</span>
        </div>
      ) : (
        <div className="ia-empty" data-testid="image-avatar-empty">
          <span className="text-3xl" aria-hidden="true">🖼️</span>
          <span>未设置照片形象</span>
        </div>
      )}
    </div>
  );
};

export default ImageAvatar;
