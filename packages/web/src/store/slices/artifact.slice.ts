import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type { FsEntry } from './file.slice';

export interface ArtifactEntry {
  path: string;
  agentId: string;
  agentName: string;
  sessionId?: string;
  sessionTitle?: string;
  detectedAt: string;
  source: 'bus-event' | 'watcher' | 'manual';
  status: 'active' | 'archived';
}

export interface ArtifactState {
  entries: ArtifactEntry[];
  selectedAgentFilter: string | null;
  selectedSessionFilter: string | null;
}

const initialState: ArtifactState = {
  entries: [],
  selectedAgentFilter: null,
  selectedSessionFilter: null,
};

const artifactSlice = createSlice({
  name: 'artifact',
  initialState,
  reducers: {
    addArtifact(state, action: PayloadAction<ArtifactEntry>) {
      const idx = state.entries.findIndex((e) => e.path === action.payload.path);
      if (idx >= 0) {
        // Upsert: preserve existing fields if new payload omits them
        state.entries[idx] = { ...state.entries[idx], ...action.payload };
      } else {
        state.entries.push(action.payload);
      }
    },
    removeArtifact(state, action: PayloadAction<string>) {
      state.entries = state.entries.filter((e) => e.path !== action.payload);
    },
    setArtifactStatus(state, action: PayloadAction<{ path: string; status: 'active' | 'archived' }>) {
      const entry = state.entries.find((e) => e.path === action.payload.path);
      if (entry) {
        entry.status = action.payload.status;
      }
    },
    setAgentFilter(state, action: PayloadAction<string | null>) {
      state.selectedAgentFilter = action.payload;
    },
    setSessionFilter(state, action: PayloadAction<string | null>) {
      state.selectedSessionFilter = action.payload;
    },
    clearFilters(state) {
      state.selectedAgentFilter = null;
      state.selectedSessionFilter = null;
    },
  },
});

export const {
  addArtifact,
  removeArtifact,
  setArtifactStatus,
  setAgentFilter,
  setSessionFilter,
  clearFilters,
} = artifactSlice.actions;

export const selectArtifactState = (state: RootState) => state.artifact;
export const selectArtifactEntries = (state: RootState) => state.artifact.entries;

export const selectArtifactByPath = (path: string) => (state: RootState): ArtifactEntry | undefined =>
  state.artifact.entries.find((e: ArtifactEntry) => e.path === path);

export const selectArtifactsBySession = (sessionId: string) => (state: RootState): ArtifactEntry[] =>
  state.artifact.entries.filter((e: ArtifactEntry) => e.sessionId === sessionId);

export const selectArtifactsByAgent = (agentId: string) => (state: RootState): ArtifactEntry[] =>
  state.artifact.entries.filter((e: ArtifactEntry) => e.agentId === agentId);

export const selectUniqueAgents = (state: RootState): { agentId: string; agentName: string }[] => {
  const seen = new Map<string, string>();
  for (const e of state.artifact.entries) {
    if (!seen.has(e.agentId)) {
      seen.set(e.agentId, e.agentName);
    }
  }
  return Array.from(seen.entries()).map(([agentId, agentName]) => ({ agentId, agentName }));
};

export interface FsEntryWithProvenance extends FsEntry {
  sourceAgent?: string;
  sourceAgentName?: string;
  sourceSessionId?: string;
  sourceSessionTitle?: string;
  sourceDetectedAt?: string;
  sourceType?: 'bus-event' | 'watcher' | 'manual';
}

export const selectMergedEntries = (fsEntries: FsEntry[]) => (state: RootState): FsEntryWithProvenance[] => {
  const { entries, selectedAgentFilter, selectedSessionFilter } = state.artifact;

  // Build a map from artifact path to ArtifactEntry for fast lookup
  const artifactMap = new Map<string, ArtifactEntry>();
  for (const a of entries) {
    artifactMap.set(a.path, a);
  }

  // Merge provenance into each fs entry
  const merged = fsEntries.map((fs) => {
    const artifact = artifactMap.get(fs.path);
    if (artifact) {
      const enriched: FsEntryWithProvenance = {
        ...fs,
        sourceAgent: artifact.agentId,
        sourceAgentName: artifact.agentName,
        sourceSessionId: artifact.sessionId,
        sourceSessionTitle: artifact.sessionTitle,
        sourceDetectedAt: artifact.detectedAt,
        sourceType: artifact.source,
      };
      return enriched;
    }
    return fs as FsEntryWithProvenance;
  });

  // Apply provenance filters
  let filtered = merged;
  if (selectedAgentFilter) {
    filtered = filtered.filter((e) => e.sourceAgent === selectedAgentFilter);
  }
  if (selectedSessionFilter) {
    filtered = filtered.filter((e) => e.sourceSessionId === selectedSessionFilter);
  }

  return filtered;
};

export default artifactSlice.reducer;
