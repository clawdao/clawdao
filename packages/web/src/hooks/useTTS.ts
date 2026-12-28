import { useState, useCallback, useRef } from 'react';
import { emit } from '@/services/tauri';
import { synthesize, speakWithWebSpeech, stopSpeech, getAvailableVoices, type TTSOptions } from '../services/tts';

export interface TTSState {
  isSpeaking: boolean;
  error: string | null;
  currentText: string | null;
  /**
   * v1.0.28+ bug 028 — the messageId (when the caller passed one
   * to `speak()`) of the message currently being read aloud.
   *
   * `MessageActions` used to identify "is this row the one being
   * spoken?" by comparing `tts.currentText === rowText`. That
   * collided whenever two messages shared the same body
   * (e.g. user asks the agent to repeat itself, agent replies
   * "你好 👋" three times in a row): every matching row flashed
   * the "停止" state, not just the one the user actually clicked.
   *
   * Callers that already carry a stable messageId should pass it
   * to `speak(text, messageId)`; `MessageActions` then uses
   * `currentMessageId === messageId` as the primary signal and
   * falls back to the text comparison only for legacy callers
   * that never supplied an id.
   */
  currentMessageId: string | null;
}

/**
 * React Hook for Text-to-Speech.
 * Supports Web Speech API (browser native) and OpenAI TTS API.
 */
export function useTTS(options: TTSOptions) {
  const [state, setState] = useState<TTSState>({
    isSpeaking: false,
    error: null,
    currentText: null,
    currentMessageId: null,
  });

  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);

  const speak = useCallback(
    async (text: string, messageId?: string) => {
      if (!text.trim()) return;

      setState({
        isSpeaking: true,
        error: null,
        currentText: text,
        currentMessageId: messageId ?? null,
      });

      // Broadcast to Overlay window for avatar lip-sync
      emit('avatar:speak', { text }).catch(() => {});

      const notifyTTSEnd = () => {
        setState({
          isSpeaking: false,
          error: null,
          currentText: null,
          currentMessageId: null,
        });
        // Broadcast TTS end so STT / wake-word can resume
        emit('avatar:stop').catch(() => {});
      };

      try {
        if (options.provider === 'web-speech-api') {
          // Browser native TTS
          speakWithWebSpeech(text, {
            rate: options.speed,
            onStart: () =>
              setState({
                isSpeaking: true,
                error: null,
                currentText: text,
                currentMessageId: messageId ?? null,
              }),
            onEnd: notifyTTSEnd,
            onError: (err) => {
              setState({
                isSpeaking: false,
                error: err.message,
                currentText: null,
                currentMessageId: null,
              });
              emit('avatar:stop').catch(() => {});
            },
          });
        } else {
          // API-based TTS (EdgeTTS, OpenAI, etc.)
          // Cancel any ongoing playback
          if (sourceNodeRef.current) {
            try {
              sourceNodeRef.current.stop();
            } catch {
              // Ignore stop errors
            }
            sourceNodeRef.current = null;
          }

          const audioBuffer = await synthesize(text, options);

          const audioContext = new AudioContext();
          audioContextRef.current = audioContext;

          const source = audioContext.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(audioContext.destination);
          sourceNodeRef.current = source;

          source.onended = () => {
            sourceNodeRef.current = null;
            notifyTTSEnd();
          };

          source.start();
        }
      } catch (e) {
        const error = e instanceof Error ? e.message : 'TTS failed';
        setState({
          isSpeaking: false,
          error,
          currentText: null,
          currentMessageId: null,
        });
        emit('avatar:stop').catch(() => {});
      }
    },
    [options]
  );

  const stop = useCallback(() => {
    // Stop browser speech
    stopSpeech();

    // Stop API-based playback
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }

    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }

    setState({
      isSpeaking: false,
      error: null,
      currentText: null,
      currentMessageId: null,
    });

    // Broadcast stop to Overlay window
    emit('avatar:stop').catch(() => {});
  }, []);

  return {
    ...state,
    speak,
    stop,
    availableVoices: getAvailableVoices(),
  };
}
