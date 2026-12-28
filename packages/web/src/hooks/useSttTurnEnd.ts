/**
 * hooks/useSttTurnEnd.ts —— `useSTT` 的两段式回合结束确认接线（plan 197 §27）。
 *
 * 抽成独立 hook 的原因：`useSTT.ts` 卡在 800 行硬阈值（见 `check-file-length.mjs`）。
 * 这里只持有 `TurnEndDetector` 实例，把 `STTOptions.onSpeechDone` 接成「确认期满
 * 才触发」，并在停止聆听 / 卸载时清掉待确认计时器，避免半句话被当作整句发送。
 */

import { useRef, useEffect, type MutableRefObject } from 'react';
import type { STTOptions } from '../services/stt';
import {
  createTurnEndDetector,
  type TurnEndDetector,
} from '../services/voice/turn-end-detector';

export function useSttTurnEnd(optionsRef: MutableRefObject<STTOptions>): TurnEndDetector {
  const ref = useRef<TurnEndDetector | null>(null);
  if (!ref.current) {
    ref.current = createTurnEndDetector({
      onTurnEnd: () => optionsRef.current.onSpeechDone?.(),
      confirmMs: optionsRef.current.turnEndConfirmMs,
    });
  }
  useEffect(() => () => ref.current?.cancel(), []);
  return ref.current;
}
