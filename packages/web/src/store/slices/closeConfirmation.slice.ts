/**
 * store/slices/closeConfirmation.slice.ts — Plan 045 (v1.0.29)
 *
 * Drives the "X 个会话正在运行,确定要退出吗?" confirmation dialog
 * that the Rust lifecycle layer emits when the user clicks the
 * window close button.
 *
 * Why Redux (instead of a useState in App.tsx)?
 *   - The dialog can be triggered by a Tauri event arriving while
 *     App is mid-render. A useState setter fired from an event
 *     handler during render is a no-op (React queues the update,
 *     but the render that was happening when the event arrived
 *     won't show it). Redux's reducer is callable from anywhere
 *     and the connected component re-renders on the next tick.
 *   - The state outlives component remounts (e.g. user opens the
 *     dialog, then quickly navigates between views). With a
 *     useState the dialog would unmount + the in-flight Tauri
 *     handshake would hang.
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export interface CloseConfirmationState {
  /** Active task count when the close was requested. `null` =
   *  no dialog showing. */
  activeCount: number | null;
}

const initialState: CloseConfirmationState = {
  activeCount: null,
};

export const closeConfirmationSlice = createSlice({
  name: 'closeConfirmation',
  initialState,
  reducers: {
    /** Called from `lifecycle/window-close.ts` when the Rust
     *  `app://close-requested` event arrives. The dialog reads
     *  `activeCount` to render the message and renders only when
     *  it's non-null. */
    request(state, action: PayloadAction<{ activeCount: number }>) {
      state.activeCount = action.payload.activeCount;
    },
    /** Called by every dialog button before invoking the
     *  `confirm_close_window` command — clears the slice so a
     *  next X click can re-trigger. */
    dismiss(state) {
      state.activeCount = null;
    },
  },
});

export const closeConfirmationReducer = closeConfirmationSlice.reducer;
