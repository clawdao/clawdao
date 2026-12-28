import { invoke } from './tauri';

// ── Types (mirrors Rust VoiceEntryRecord with serde camelCase) ──

export interface VoiceEntry {
  id: string;
  name: string;
  source: 'clone' | 'upload' | 'tts';
  filePath: string;
  fileSize: number;
  duration: number;
  sampleRate: number;
  format: string;
  modelName: string | null;
  seed: number | null;
  crossLingual: boolean;
  referenceText: string | null;
  associatedText: string | null;
  gender: string | null;
  language: string | null;
  style: string | null;    // JSON array string
  tags: string | null;     // JSON array string
  parentId: string | null;
  version: number;
  usageCount: number;
  lastUsedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export type VoiceEntryField = keyof VoiceEntry;

export type VoiceEntrySource = VoiceEntry['source'];

// ── Service ──

export const voiceLibrary = {
  /** Create a new voice entry. */
  async save(record: VoiceEntry): Promise<void> {
    await invoke('db_save_voice_entry', { record });
  },

  /** Update an existing voice entry. */
  async update(record: VoiceEntry): Promise<void> {
    await invoke('db_update_voice_entry', { record });
  },

  /** Get a single entry by ID. */
  async get(id: string): Promise<VoiceEntry | null> {
    return invoke<VoiceEntry | null>('db_get_voice_entry', { id });
  },

  /** List all entries (ordered by updatedAt DESC). */
  async list(): Promise<VoiceEntry[]> {
    return invoke<VoiceEntry[]>('db_list_voice_entries');
  },

  /** Delete an entry by ID. */
  async remove(id: string): Promise<void> {
    await invoke('db_delete_voice_entry', { id });
  },

  /** Search entries by name, tags, notes, or associatedText. */
  async search(query: string): Promise<VoiceEntry[]> {
    return invoke<VoiceEntry[]>('db_search_voice_entries', { query });
  },

  /** Filter entries by source type. */
  async listBySource(source: VoiceEntrySource): Promise<VoiceEntry[]> {
    return invoke<VoiceEntry[]>('db_list_voice_entries_by_source', { source });
  },
};
