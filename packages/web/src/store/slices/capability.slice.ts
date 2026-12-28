import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type {
  CapabilityDescriptor,
  CapabilityBinding,
} from '@clawdao/shared-types';

export interface CapabilityState {
  descriptors: CapabilityDescriptor[];
  bindings: CapabilityBinding[];
}

const initialState: CapabilityState = {
  descriptors: [],
  bindings: [],
};

const capabilitySlice = createSlice({
  name: 'capability',
  initialState,
  reducers: {
    registerCapability: (state, action: PayloadAction<CapabilityDescriptor>) => {
      const exists = state.descriptors.find(
        (d) => d.id === action.payload.id
      );
      if (!exists) {
        state.descriptors.push(action.payload);
      }
    },
    unregisterCapability: (state, action: PayloadAction<string>) => {
      state.descriptors = state.descriptors.filter(
        (d) => d.id !== action.payload
      );
      // Also remove any bindings for this capability
      state.bindings = state.bindings.filter(
        (b) => b.capabilityId !== action.payload
      );
    },
    bindCapability: (state, action: PayloadAction<CapabilityBinding>) => {
      const existing = state.bindings.findIndex(
        (b) =>
          b.employeeId === action.payload.employeeId &&
          b.capabilityId === action.payload.capabilityId
      );
      if (existing !== -1) {
        state.bindings[existing] = action.payload;
      } else {
        state.bindings.push(action.payload);
      }
    },
    unbindCapability: (
      state,
      action: PayloadAction<{ employeeId: string; capabilityId: string }>
    ) => {
      state.bindings = state.bindings.filter(
        (b) =>
          !(
            b.employeeId === action.payload.employeeId &&
            b.capabilityId === action.payload.capabilityId
          )
      );
    },
    setCapabilityBindings: (
      state,
      action: PayloadAction<CapabilityBinding[]>
    ) => {
      state.bindings = action.payload;
    },
  },
});

export const {
  registerCapability,
  unregisterCapability,
  bindCapability,
  unbindCapability,
  setCapabilityBindings,
} = capabilitySlice.actions;

// Selectors
export const selectAllDescriptors = (state: RootState) =>
  state.capability.descriptors;
export const selectAllBindings = (state: RootState) =>
  state.capability.bindings;
export const selectCapabilitiesByEmployee =
  (employeeId: string) => (state: RootState) =>
    state.capability.bindings.filter((b) => b.employeeId === employeeId);

export const selectDescriptorById =
  (id: string) => (state: RootState) =>
    state.capability.descriptors.find((d) => d.id === id);

export default capabilitySlice.reducer;
