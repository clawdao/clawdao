/**
 * hooks/useOmniStage.ts —— 在舞台里订阅「全双工 × 舞台接线」快照（plan 197 A4）。
 *
 * 数据由 `omniStageBridge`（单例）持有：全双工会话喂音频/阶段，舞台组件读快照
 * 决定走 live-studio 口型还是降级成图片形象动效 + 字幕。
 */
import { useSyncExternalStore } from 'react';
import { omniStageBridge, type OmniStageSnapshot } from '../services/voice/omniStageBridge';

export function useOmniStage(): OmniStageSnapshot {
  return useSyncExternalStore(
    omniStageBridge.subscribe,
    omniStageBridge.getSnapshot,
    omniStageBridge.getSnapshot,
  );
}
