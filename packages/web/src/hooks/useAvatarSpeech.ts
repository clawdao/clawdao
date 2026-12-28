import { useState, useCallback, useRef, useEffect } from 'react';
import { textToViseme, type VisemeWeights } from '../services/lipSync';

export interface AvatarSpeechState {
  isSpeaking: boolean;
  viseme: VisemeWeights;
}

/**
 * React Hook for driving avatar speech animation.
 * Subscribes to TTS events and generates viseme weights for lip sync.
 */
export function useAvatarSpeech() {
  const [state, setState] = useState<AvatarSpeechState>({
    isSpeaking: false,
    viseme: { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
  });

  const animationRef = useRef<number | null>(null);
  const textQueueRef = useRef<string[]>([]);

  const speak = useCallback((text: string) => {
    // Split text into phoneme-like chunks
    const chunks = text.split(/\s+/).filter(Boolean);
    textQueueRef.current = chunks;

    setState({ isSpeaking: true, viseme: { sil: 0.2, aa: 0.8, ee: 0, oo: 0, ff: 0, th: 0 } });

    let index = 0;
    const animate = () => {
      if (index >= textQueueRef.current.length) {
        setState({
          isSpeaking: false,
          viseme: { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
        });
        return;
      }

      const chunk = textQueueRef.current[index];
      const viseme = textToViseme(chunk);
      setState({ isSpeaking: true, viseme });

      index++;
      // Each chunk displayed for ~150ms (simulated speech timing)
      animationRef.current = window.setTimeout(animate, 150) as unknown as number;
    };

    animate();
  }, []);

  const stop = useCallback(() => {
    if (animationRef.current) {
      clearTimeout(animationRef.current);
      animationRef.current = null;
    }
    textQueueRef.current = [];
    setState({
      isSpeaking: false,
      viseme: { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
    });
  }, []);

  useEffect(() => {
    return () => stop();
  }, [stop]);

  return {
    ...state,
    speak,
    stop,
  };
}
