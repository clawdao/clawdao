import type { TurnState } from './stage.types.js';

export interface TurnSnapshot {
  employeeId: string;
  state: TurnState;
  turnId: string;
  clientMsgId?: string;
  source?: 'voice' | 'text' | 'im';
  attempts: number;
  lastError?: string;
  updatedAt: string;
}

// Legal transition matrix: source → target
export const TURN_TRANSITIONS: Record<TurnState, TurnState[]> = {
  IDLE: ['LISTENING'],
  LISTENING: ['TRANSCRIBING', 'IDLE'],
  TRANSCRIBING: ['PROCESSING', 'LISTENING', 'IDLE'],
  PROCESSING: ['SPEAKING', 'IDLE', 'ERROR'],
  SPEAKING: ['INTERRUPTED', 'IDLE', 'ERROR'],
  INTERRUPTED: ['PROCESSING', 'IDLE', 'LISTENING'],
  ERROR: ['IDLE'],
};
