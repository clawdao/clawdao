import React, { useState } from 'react';
import OverlayAvatar from './OverlayAvatar';

/**
 * Overlay 浮层窗口 — v0.8.0
 *
 * 透明 + click-through + always_on_top 的浮层窗口。
 * 现在统一使用 Avatar 模式，Controls Island 内嵌在 OverlayAvatar 中。
 */
const Overlay: React.FC = () => {
  const [mode] = useState<'avatar'>('avatar');

  if (mode === 'avatar') {
    return <OverlayAvatar />;
  }

  return null;
};

export default Overlay;
