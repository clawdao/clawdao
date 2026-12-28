import { useState, useEffect, useCallback } from 'react';
import { useDispatch } from 'react-redux';
import { listen, type UnlistenFn } from '@/services/tauri';
import { invoke } from '../services/tauri';
import { setVoiceSessionState, setVoiceSessionSource } from '../store/slices/turn.slice';
import type { VoiceSessionState } from '../store/slices/turn.slice';

export interface VoiceSessionEvent {
  state: number;
  source: 'stage' | 'overlay';
  timestamp: number;
}

const STATE_FROM_NUM: Record<number, VoiceSessionState> = {
  0: 'inactive',
  1: 'active',
  2: 'sleeping',
};

const NUM_FROM_STATE: Record<VoiceSessionState, number> = {
  inactive: 0,
  active: 1,
  sleeping: 2,
};

export function useVoiceSession() {
  const [sessionState, setSessionState] = useState<VoiceSessionState>('inactive');
  const [sessionSource, setSessionSource] = useState<'stage' | 'overlay' | null>(null);
  const dispatch = useDispatch();

  // Initialize by fetching current state from Rust
  useEffect(() => {
    invoke<number>('voice_session_get_state')
      .then((val) => {
        setSessionState(STATE_FROM_NUM[val] || 'inactive');
      })
      .catch((e) => {
        console.error('[useVoiceSession] Failed to get initial state:', e);
      });
    invoke<string>('voice_session_get_source')
      .then((source) => {
        if (source === 'stage' || source === 'overlay') {
          setSessionSource(source);
          dispatch(setVoiceSessionSource(source));
        }
      })
      .catch((e) => {
        console.error('[useVoiceSession] Failed to get initial source:', e);
      });
  }, []);

  // Listen for state changes from Rust (broadcast to all windows)
  useEffect(() => {
    let unlistenFn: UnlistenFn | undefined;

    const setup = async () => {
      unlistenFn = await listen<VoiceSessionEvent>('voice:session-changed', (ev) => {
        const newState = STATE_FROM_NUM[ev.payload.state] || 'inactive';
        const newSource = ev.payload.source === 'stage' || ev.payload.source === 'overlay'
          ? ev.payload.source as 'stage' | 'overlay'
          : null;
        setSessionState(newState);
        setSessionSource(newSource);
        dispatch(setVoiceSessionState(newState));
        dispatch(setVoiceSessionSource(newSource));
      });
    };

    setup();
    return () => {
      unlistenFn?.();
    };
  }, []);

  const setState = useCallback(
    async (newState: VoiceSessionState, source: 'stage' | 'overlay') => {
      try {
        await invoke('voice_session_set_state', {
          newState: NUM_FROM_STATE[newState],
          source,
        });
      } catch (e) {
        console.error('[useVoiceSession] Failed to set state:', e);
      }
    },
    [],
  );

  return { sessionState, sessionSource, setState };
}
