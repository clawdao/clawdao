import { useEffect, useCallback, useRef } from 'react';
import { listen, type UnlistenFn } from '@/services/tauri';
import { invoke } from '../services/tauri';
import { safeUnlistenAll } from '../services/tauriUnlisten';

/** Check if Tauri APIs are available (not in browser-only mode). */
function isTauriAvailable(): boolean {
  try {
    // Tauri webview sets window.__TAURI_INTERNALS__ or window.__TAURI__
    return !!(window as any).__TAURI_INTERNALS__ || !!(window as any).__TAURI__;
  } catch {
    return false;
  }
}

export interface ScreenshotResult {
  base64: string;
  width: number;
  height: number;
}

export type NativeBridgeCallbacks = {
  onVoiceInput?: () => void;
  onScreenshot?: (result: ScreenshotResult) => void;
  onToggleOverlay?: () => void;
  onOpenSettings?: () => void;
  onOpenChat?: () => void;
  onTrayLogin?: () => void;
  onTrayUpdate?: () => void;
  onTrayTutorial?: () => void;
  onTrayFeedback?: () => void;
  onTrayAbout?: () => void;
  onTrayMemberBenefits?: () => void;
};

/**
 * Native Bridge Hook — v0.7.0
 *
 * 监听系统托盘和全局快捷键事件，桥接 Rust 后端与前端 UI。
 * 所有事件通过 Tauri event system 传递，无轮询。
 */
export function useNativeBridge(callbacks: NativeBridgeCallbacks) {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const doScreenshot = useCallback(async () => {
    try {
      const result = await invoke<ScreenshotResult>('capture_screen');
      callbacksRef.current.onScreenshot?.(result);
    } catch (e) {
      console.error('[NativeBridge] Screenshot failed:', e);
    }
  }, []);

  const doToggleOverlay = useCallback(async () => {
    try {
      await invoke<boolean>('toggle_overlay');
      callbacksRef.current.onToggleOverlay?.();
    } catch (e) {
      console.error('[NativeBridge] Toggle overlay failed:', e);
    }
  }, []);

  useEffect(() => {
    // Skip setup if Tauri is not available (browser-only mode)
    if (!isTauriAvailable()) {
      console.debug('[NativeBridge] Tauri not available, skipping native bridge setup');
      return;
    }

    const unlisteners: UnlistenFn[] = [];

    const setup = async () => {
      try {
        // Tray events
        unlisteners.push(
          await listen('tray:voice', () => callbacksRef.current.onVoiceInput?.())
        );
        unlisteners.push(
          await listen('tray:screenshot', () => doScreenshot())
        );
        unlisteners.push(
          await listen('tray:overlay', () => doToggleOverlay())
        );
        unlisteners.push(
          await listen('tray:settings', () => callbacksRef.current.onOpenSettings?.())
        );
        unlisteners.push(
          await listen('tray:login', () => callbacksRef.current.onTrayLogin?.())
        );
        unlisteners.push(
          await listen('tray:update', () => callbacksRef.current.onTrayUpdate?.())
        );
        unlisteners.push(
          await listen('tray:tutorial', () => callbacksRef.current.onTrayTutorial?.())
        );
        unlisteners.push(
          await listen('tray:feedback', () => callbacksRef.current.onTrayFeedback?.())
        );
        unlisteners.push(
          await listen('tray:about', () => callbacksRef.current.onTrayAbout?.())
        );
        unlisteners.push(
          await listen('tray:member-benefits', () => callbacksRef.current.onTrayMemberBenefits?.())
        );

        // Shortcut events
        unlisteners.push(
          await listen('shortcut:voice', () => callbacksRef.current.onVoiceInput?.())
        );
        unlisteners.push(
          await listen('shortcut:screenshot', () => doScreenshot())
        );
        unlisteners.push(
          await listen('shortcut:overlay', () => doToggleOverlay())
        );
        unlisteners.push(
          await listen('shortcut:chat', () => callbacksRef.current.onOpenChat?.())
        );
      } catch (e) {
        console.warn('[NativeBridge] Failed to set up listeners:', e);
      }
    };

    setup();

    return () => {
      safeUnlistenAll(unlisteners);
    };
  }, [doScreenshot, doToggleOverlay]);

  return { doScreenshot, doToggleOverlay };
}
