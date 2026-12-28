/**
 * v1.0.23 — Provider 5-dim selection slice.
 *
 * Holds the user's per-capability provider pick: llm / omni / embedding /
 * tts / asr. Resolution logic (which provider actually handles a call) lives
 * in `selectProviderFor` from @clawdao/shared-utils; this slice only owns
 * the persisted state.
 *
 * Persistence: serialized into the existing settings table on every change
 * via `persistProviderSelection`. v1.0.23 keeps the legacy `providerId`
 * LLM-only field as `selection.llm` for backward compat.
 */

import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { ProviderCapability, ProviderSelection } from '@clawdao/shared-utils';
import { EMPTY_PROVIDER_SELECTION } from '@clawdao/shared-utils';
import type { RootState } from '../index';

export interface ProviderState {
  selection: ProviderSelection
  /** Per-capability selected model id (e.g. 'gpt-4o' for llm). */
  modelSelection: Partial<Record<ProviderCapability, string>>
  /** When true, show capability tab in Settings (UI gate). */
  enabled: ProviderCapability[]
}

const initialState: ProviderState = {
  selection: { ...EMPTY_PROVIDER_SELECTION },
  modelSelection: {},
  enabled: ['llm', 'tts', 'asr'], // omni/embedding hidden until v1.0.24/v1.0.25
};

export const providerSlice = createSlice({
  name: 'provider',
  initialState,
  reducers: {
    setCapabilityProvider(
      state,
      action: PayloadAction<{ capability: ProviderCapability; providerId: string }>,
    ) {
      state.selection[action.payload.capability] = action.payload.providerId
    },
    setCapabilityModel(
      state,
      action: PayloadAction<{ capability: ProviderCapability; modelId: string }>,
    ) {
      state.modelSelection[action.payload.capability] = action.payload.modelId
    },
    hydrateProvider(
      state,
      action: PayloadAction<{
        selection?: ProviderSelection
        modelSelection?: Partial<Record<ProviderCapability, string>>
      }>,
    ) {
      if (action.payload.selection) {
        state.selection = { ...EMPTY_PROVIDER_SELECTION, ...action.payload.selection }
      }
      if (action.payload.modelSelection) {
        state.modelSelection = { ...state.modelSelection, ...action.payload.modelSelection }
      }
    },
    setEnabledCapabilities(state, action: PayloadAction<ProviderCapability[]>) {
      state.enabled = action.payload
    },
    resetProviderState() {
      return initialState
    },
  },
});

export const {
  setCapabilityProvider,
  setCapabilityModel,
  hydrateProvider,
  setEnabledCapabilities,
  resetProviderState,
} = providerSlice.actions;

// Selectors

export const selectProviderSelection = (s: RootState): ProviderSelection =>
  (s as any).provider?.selection ?? EMPTY_PROVIDER_SELECTION;

export const selectProviderModelSelection = (
  s: RootState,
): Partial<Record<ProviderCapability, string>> =>
  (s as any).provider?.modelSelection ?? {};

export const selectEnabledCapabilities = (s: RootState): ProviderCapability[] =>
  (s as any).provider?.enabled ?? ['llm', 'tts', 'asr'];

export default providerSlice.reducer;

/**
 * Persistence helper: write the current selection to localStorage. Kept in
 * this file (not in store/index.ts) so the storage key lives next to the
 * slice it belongs to.
 */
const STORAGE_KEY = 'clawdao:provider-selection:v1';

export function persistProviderSelection(payload: {
  selection?: ProviderSelection;
  modelSelection?: Partial<Record<ProviderCapability, string>>;
}) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn('[provider] persistProviderSelection failed:', e);
  }
}
