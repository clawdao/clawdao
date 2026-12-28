import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type { OrgNode, OrgEdge, EdgeType } from '../../features/org-editor/types';
import { orgTemplates as builtInTemplates } from '../../features/org-editor/data/orgTemplates';
import {
  loadCanvasData,
  saveCanvasData,
  syncNodePosition,
} from './orgEditor.thunks';

export interface UserOrgTemplate {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  nodes: OrgNode[];
  edges: OrgEdge[];
  isBuiltIn: false;
  createdAt: string;
  updatedAt: string;
}

export interface SavedOrg {
  id: string;
  name: string;
  nodes: OrgNode[];
  edges: OrgEdge[];
  status: 'idle' | 'active' | 'paused';
  createdAt: string;
  updatedAt: string;
}

export interface OrgEditorState {
  nodes: OrgNode[];
  edges: OrgEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  isLayoutLocked: boolean;
  viewport: { x: number; y: number; zoom: number };
  selectedEdgeType: EdgeType;
  savedOrgs: SavedOrg[];
  userTemplates: UserOrgTemplate[];
  currentOrgId: string | null;
  loading: boolean;
  error: string | null;
}

function loadSavedOrgsFromStorage(): SavedOrg[] {
  try {
    const raw = localStorage.getItem('clawdao_saved_orgs');
    if (raw) return JSON.parse(raw) as SavedOrg[];
  } catch { /* ignore */ }
  return [];
}

function loadUserTemplatesFromStorage(): UserOrgTemplate[] {
  try {
    const raw = localStorage.getItem('clawdao_user_org_templates');
    if (raw) return JSON.parse(raw) as UserOrgTemplate[];
  } catch { /* ignore */ }
  return [];
}

function saveOrgsToStorage(orgs: SavedOrg[]) {
  try {
    localStorage.setItem('clawdao_saved_orgs', JSON.stringify(orgs));
  } catch { /* ignore */ }
}

function saveUserTemplatesToStorage(templates: UserOrgTemplate[]) {
  try {
    localStorage.setItem('clawdao_user_org_templates', JSON.stringify(templates));
  } catch { /* ignore */ }
}

const initialState: OrgEditorState = {
  nodes: [],
  edges: [],
  selectedNodeId: null,
  selectedEdgeId: null,
  isLayoutLocked: false,
  viewport: { x: 0, y: 0, zoom: 1 },
  selectedEdgeType: 'hierarchy',
  savedOrgs: loadSavedOrgsFromStorage(),
  userTemplates: loadUserTemplatesFromStorage(),
  currentOrgId: null,
  loading: false,
  error: null,
};

