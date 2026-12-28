/**
 * Lip Sync Service
 * Analyzes audio waveform to generate viseme weights for avatar animation.
 */

export interface VisemeWeights {
  /** Mouth closed (e.g. 'm', 'b', 'p') */
  sil: number;
  /** Open mouth (e.g. 'a', 'ah') */
  aa: number;
  /** Wide mouth (e.g. 'e', 'eh') */
  ee: number;
  /** Rounded mouth (e.g. 'o', 'oh', 'u') */
  oo: number;
  /** Teeth visible (e.g. 'f', 'v') */
  ff: number;
  /** Tongue forward (e.g. 'th', 'l') */
  th: number;
}

const VISeme_PRESETS: Record<string, VisemeWeights> = {
  silence: { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
  a: { sil: 0, aa: 1, ee: 0, oo: 0, ff: 0, th: 0 },
  e: { sil: 0, aa: 0, ee: 1, oo: 0, ff: 0, th: 0 },
  o: { sil: 0, aa: 0, ee: 0, oo: 1, ff: 0, th: 0 },
  f: { sil: 0, aa: 0, ee: 0, oo: 0, ff: 1, th: 0 },
  th: { sil: 0, aa: 0, ee: 0, oo: 0, ff: 0, th: 1 },
};

/**
 * Analyze audio buffer and generate viseme weights.
 * Simplified implementation using volume envelope.
 */
export function analyzeAudio(
  audioBuffer: AudioBuffer,
  sampleWindowMs: number = 50
): Array<{ time: number; viseme: VisemeWeights }> {
  const data = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const samplesPerWindow = Math.floor((sampleWindowMs / 1000) * sampleRate);
  const results: Array<{ time: number; viseme: VisemeWeights }> = [];

  for (let i = 0; i < data.length; i += samplesPerWindow) {
    const window = data.slice(i, i + samplesPerWindow);
    const rms = Math.sqrt(window.reduce((sum, val) => sum + val * val, 0) / window.length);

    // Map RMS to viseme based on volume
    const volume = Math.min(rms * 5, 1); // Scale and clamp

    let viseme: VisemeWeights;
    if (volume < 0.1) {
      viseme = VISeme_PRESETS.silence;
    } else if (volume < 0.3) {
      viseme = { sil: 0.2, aa: 0, ee: volume, oo: 0, ff: 0, th: 0 };
    } else if (volume < 0.5) {
      viseme = { sil: 0, aa: volume * 0.5, ee: volume * 0.5, oo: 0, ff: 0, th: 0 };
    } else if (volume < 0.7) {
      viseme = { sil: 0, aa: volume, ee: 0, oo: 0, ff: 0, th: 0 };
    } else {
      viseme = { sil: 0, aa: volume * 0.7, ee: 0, oo: volume * 0.3, ff: 0, th: 0 };
    }

    results.push({
      time: i / sampleRate,
      viseme,
    });
  }

  return results;
}

/**
 * Map text phonemes to viseme weights.
 * Simplified rule-based mapping.
 */
export function textToViseme(text: string): VisemeWeights {
  const lower = text.toLowerCase().trim();
  if (!lower) return VISeme_PRESETS.silence;

  // Simple heuristic: look at first meaningful character
  const char = lower[0];

  if ('aeiou'.includes(char)) {
    if ('ae'.includes(char)) return { sil: 0, aa: 0.8, ee: 0.2, oo: 0, ff: 0, th: 0 };
    if ('oou'.includes(char)) return { sil: 0, aa: 0, ee: 0, oo: 0.9, ff: 0, th: 0 };
    return { sil: 0, aa: 0.9, ee: 0, oo: 0, ff: 0, th: 0 };
  }

  if ('bpfm'.includes(char)) return { sil: 0.2, aa: 0, ee: 0, oo: 0, ff: 0.8, th: 0 };
  if ('vw'.includes(char)) return { sil: 0.1, aa: 0, ee: 0, oo: 0.3, ff: 0.6, th: 0 };
  if ('th'.includes(char)) return { sil: 0, aa: 0, ee: 0, oo: 0, ff: 0, th: 1 };
  if ('lrdn'.includes(char)) return { sil: 0, aa: 0.3, ee: 0.5, oo: 0, ff: 0, th: 0.2 };

  return { sil: 0.3, aa: 0, ee: 0.4, oo: 0, ff: 0, th: 0.3 };
}

/**
 * Smooth viseme transitions.
 */
export function smoothVisemes(
  visemes: VisemeWeights[],
  windowSize: number = 3
): VisemeWeights[] {
  if (visemes.length <= windowSize) return visemes;

  const halfWindow = Math.floor(windowSize / 2);
  return visemes.map((_, i) => {
    const start = Math.max(0, i - halfWindow);
    const end = Math.min(visemes.length, i + halfWindow + 1);
    const window = visemes.slice(start, end);

    const avg = (key: keyof VisemeWeights) =>
      window.reduce((sum, v) => sum + v[key], 0) / window.length;

    return {
      sil: avg('sil'),
      aa: avg('aa'),
      ee: avg('ee'),
      oo: avg('oo'),
      ff: avg('ff'),
      th: avg('th'),
    };
  });
}
