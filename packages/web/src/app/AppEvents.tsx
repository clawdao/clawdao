// AppEvents.tsx - Event handlers and listeners
// Extracted from App.tsx

import { useEffect } from 'react';
import { listen } from '@/services/tauri';
import { store } from '../store';
import { restoreWorkspace } from '../store/slices/file.slice';
import type { ProcessingRefs } from './types';
import { safeUnlisten } from '../services/tauriUnlisten';

/**
 * Sets up all global event listeners for the App.
 * Returns cleanup function for useEffect.
 */
export function useAppEvents(config: {
  setActiveView: (view: 'employees') => void;
}): () => void {
  const { setActiveView } = config;

  useEffect(() => {
    // Initialize workspace
    store.dispatch(restoreWorkspace());

    // Listen for employee tab navigation
    const unlistenNav = listen('navigate-to-employees', () => {
      setActiveView('employees');
    });

    return () => {
      unlistenNav.then((fn) => fn());
    };
  }, []);

  return () => {};
}

/**
 * Applies accent color from settings to CSS variables.
 *
 * v1.0.27: switched from a 5s polling interval to a direct store
 * subscription so the CSS variable updates the instant the user picks
 * a color in Settings → Appearance. Polling was unnecessary and added
 * 1 wake-up every 5s for every open window.
 */
export function useAccentColor() {
  useEffect(() => {
    const applyAccentColor = () => {
      const state = store.getState();
      const accent = state.settings.settings?.accentColor || '#6366f1';
      void import('../utils/accentColor').then(({ applyAccentColor: apply }) => apply(accent));
    };

    applyAccentColor();
    const unsubscribe = store.subscribe(applyAccentColor);
    return () => unsubscribe();
  }, []);
}

/**
 * Handles CEO chat message processing with deduplication.
 */
export function useCeoChatProcessing(
  processingRefs: ProcessingRefs,
  onMessage: (text: string) => void
) {
  const { processingRef, lastProcessedTextRef, processedRequestIdsRef } = processingRefs;

  useEffect(() => {
    let cancelled = false;

    listen<{ text: string; requestId?: string }>('overlay:voice:result', async (event) => {
      if (cancelled) return;

      const { text, requestId } = event.payload;

      // Prevent duplicate processing
      if (processingRef.current) return;

      // Deduplicate by request ID if provided
      if (requestId) {
        if (processedRequestIdsRef.current.has(requestId)) return;
        processedRequestIdsRef.current.add(requestId);
      }

      // Prevent identical consecutive texts
      if (text === lastProcessedTextRef.current) return;

      processingRef.current = true;
      lastProcessedTextRef.current = text;

      try {
        onMessage(text);
      } finally {
        processingRef.current = false;
        if (requestId) {
          processedRequestIdsRef.current.delete(requestId);
        }
      }
    }).then((unlisten) => {
      if (cancelled) {
        // Tauri v2 bug: unlisten_js_script lacks a null check on
        // `listeners[eventId]` and rejects ASYNCHRONOUSLY, so
        // `try { unlisten(); } catch {}` cannot catch it. safeUnlisten
        // swallows the rejection. See services/tauriUnlisten.ts.
        safeUnlisten(unlisten);
      } else {
        return () => {
          cancelled = true;
          safeUnlisten(unlisten);
        };
      }
    });

    return () => {
      cancelled = true;
    };
  }, [onMessage]);
}