const orgEditorSlice = createSlice({
  name: 'orgEditor',
  initialState,
  reducers: {
    setNodes: (state, action: PayloadAction<OrgNode[]>) => {
      state.nodes = action.payload;
    },
    addNode: (state, action: PayloadAction<OrgNode>) => {
      state.nodes.push(action.payload);
    },
    updateNode: (state, action: PayloadAction<{ id: string; updates: Partial<OrgNode> }>) => {
      const index = state.nodes.findIndex((n) => n.id === action.payload.id);
      if (index !== -1) {
        state.nodes[index] = { ...state.nodes[index], ...action.payload.updates };
      }
    },
    removeNode: (state, action: PayloadAction<string>) => {
      state.nodes = state.nodes.filter((n) => n.id !== action.payload);
      state.edges = state.edges.filter((e) => e.source !== action.payload && e.target !== action.payload);
    },
    setEdges: (state, action: PayloadAction<OrgEdge[]>) => {
      state.edges = action.payload;
    },
    addEdge: (state, action: PayloadAction<OrgEdge>) => {
      state.edges.push(action.payload);
    },
    updateEdge: (state, action: PayloadAction<{ id: string; updates: Partial<OrgEdge> }>) => {
      const index = state.edges.findIndex((e) => e.id === action.payload.id);
      if (index !== -1) {
        state.edges[index] = { ...state.edges[index], ...action.payload.updates };
      }
    },
    removeEdge: (state, action: PayloadAction<string>) => {
      state.edges = state.edges.filter((e) => e.id !== action.payload);
    },
    selectNode: (state, action: PayloadAction<string | null>) => {
      state.selectedNodeId = action.payload;
      state.selectedEdgeId = null;
    },
    selectEdge: (state, action: PayloadAction<string | null>) => {
      state.selectedEdgeId = action.payload;
      state.selectedNodeId = null;
    },
    toggleLayoutLock: (state) => {
      state.isLayoutLocked = !state.isLayoutLocked;
    },
    setViewport: (state, action: PayloadAction<{ x: number; y: number; zoom: number }>) => {
      state.viewport = action.payload;
    },
    setSelectedEdgeType: (state, action: PayloadAction<EdgeType>) => {
      state.selectedEdgeType = action.payload;
    },
    clearSelection: (state) => {
      state.selectedNodeId = null;
      state.selectedEdgeId = null;
    },
    resetEditor: (state) => {
      state.nodes = [];
      state.edges = [];
      state.selectedNodeId = null;
      state.selectedEdgeId = null;
      state.isLayoutLocked = false;
      state.viewport = { x: 0, y: 0, zoom: 1 };
      state.selectedEdgeType = 'hierarchy';
      state.currentOrgId = null;
    },
    saveCurrentOrg: (state, action: PayloadAction<{ name?: string }>) => {
      const name = action.payload.name || state.savedOrgs.find(o => o.id === state.currentOrgId)?.name || `组织 ${state.savedOrgs.length + 1}`;
      if (state.currentOrgId) {
        const idx = state.savedOrgs.findIndex((o) => o.id === state.currentOrgId);
        if (idx !== -1) {
          state.savedOrgs[idx] = {
            ...state.savedOrgs[idx],
            name,
            nodes: state.nodes,
            edges: state.edges,
            updatedAt: new Date().toISOString(),
          };
        } else {
          state.savedOrgs.push({
            id: state.currentOrgId,
            name,
            nodes: state.nodes,
            edges: state.edges,
            status: 'active',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }
      } else {
        const newId = `org-${Date.now()}`;
        state.currentOrgId = newId;
        state.savedOrgs.push({
          id: newId,
          name,
          nodes: state.nodes,
          edges: state.edges,
          status: 'active',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
      saveOrgsToStorage(state.savedOrgs);
    },
    loadSavedOrg: (state, action: PayloadAction<string>) => {
      const org = state.savedOrgs.find((o) => o.id === action.payload);
      if (org) {
        state.nodes = org.nodes;
        state.edges = org.edges;
        state.currentOrgId = org.id;
      }
    },
    deleteSavedOrg: (state, action: PayloadAction<string>) => {
      state.savedOrgs = state.savedOrgs.filter((o) => o.id !== action.payload);
      if (state.currentOrgId === action.payload) {
        state.currentOrgId = null;
        state.nodes = [];
        state.edges = [];
      }
      saveOrgsToStorage(state.savedOrgs);
    },
    renameSavedOrg: (state, action: PayloadAction<{ id: string; name: string }>) => {
      const org = state.savedOrgs.find((o) => o.id === action.payload.id);
      if (org) {
        org.name = action.payload.name;
        org.updatedAt = new Date().toISOString();
      }
      saveOrgsToStorage(state.savedOrgs);
    },
    updateSavedOrgStatus: (state, action: PayloadAction<{ id: string; status: SavedOrg['status'] }>) => {
      const org = state.savedOrgs.find((o) => o.id === action.payload.id);
      if (org) {
        org.status = action.payload.status;
        org.updatedAt = new Date().toISOString();
      }
      saveOrgsToStorage(state.savedOrgs);
    },
    setCurrentOrgId: (state, action: PayloadAction<string | null>) => {
      state.currentOrgId = action.payload;
    },
    // 用户自定义模板管理
    createOrgTemplate: (state, action: PayloadAction<{ name: string; description?: string; icon?: string; category?: string }>) => {
      const { name, description, icon, category } = action.payload;
      const tpl: UserOrgTemplate = {
        id: `user-tpl-${Date.now()}`,
        name,
        description: description ?? '',
        icon: icon ?? '🏢',
        category: category ?? 'custom',
        nodes: state.nodes,
        edges: state.edges,
        isBuiltIn: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.userTemplates.push(tpl);
      saveUserTemplatesToStorage(state.userTemplates);
    },
    deleteUserTemplate: (state, action: PayloadAction<string>) => {
      state.userTemplates = state.userTemplates.filter((t) => t.id !== action.payload);
      saveUserTemplatesToStorage(state.userTemplates);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadCanvasData.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadCanvasData.fulfilled, (state, action) => {
        state.loading = false;
        state.nodes = action.payload.nodes;
        state.edges = action.payload.edges;
      })
      .addCase(loadCanvasData.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string || 'Failed to load canvas data';
      })
      .addCase(saveCanvasData.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(saveCanvasData.fulfilled, (state) => {
        state.loading = false;
      })
      .addCase(saveCanvasData.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string || 'Failed to save canvas data';
      })
      .addCase(syncNodePosition.rejected, (_state, action) => {
        console.warn('syncNodePosition failed:', action.payload);
      });
  },
});

export const {
  setNodes,
  addNode,
  updateNode,
  removeNode,
  setEdges,
  addEdge,
  updateEdge,
  removeEdge,
  selectNode,
  selectEdge,
  toggleLayoutLock,
  setViewport,
  setSelectedEdgeType,
  clearSelection,
  resetEditor,
  saveCurrentOrg,
  loadSavedOrg,
  deleteSavedOrg,
  renameSavedOrg,
  updateSavedOrgStatus,
  setCurrentOrgId,
  createOrgTemplate,
  deleteUserTemplate,
} = orgEditorSlice.actions;

// Re-export thunks for convenience
export { loadCanvasData, saveCanvasData, syncNodePosition } from './orgEditor.thunks';

export const selectOrgEditorState = (state: RootState) => state.orgEditor;
export const selectNodes = (state: RootState) => state.orgEditor.nodes;
export const selectEdges = (state: RootState) => state.orgEditor.edges;
export const selectSelectedNodeId = (state: RootState) => state.orgEditor.selectedNodeId;
export const selectSelectedEdgeId = (state: RootState) => state.orgEditor.selectedEdgeId;
export const selectIsLayoutLocked = (state: RootState) => state.orgEditor.isLayoutLocked;
export const selectSelectedEdgeType = (state: RootState) => state.orgEditor.selectedEdgeType;
export const selectSavedOrgs = (state: RootState) => state.orgEditor.savedOrgs;
export const selectCurrentOrgId = (state: RootState) => state.orgEditor.currentOrgId;
export const selectUserTemplates = (state: RootState) => state.orgEditor.userTemplates;
export const selectAllTemplates = (state: RootState) => [...builtInTemplates, ...state.orgEditor.userTemplates];

export default orgEditorSlice.reducer;