/**
 * Knowledge Base Redux Slice
 * Manages knowledge base list, selection, and indexing progress.
 * v1.0.3
 */

import { createSlice, createAsyncThunk, type PayloadAction } from '@reduxjs/toolkit';
import type { KnowledgeBase, KnowledgeDocument, IndexingProgress } from '@clawdao/shared-types';
import { invoke } from '@/services/tauri';

export interface KnowledgeBaseState {
  knowledgeBases: KnowledgeBase[];
  currentKnowledgeBaseId: string | null;
  documents: Record<string, KnowledgeDocument[]>; // kbId -> documents
  indexingProgress: Record<string, IndexingProgress>; // kbId -> progress
  loading: boolean;
  error: string | null;
}

const initialState: KnowledgeBaseState = {
  knowledgeBases: [],
  currentKnowledgeBaseId: null,
  documents: {},
  indexingProgress: {},
  loading: false,
  error: null,
};

// Async thunks
export const loadKnowledgeBases = createAsyncThunk(
  'knowledgeBase/loadKnowledgeBases',
  async () => {
    const result = await invoke<Array<{
      id: string;
      name: string;
      description: string;
      source_type: string;
      source_url: string | null;
      status: string;
      document_count: number;
      chunk_count: number;
      embedding_model: string;
      created_at: string;
      updated_at: string;
    }>>('kb_list');

    return result.map(kb => ({
      id: kb.id,
      name: kb.name,
      description: kb.description || undefined,
      sourceType: kb.source_type as 'url' | 'upload',
      sourceUrl: kb.source_url || undefined,
      status: kb.status as 'indexing' | 'ready' | 'error',
      documentCount: Number(kb.document_count),
      chunkCount: Number(kb.chunk_count),
      embeddingModel: kb.embedding_model,
      createdAt: new Date(kb.created_at).getTime(),
      updatedAt: new Date(kb.updated_at).getTime(),
    }));
  }
);

export const createKnowledgeBase = createAsyncThunk(
  'knowledgeBase/createKnowledgeBase',
  async (payload: { name: string; description?: string; sourceType: 'url' | 'upload'; sourceUrl?: string }) => {
    const id = `kb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    await invoke('kb_create', {
      kbId: id,
      name: payload.name,
      description: payload.description ?? null,
      sourceType: payload.sourceType,
      sourceUrl: payload.sourceUrl ?? null,
    });

    return {
      id,
      name: payload.name,
      description: payload.description,
      sourceType: payload.sourceType,
      sourceUrl: payload.sourceUrl,
      status: 'indexing' as const,
      documentCount: 0,
      chunkCount: 0,
      embeddingModel: 'text-embedding-3-small',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
);

export const deleteKnowledgeBase = createAsyncThunk(
  'knowledgeBase/deleteKnowledgeBase',
  async (id: string) => {
    await invoke('kb_delete', { id });
    return id;
  }
);

export const loadDocuments = createAsyncThunk(
  'knowledgeBase/loadDocuments',
  async (kbId: string) => {
    const result = await invoke<Array<{
      id: string;
      knowledge_base_id: string;
      file_name: string;
      file_path: string | null;
      file_type: string;
      content: string | null;
      metadata_json: string;
      chunk_count: number;
      created_at: string;
    }>>('kb_list_documents', { kbId });

    const docs = result.map(doc => ({
      id: doc.id,
      knowledgeBaseId: doc.knowledge_base_id,
      fileName: doc.file_name,
      filePath: doc.file_path || undefined,
      fileType: doc.file_type as import('@clawdao/shared-types').DocumentFileType,
      content: doc.content || undefined,
      metadata: JSON.parse(doc.metadata_json || '{}') as Record<string, unknown>,
      chunkCount: Number(doc.chunk_count),
      createdAt: new Date(doc.created_at).getTime(),
    }));

    return { kbId, documents: docs };
  }
);

const knowledgeBaseSlice = createSlice({
  name: 'knowledgeBase',
  initialState,
  reducers: {
    setCurrentKnowledgeBase(state, action: PayloadAction<string | null>) {
      state.currentKnowledgeBaseId = action.payload;
    },
    setIndexingProgress(state, action: PayloadAction<{ kbId: string; progress: IndexingProgress }>) {
      state.indexingProgress[action.payload.kbId] = action.payload.progress;
    },
    clearError(state) {
      state.error = null;
    },
  },
  extraReducers: builder => {
    builder
      // loadKnowledgeBases
      .addCase(loadKnowledgeBases.pending, state => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadKnowledgeBases.fulfilled, (state, action) => {
        state.knowledgeBases = action.payload;
        state.loading = false;
      })
      .addCase(loadKnowledgeBases.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to load knowledge bases';
      })
      // createKnowledgeBase
      .addCase(createKnowledgeBase.fulfilled, (state, action) => {
        state.knowledgeBases.unshift(action.payload);
        state.currentKnowledgeBaseId = action.payload.id;
      })
      // deleteKnowledgeBase
      .addCase(deleteKnowledgeBase.fulfilled, (state, action) => {
        state.knowledgeBases = state.knowledgeBases.filter(kb => kb.id !== action.payload);
        if (state.currentKnowledgeBaseId === action.payload) {
          state.currentKnowledgeBaseId = null;
        }
        delete state.documents[action.payload];
      })
      // loadDocuments
      .addCase(loadDocuments.fulfilled, (state, action) => {
        state.documents[action.payload.kbId] = action.payload.documents;
      });
  },
});

export const { setCurrentKnowledgeBase, setIndexingProgress, clearError } = knowledgeBaseSlice.actions;
export default knowledgeBaseSlice.reducer;
