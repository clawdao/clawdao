import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
import type {
  Organization,
  OrgEdge,
  CreateOrgEdgeInput,
  UpdateOrgEdgeInput,
} from '@clawdao/shared-types';

export interface CreateOrgInput {
  name: string;
  description?: string;
  logoUrl?: string;
}

export interface UpdateOrgInput {
  id: string;
  name?: string;
  description?: string;
  logoUrl?: string;
}

export interface OrgState {
  currentOrg: Organization | null;
  organizations: Organization[];
  edges: OrgEdge[];
  edgesLoading: boolean;
  loading: boolean;
  error: string | null;
}

const initialState: OrgState = {
  currentOrg: null,
  organizations: [],
  edges: [],
  edgesLoading: false,
  loading: false,
  error: null,
};

export const createOrg = createAsyncThunk(
  'org/createOrg',
  async (input: CreateOrgInput, { rejectWithValue }) => {
    try {
      return await invoke<Organization>('org_create', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || (typeof err === 'string' ? err : String(err)) || 'Failed to create organization');
    }
  }
);

export const fetchOrg = createAsyncThunk(
  'org/fetchOrg',
  async (id: string, { rejectWithValue }) => {
    try {
      return await invoke<Organization>('org_get', { id });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch organization');
    }
  }
);

export const updateOrg = createAsyncThunk(
  'org/updateOrg',
  async (input: UpdateOrgInput, { rejectWithValue }) => {
    try {
      return await invoke<Organization>('org_update', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update organization');
    }
  }
);

export const fetchOrganizations = createAsyncThunk(
  'org/fetchOrganizations',
  async (_, { rejectWithValue }) => {
    try {
      return await invoke<Organization[]>('org_list');
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch organizations');
    }
  }
);

// ── OrgEdge Thunks (v2.4) ─────────────────────────────────────────

export const fetchOrgEdges = createAsyncThunk(
  'org/fetchOrgEdges',
  async (orgId: string, { rejectWithValue }) => {
    try {
      return await invoke<OrgEdge[]>('org_edge_list', { orgId });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch org edges');
    }
  }
);

export const createOrgEdge = createAsyncThunk(
  'org/createOrgEdge',
  async (input: CreateOrgEdgeInput, { rejectWithValue }) => {
    try {
      return await invoke<OrgEdge>('org_edge_create', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to create org edge');
    }
  }
);

export const updateOrgEdge = createAsyncThunk(
  'org/updateOrgEdge',
  async (input: UpdateOrgEdgeInput, { rejectWithValue }) => {
    try {
      return await invoke<OrgEdge>('org_edge_update', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update org edge');
    }
  }
);

export const deleteOrgEdge = createAsyncThunk(
  'org/deleteOrgEdge',
  async (id: string, { rejectWithValue }) => {
    try {
      await invoke<void>('org_edge_delete', { id });
      return id;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to delete org edge');
    }
  }
);

const orgSlice = createSlice({
  name: 'org',
  initialState,
  reducers: {
    setCurrentOrg: (state, action: PayloadAction<Organization | null>) => {
      state.currentOrg = action.payload;
    },
    setOrganizations: (state, action: PayloadAction<Organization[]>) => {
      state.organizations = action.payload;
    },
    clearCurrentOrg: (state) => {
      state.currentOrg = null;
    },
    // ── OrgEdge reducers (v2.4) ──
    setOrgEdges: (state, action: PayloadAction<OrgEdge[]>) => {
      state.edges = action.payload;
    },
    addOrgEdge: (state, action: PayloadAction<OrgEdge>) => {
      state.edges.push(action.payload);
    },
    updateOrgEdgeState: (state, action: PayloadAction<OrgEdge>) => {
      const idx = state.edges.findIndex((e) => e.id === action.payload.id);
      if (idx !== -1) {
        state.edges[idx] = action.payload;
      }
    },
    removeOrgEdge: (state, action: PayloadAction<string>) => {
      state.edges = state.edges.filter((e) => e.id !== action.payload);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(createOrg.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(createOrg.fulfilled, (state, action) => {
        state.loading = false;
        state.organizations.push(action.payload);
        state.currentOrg = action.payload;
      })
      .addCase(createOrg.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      .addCase(fetchOrg.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchOrg.fulfilled, (state, action) => {
        state.loading = false;
        state.currentOrg = action.payload;
      })
      .addCase(fetchOrg.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      .addCase(updateOrg.fulfilled, (state, action) => {
        const idx = state.organizations.findIndex(
          (o) => o.id === action.payload.id
        );
        if (idx !== -1) {
          state.organizations[idx] = action.payload;
        }
        if (state.currentOrg?.id === action.payload.id) {
          state.currentOrg = action.payload;
        }
      })
      .addCase(fetchOrganizations.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchOrganizations.fulfilled, (state, action) => {
        state.loading = false;
        state.organizations = action.payload;
      })
      .addCase(fetchOrganizations.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      // ── OrgEdge extraReducers (v2.4) ──
      .addCase(fetchOrgEdges.pending, (state) => {
        state.edgesLoading = true;
      })
      .addCase(fetchOrgEdges.fulfilled, (state, action) => {
        state.edgesLoading = false;
        state.edges = action.payload;
      })
      .addCase(fetchOrgEdges.rejected, (state) => {
        state.edgesLoading = false;
      })
      .addCase(createOrgEdge.fulfilled, (state, action) => {
        state.edges.push(action.payload);
      })
      .addCase(updateOrgEdge.fulfilled, (state, action) => {
        const idx = state.edges.findIndex((e) => e.id === action.payload.id);
        if (idx !== -1) {
          state.edges[idx] = action.payload;
        }
      })
      .addCase(deleteOrgEdge.fulfilled, (state, action) => {
        state.edges = state.edges.filter((e) => e.id !== action.payload);
      });
  },
});

export const { setCurrentOrg, setOrganizations, clearCurrentOrg, setOrgEdges, addOrgEdge, updateOrgEdgeState, removeOrgEdge } =
  orgSlice.actions;

// Selectors
export const selectCurrentOrg = (state: RootState) => state.org.currentOrg;
export const selectOrganizations = (state: RootState) => state.org.organizations;
export const selectOrgLoading = (state: RootState) => state.org.loading;

// ── OrgEdge Selectors (v2.4) ──
export const selectOrgEdges = (state: RootState) => state.org.edges;
export const selectOrgEdgesLoading = (state: RootState) => state.org.edgesLoading;
export const selectOrgEdgesByEmployee = (employeeId: string) => (state: RootState) =>
  state.org.edges.filter((e) => e.sourceEmployeeId === employeeId || e.targetEmployeeId === employeeId);

export default orgSlice.reducer;
