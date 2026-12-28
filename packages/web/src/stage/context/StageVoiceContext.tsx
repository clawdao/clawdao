import React, { createContext, useContext } from 'react';
import { useStageVoiceChat } from '../hooks/useStageVoiceChat';

export interface StageVoiceTtsHandle {
  isSpeaking: boolean;
  currentText: string | null;
  /**
   * v1.0.28+ bug 028 — messageId of the row currently being read
   * aloud (when the caller passed one to `speak()`). `MessageActions`
   * uses this to decide which row should show the "停止" state
   * instead of comparing by text. See hooks/useTTS.ts for the
   * full rationale and the legacy text-comparison fallback.
   */
  currentMessageId: string | null;
  speak: (text: string, messageId?: string) => Promise<void> | void;
  stop: () => void;
}

export interface StageVoiceContextValue {
  isVoiceActive: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  isWakeWordListening: boolean;
  interimTranscript: string;
  voiceTarget: string | null;
  takeoverTarget: string | null;
  startVoiceInput: (employeeId?: string) => Promise<void>;
  stopVoiceInput: () => void;
  sendTextInput: (text: string, employeeId?: string) => Promise<void>;
  takeover: (employeeId: string) => void;
  releaseTakeover: () => void;
  setVoiceTarget: (employeeId: string | null) => void;
  /**
   * v1.0.28+ bug 027 follow-up — the same `useTTS` instance that
   * drives the stage auto-read-aloud behaviour, exposed so any
   * chat surface (CEO chat, SessionPanel) can stop the current
   * utterance or queue a new one without spinning up a second
   * TTS provider. See useStageVoiceChat.ts for the §10 rationale.
   */
  tts: StageVoiceTtsHandle;
}

const StageVoiceContext = createContext<StageVoiceContextValue | null>(null);

export const StageVoiceProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const voiceChat = useStageVoiceChat();

  return (
    <StageVoiceContext.Provider value={voiceChat}>
      {children}
    </StageVoiceContext.Provider>
  );
};

export function useStageVoice(): StageVoiceContextValue {
  const ctx = useContext(StageVoiceContext);
  if (!ctx) {
    throw new Error('useStageVoice must be used within StageVoiceProvider');
  }
  return ctx;
}
