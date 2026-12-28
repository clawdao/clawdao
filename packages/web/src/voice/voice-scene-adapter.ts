import type { SceneType } from '@clawdao/shared-types';
import { getVADConfig } from './vad-config';

export interface VoiceSceneParams {
  vadConfig: ReturnType<typeof getVADConfig>;
  ttsRate: number;
  interruptSensitivity: 'low' | 'normal' | 'high';
  autoTTS: boolean;
}

/**
 * Maps scene types to voice interaction parameters.
 * Controls TTS rate, interrupt behavior, and auto-TTS mode.
 */
const SCENE_VOICE_PARAMS: Record<SceneType, VoiceSceneParams> = {
  chat: {
    vadConfig: getVADConfig('chat'),
    ttsRate: 1.0,
    interruptSensitivity: 'normal',
    autoTTS: true,
  },
  live: {
    vadConfig: getVADConfig('live'),
    ttsRate: 1.1,
    interruptSensitivity: 'high',
    autoTTS: true,
  },
  dev: {
    vadConfig: getVADConfig('dev'),
    ttsRate: 0.9,
    interruptSensitivity: 'low',
    autoTTS: false,
  },
  meeting: {
    vadConfig: getVADConfig('meeting'),
    ttsRate: 1.0,
    interruptSensitivity: 'normal',
    autoTTS: true,
  },
  focus: {
    vadConfig: getVADConfig('focus'),
    ttsRate: 0.85,
    interruptSensitivity: 'low',
    autoTTS: false,
  },
  custom: {
    vadConfig: getVADConfig('chat'),
    ttsRate: 1.0,
    interruptSensitivity: 'normal',
    autoTTS: true,
  },
};

/**
 * Get voice parameters for a given scene type.
 */
export function getVoiceParamsForScene(scene: SceneType): VoiceSceneParams {
  return SCENE_VOICE_PARAMS[scene] || SCENE_VOICE_PARAMS.chat;
}
