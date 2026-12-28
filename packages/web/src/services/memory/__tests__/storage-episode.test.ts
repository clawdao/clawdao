/**
 * services/memory/__tests__/storage-episode.test.ts — Layer 1.
 *
 * Locks the episode_v2 Tauri command shape.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { memoryStorage } from '../storage';
import { sampleEpisode, sampleEpisodeRecord } from './fixtures/memories';

beforeEach(() => mockInvoke.mockReset());

describe('memoryStorage episode ops', () => {
  it('upsertEpisode passes a snake_case record to episode_upsert', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.upsertEpisode(sampleEpisode);
    expect(mockInvoke).toHaveBeenCalledWith(
      'episode_upsert',
      { episode: expect.objectContaining({ id: 'ep-001', session_id: 'sess-001' }) },
    );
  });

  it('listAllEpisodes returns mapped domain episodes', async () => {
    mockInvoke.mockResolvedValue([sampleEpisodeRecord]);
    const result = await memoryStorage.listAllEpisodes();
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'ep-001',
      sessionId: 'sess-001',
      outcome: 'success',
    });
  });

  it('listEpisodesBySession passes the session id', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.listEpisodesBySession('sess-001');
    expect(mockInvoke).toHaveBeenCalledWith('episode_list_by_session', { sessionId: 'sess-001' });
  });

  it('deleteEpisode forwards the id', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.deleteEpisode('ep-001');
    expect(mockInvoke).toHaveBeenCalledWith('episode_delete', { id: 'ep-001' });
  });
});
