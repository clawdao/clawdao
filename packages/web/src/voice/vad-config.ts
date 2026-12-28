export interface VADConfig {
  silenceDurationMs: number;
  threshold: number;
  sensitivity: 'low' | 'normal' | 'high';
  minSpeechDurationMs?: number;
  maxSpeechDurationMs?: number;
  preSpeechPadMs?: number;
}

export type StageModeVADConfig = Record<string, VADConfig>;

/**
 * Per-stage-mode VAD (Voice Activity Detection) configuration presets.
 * These define how voice detection behaves in different stage modes.
 */
export const VAD_CONFIGS: StageModeVADConfig = {
  chat: {
    silenceDurationMs: 800,
    threshold: 0.04,
    sensitivity: 'normal',
    minSpeechDurationMs: 200,
    maxSpeechDurationMs: 30000,
    preSpeechPadMs: 300,
  },
  live: {
    silenceDurationMs: 400,
    threshold: 0.02,
    sensitivity: 'high',
    minSpeechDurationMs: 100,
    maxSpeechDurationMs: 60000,
    preSpeechPadMs: 200,
  },
  dev: {
    silenceDurationMs: 2000,
    threshold: 0.06,
    sensitivity: 'low',
    minSpeechDurationMs: 500,
    maxSpeechDurationMs: 120000,
    preSpeechPadMs: 500,
  },
  meeting: {
    silenceDurationMs: 600,
    threshold: 0.04,
    sensitivity: 'normal',
    minSpeechDurationMs: 150,
    maxSpeechDurationMs: 120000,
    preSpeechPadMs: 250,
  },
  focus: {
    silenceDurationMs: 5000,
    threshold: 0.08,
    sensitivity: 'low',
    minSpeechDurationMs: 1000,
    maxSpeechDurationMs: 300000,
    preSpeechPadMs: 800,
  },
};

/**
 * Get the VAD configuration for a given stage mode.
 * Falls back to 'chat' configuration if mode is not found.
 */
export function getVADConfig(mode: string): VADConfig {
  return VAD_CONFIGS[mode] || VAD_CONFIGS.chat;
}
