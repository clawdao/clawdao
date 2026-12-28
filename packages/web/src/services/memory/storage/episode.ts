/**
 * services/memory/storage/episode.ts — episodes_v2 CRUD.
 */

import { invoke } from '../../tauri';
import type { Episode } from '../types';
import { fromEpisodeRecord, toEpisodeRecord } from './converters';
import type { EpisodeRecord } from './wire';

export const episodeOps = {
  async upsert(episode: Episode): Promise<void> {
    await invoke('episode_upsert', { episode: toEpisodeRecord(episode) });
  },

  async listAll(): Promise<Episode[]> {
    const records = await invoke<EpisodeRecord[]>('episode_list_all');
    return records.map(fromEpisodeRecord);
  },

  async listBySession(sessionId: string): Promise<Episode[]> {
    const records = await invoke<EpisodeRecord[]>('episode_list_by_session', { sessionId });
    return records.map(fromEpisodeRecord);
  },

  async delete(id: string): Promise<void> {
    await invoke('episode_delete', { id });
  },
};
