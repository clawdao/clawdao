import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type {
  TurnSnapshot,
  TurnState,
} from '@clawdao/shared-types';
import { TURN_TRANSITIONS } from '@clawdao/shared-types';

export type VoiceSessionState = 'inactive' | 'active' | 'sleeping';

export interface TurnStateData {
  turns: Record<string, TurnSnapshot>;
  voiceSessionState: VoiceSessionState;
  voiceSessionSource: 'stage' | 'overlay' | null;
}

const initialState: TurnStateData = {
  turns: {},
  voiceSessionState: 'inactive',
  voiceSessionSource: null,
};

function isValidTransition(from: TurnState, to: TurnState): boolean {
  const allowed = TURN_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

const turnSlice = createSlice({
  name: 'turn',
  initialState,
  reducers: {
    transitionState: (
      state,
      action: PayloadAction<{
        employeeId: string;
        from: TurnState;
        to: TurnState;
      }>
    ) => {
      const { employeeId, from, to } = action.payload;
      const current = state.turns[employeeId];
      if (!current) {
        console.warn(
          `[Turn] No turn found for employee ${employeeId}, skipping transition`
        );
        return;
      }
      if (!isValidTransition(from, to)) {
        console.warn(
          `[Turn] Invalid transition from ${from} to ${to} for employee ${employeeId}`
        );
        return;
      }
      state.turns[employeeId] = {
        ...current,
        state: to,
        updatedAt: new Date().toISOString(),
      };
    },
    resetTurn: (state, action: PayloadAction<string>) => {
      const employeeId = action.payload;
      if (state.turns[employeeId]) {
        state.turns[employeeId] = {
          ...state.turns[employeeId],
          state: 'IDLE',
          attempts: 0,
          lastError: undefined,
          updatedAt: new Date().toISOString(),
        };
      }
    },
    updateTurn: (state, action: PayloadAction<TurnSnapshot>) => {
      state.turns[action.payload.employeeId] = action.payload;
    },
    removeTurn: (state, action: PayloadAction<string>) => {
      delete state.turns[action.payload];
    },
    setVoiceSessionState: (
      state,
      action: PayloadAction<VoiceSessionState>
    ) => {
      state.voiceSessionState = action.payload;
    },
    setVoiceSessionSource: (
      state,
      action: PayloadAction<'stage' | 'overlay' | null>
    ) => {
      state.voiceSessionSource = action.payload;
    },
  },
});

export const { transitionState, resetTurn, updateTurn, removeTurn, setVoiceSessionState, setVoiceSessionSource } =
  turnSlice.actions;

// Selectors
export const selectTurn =
  (employeeId: string) => (state: RootState) =>
    state.turn.turns[employeeId] ?? null;

export const selectActiveTurns = (state: RootState) =>
  (Object.values(state.turn.turns) as TurnSnapshot[]).filter(
    (t) => t.state !== 'IDLE' && t.state !== 'ERROR'
  );

export const selectAllTurns = (state: RootState) => state.turn.turns;

export const selectVoiceSessionState = (state: RootState) =>
  state.turn.voiceSessionState;

export const selectVoiceSessionSource = (state: RootState) =>
  state.turn.voiceSessionSource;

export default turnSlice.reducer;
