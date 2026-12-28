/**
 * sessionToolsSlice — plan 039 (v1.0.29)
 *
 * Caches the `GET /api/employee/:id/tools` response per employee
 * so the CEO 老板页 can render a passive "extension tools" badge
 * without an HTTP round-trip per render. The slice is intentionally
 * thin — it's a cache, not the source of truth; the sidecar's
 * `launcher.ts` is the source of truth and the slice just memoises
 * the last successful fetch.
 *
 * Lifecycle:
 *   - `fetchSessionTools(employeeId)` thunk is called when the
 *     CEO session becomes active (e.g. on chat-panel mount) and
 *     whenever the user toggles a capability that changes the
 *     active tool set.
 *   - The slice stores the result keyed by employeeId.
 *   - The cache is invalidated by the `clearSessionTools` action
 *     on logout / session-switch (caller's responsibility to
 *     dispatch; the slice doesn't auto-detect either).
 *
 * Failure model:
 *   - The HTTP call always returns `{ tools: [] }` on error (see
 *     `gatewayService.getSessionTools`); the slice therefore never
 *     holds an "errored" state — it holds the empty list with a
 *     `lastFetchedAt: null` so the UI can render "tools unavailable".
 */
import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import {
  getSessionTools,
  type SessionToolInfo,
} from '../../services/http/gatewayService';

export interface SessionToolsEntry {
  tools: SessionToolInfo[];
  lastFetchedAt: number | null;
}

export interface SessionToolsState {
  /**
   * Keyed by `employeeId` (the same value passed to
   * `createAgentServerSession` — `'ceo'` for the CEO session, the
   * employee id for non-CEO sessions).
   */
  byEmployeeId: Record<string, SessionToolsEntry>;
}

const initialState: SessionToolsState = {
  byEmployeeId: {},
};

export const fetchSessionTools = createAsyncThunk<
  { employeeId: string; tools: SessionToolInfo[] },
  string
>(
  'sessionTools/fetch',
  async (employeeId) => {
    const { tools } = await getSessionTools(employeeId);
    return { employeeId, tools };
  },
);

const sessionToolsSlice = createSlice({
  name: 'sessionTools',
  initialState,
  reducers: {
    /**
     * Drop the cache entry for a single employee (used when
     * the user switches sessions or logs out).
     */
    clearSessionTools(state, action: PayloadAction<{ employeeId: string }>) {
      delete state.byEmployeeId[action.payload.employeeId];
    },
    /**
     * Drop the entire cache (e.g. on full app reset).
     */
    clearAllSessionTools(state) {
      state.byEmployeeId = {};
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchSessionTools.fulfilled, (state, action) => {
        state.byEmployeeId[action.payload.employeeId] = {
          tools: action.payload.tools,
          lastFetchedAt: Date.now(),
        };
      })
      .addCase(fetchSessionTools.rejected, (state, action) => {
        // plan 039 — never error out the chat surface on a
        // transient /api/employee/:id/tools failure. Keep the
        // last-known entry (or empty) and record the failure
        // time so the UI can show "tools unavailable".
        const employeeId = action.meta.arg;
        const existing = state.byEmployeeId[employeeId];
        state.byEmployeeId[employeeId] = {
          tools: existing?.tools ?? [],
          lastFetchedAt: null,
        };
      });
  },
});

export const { clearSessionTools, clearAllSessionTools } =
  sessionToolsSlice.actions;

export const selectSessionTools = (
  state: RootState,
  employeeId: string,
): SessionToolInfo[] => state.sessionTools.byEmployeeId[employeeId]?.tools ?? [];

export const selectSessionToolsFetchedAt = (
  state: RootState,
  employeeId: string,
): number | null => state.sessionTools.byEmployeeId[employeeId]?.lastFetchedAt ?? null;

export default sessionToolsSlice.reducer;
