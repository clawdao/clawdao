import { useState, useEffect, useCallback, useRef } from 'react';
import { listen, type UnlistenFn } from '@/services/tauri';
import { invoke } from '../services/tauri';
import { safeUnlistenAll } from '../services/tauriUnlisten';

export interface WakeWordEvent {
  keywordId: string;
  confidence: number;
  timestamp: number;
}

export interface UseWakeWordOptions {
  /** Auto-start listening on mount */
  autoStart?: boolean;
  /** Callback when wake word detected */
  onWakeWord?: (event: WakeWordEvent) => void;
  /** Whether to auto-resume listening after TTS ends (default: true) */
  autoResume?: boolean;
  /** Delay in ms before auto-resuming after TTS ends (default: 400) */
  resumeDelay?: number;
}

/** Known error patterns that can be mapped to user-actionable hints */
const WAKE_WORD_ERROR_HINTS: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /coreaudio|CoreAudio/i, hint: '麦克风权限未授予，请检查系统设置 → 隐私与安全性 → 麦克风 → 允许本应用访问' },
  { pattern: /No default input device/i, hint: '未检测到麦克风设备，请确保麦克风已连接' },
  { pattern: /permission|denied|access/i, hint: '麦克风访问被拒绝，请在系统设置中检查麦克风权限' },
];

function getWakeWordErrorHint(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  for (const { pattern, hint } of WAKE_WORD_ERROR_HINTS) {
    if (pattern.test(msg)) return hint;
  }
  return ''; // No known pattern matched
}

export function useWakeWord(options: UseWakeWordOptions = {}) {
  const { autoStart = false, onWakeWord, autoResume = true, resumeDelay = 400 } = options;
  const [isListening, setIsListening] = useState(false);
  const [lastDetection, setLastDetection] = useState<WakeWordEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onWakeWordRef = useRef(onWakeWord);
  onWakeWordRef.current = onWakeWord;

  // Refs for start/stop so avatar listeners can call latest version
  const startListeningRef = useRef<() => Promise<void>>(async () => {});
  const stopListeningRef = useRef<() => Promise<void>>(async () => {});

  // Listen for wake word detection events from Rust
  useEffect(() => {
    const unlistenRef = { current: undefined as UnlistenFn | undefined };
    const mounted = { current: true };

    const setup = async () => {
      const unlisten = await listen<{
        keyword_id: string;
        confidence: number;
        timestamp: number;
      }>('voice:wake-word-detected', (ev) => {
        if (!mounted.current) return;
        const event: WakeWordEvent = {
          keywordId: ev.payload.keyword_id,
          confidence: ev.payload.confidence,
          timestamp: ev.payload.timestamp,
        };
        setLastDetection(event);
        onWakeWordRef.current?.(event);
      });
      unlistenRef.current = unlisten;
    };

    setup();
    return () => {
      mounted.current = false;
      unlistenRef.current?.();
    };
  }, []);

  // Pause wake word during TTS, resume with 300-500ms delay after TTS ends
  // to avoid capturing TTS residual audio.
  useEffect(() => {
    let mounted = true;
    const unlisteners: UnlistenFn[] = [];
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;

    const setup = async () => {
      const u1 = await listen('avatar:speak', () => {
        if (!mounted) return;
        console.log('[useWakeWord] TTS started — pausing wake word');
        if (resumeTimer) {
          clearTimeout(resumeTimer);
          resumeTimer = null;
        }
        stopListeningRef.current();
      });
      if (mounted) unlisteners.push(u1);

      if (autoResume) {
        const u2 = await listen('avatar:stop', () => {
          if (!mounted) return;
          console.log('[useWakeWord] TTS ended — will resume wake word after cooldown');
          resumeTimer = setTimeout(() => {
            if (!mounted) return;
            console.log('[useWakeWord] Resuming wake word after TTS cooldown');
            startListeningRef.current().catch(() => {});
          }, resumeDelay);
        });
        if (mounted) unlisteners.push(u2);
      }
    };

    setup();
    return () => {
      mounted = false;
      if (resumeTimer) clearTimeout(resumeTimer);
      safeUnlistenAll(unlisteners);
    };
  }, []);

  // Auto-start if requested
  useEffect(() => {
    if (autoStart) {
      startListeningRef.current();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  const startListening = useCallback(async () => {
    try {
      setError(null);
      await invoke('voice_start_wake_word_listening');
      setIsListening(true);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.error('[useWakeWord] Failed to start listening:', errMsg);

      // Extract user-actionable hint from known error patterns
      const hint = getWakeWordErrorHint(e);
      if (hint) {
        setError(hint);
      } else {
        // Fallback: show the raw error for debugging
        setError(`启动唤醒词监听失败: ${errMsg}`);
      }
    }
  }, []);

  const stopListening = useCallback(async () => {
    try {
      await invoke('voice_stop_wake_word_listening');
      setIsListening(false);
      setError(null);
    } catch (e) {
      console.error('[useWakeWord] Failed to stop listening:', e);
    }
  }, []);

  // Keep refs updated so avatar event listeners always call latest callbacks
  startListeningRef.current = startListening;
  stopListeningRef.current = stopListening;

  const toggleListening = useCallback(async () => {
    if (isListening) {
      await stopListening();
    } else {
      await startListening();
    }
  }, [isListening, startListening, stopListening]);

  return {
    isListening,
    lastDetection,
    error,
    startListening,
    stopListening,
    toggleListening,
  };
}
