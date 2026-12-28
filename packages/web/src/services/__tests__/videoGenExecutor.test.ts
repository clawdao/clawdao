/**
 * Tests for videoGenExecutor.ts -- capability dispatch in runVideoGenExecution.
 *
 * Verifies that:
 * - Entries with 'video-generation' capability route to callHailuoVideoModel
 *   (early return, bypasses modelRunner lifecycle entirely).
 * - Entries without 'video-generation' capability fall through to the
 *   existing callVideoModel / callRemoteVideoModel path.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Must mock store BEFORE the module under test is imported.
// Use vi.hoisted so the factory can reference these variables.
const mockGetState = vi.hoisted(() => vi.fn());
const mockCallHailuoVideoModel = vi.hoisted(() => vi.fn());
const mockCallVideoModel = vi.hoisted(() => vi.fn());
const mockCallRemoteVideoModel = vi.hoisted(() => vi.fn());

vi.mock('../../store', () => ({
  store: { getState: mockGetState },
}));

vi.mock('../modelRunner', () => ({
  modelRunner: {
    status: vi.fn().mockReturnValue({ status: 'running', port: 8765 }),
    findModel: vi.fn().mockReturnValue(true),
    start: vi.fn(),
    syncFromStore: vi.fn(),
  },
}));

vi.mock('../talkingHead', () => ({
  callVideoModel: mockCallVideoModel,
  callRemoteVideoModel: mockCallRemoteVideoModel,
  callHailuoVideoModel: mockCallHailuoVideoModel,
  VideoModelType: {},
}));

import { runVideoGenExecution, type VideoGenExecutionInput } from '../videoGenExecutor';

// ── Test fixtures ──

function baseInput(overrides: Partial<VideoGenExecutionInput> = {}): VideoGenExecutionInput {
  return {
    avatarPath: '/tmp/avatar.png',
    audioPath: '/tmp/audio.wav',
    videoModelId: 'test-model-1',
    qualityMode: 'normal',
    modelType: 'wav2lip',
    ...overrides,
  };
}

// ── Tests ──

describe('runVideoGenExecution capability dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('hailuo dispatch (video-generation capability)', () => {
    it('routes to callHailuoVideoModel for entries with video-generation capability', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'hailuo-1',
              name: 'MiniMax Hailuo',
              type: 'image',
              category: 'api',
              baseUrl: 'https://api.minimaxi.com',
              apiKey: 'test-key',
              capabilities: ['video-generation'],
              models: ['hailuo'],
              enabled: true,
            },
          ],
        },
      });

      mockCallHailuoVideoModel.mockResolvedValue({
        videoUrl: 'https://cdn.minimaxi.com/videos/result.mp4',
        duration: 6.0,
      });

      const result = await runVideoGenExecution(
        baseInput({ videoModelId: 'hailuo-1' }),
      );

      expect(mockCallHailuoVideoModel).toHaveBeenCalledTimes(1);
      expect(mockCallVideoModel).not.toHaveBeenCalled();
      expect(mockCallRemoteVideoModel).not.toHaveBeenCalled();
      expect(result.videoUrl).toBe('https://cdn.minimaxi.com/videos/result.mp4');
    });

    it('passes prompt, avatarPath, and modelParamValues to callHailuoVideoModel', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'hailuo-1',
              name: 'MiniMax Hailuo',
              type: 'image',
              category: 'api',
              baseUrl: 'https://api.minimaxi.com',
              apiKey: 'test-key',
              capabilities: ['video-generation'],
              models: ['hailuo'],
              enabled: true,
            },
          ],
        },
      });

      mockCallHailuoVideoModel.mockResolvedValue({
        videoUrl: 'https://cdn.minimaxi.com/videos/result.mp4',
      });

      await runVideoGenExecution(
        baseInput({
          videoModelId: 'hailuo-1',
          prompt: 'A cat dancing',
          avatarPath: '/images/cat.png',
          modelParamValues: { resolution: '720p', duration: '5' },
        }),
      );

      expect(mockCallHailuoVideoModel).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'hailuo-1' }),
        'A cat dancing',
        '/images/cat.png',
        { resolution: '720p', duration: '5' },
      );
    });

    it('passes empty string for prompt when not provided', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'hailuo-1',
              name: 'Hailuo',
              type: 'image',
              category: 'api',
              baseUrl: 'https://api.minimaxi.com',
              apiKey: 'key',
              capabilities: ['video-generation'],
              models: ['hailuo'],
              enabled: true,
            },
          ],
        },
      });

      mockCallHailuoVideoModel.mockResolvedValue({
        videoUrl: 'https://cdn.example.com/video.mp4',
      });

      await runVideoGenExecution(baseInput({ videoModelId: 'hailuo-1' }));

      expect(mockCallHailuoVideoModel).toHaveBeenCalledWith(
        expect.anything(),
        '',
        expect.anything(),
        expect.anything(),
      );
    });

    it('does NOT start modelRunner for hailuo entries', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'hailuo-1',
              name: 'Hailuo',
              type: 'image',
              category: 'api',
              baseUrl: 'https://api.minimaxi.com',
              apiKey: 'key',
              capabilities: ['video-generation'],
              models: ['hailuo'],
              enabled: true,
            },
          ],
        },
      });

      mockCallHailuoVideoModel.mockResolvedValue({
        videoUrl: 'https://cdn.example.com/video.mp4',
      });

      const { modelRunner } = await import('../modelRunner');

      await runVideoGenExecution(baseInput({ videoModelId: 'hailuo-1' }));

      expect(modelRunner.status).not.toHaveBeenCalled();
      expect(modelRunner.start).not.toHaveBeenCalled();
      expect(modelRunner.findModel).not.toHaveBeenCalled();
    });
  });

  describe('non-hailuo dispatch (fallback to existing path)', () => {
    it('routes entries WITHOUT video-generation to existing callVideoModel', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'local-vision-1',
              name: 'Wav2Lip',
              type: 'vision',
              category: 'local',
              localUrl: 'http://localhost:8000',
              capabilities: ['image-understanding'],
              models: [],
              enabled: true,
            },
          ],
        },
      });

      mockCallVideoModel.mockResolvedValue({
        videoUrl: 'http://localhost:8000/output.mp4',
      });

      const result = await runVideoGenExecution(
        baseInput({ videoModelId: 'local-vision-1' }),
      );

      expect(mockCallHailuoVideoModel).not.toHaveBeenCalled();
      expect(mockCallVideoModel).toHaveBeenCalledTimes(1);
      expect(result.videoUrl).toBe('http://localhost:8000/output.mp4');
    });

    it('routes entries with undefined/null capabilities to existing path', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'legacy-vision-1',
              name: 'Legacy Vision',
              type: 'vision',
              category: 'api',
              baseUrl: 'http://localhost:8000',
              // No capabilities field -- pre-migration format
              models: [],
              enabled: true,
            },
          ],
        },
      });

      mockCallVideoModel.mockResolvedValue({
        videoUrl: 'http://localhost:8000/output.mp4',
      });

      const result = await runVideoGenExecution(
        baseInput({ videoModelId: 'legacy-vision-1' }),
      );

      expect(mockCallHailuoVideoModel).not.toHaveBeenCalled();
      expect(mockCallVideoModel).toHaveBeenCalled();
      expect(result.videoUrl).toBe('http://localhost:8000/output.mp4');
    });

    it('routes entries with empty capabilities array to existing path', async () => {
      mockGetState.mockReturnValue({
        model: {
          entries: [
            {
              id: 'empty-cap-1',
              name: 'No Caps',
              type: 'vision',
              category: 'local',
              localUrl: 'http://localhost:8000',
              capabilities: [],
              models: [],
              enabled: true,
            },
          ],
        },
      });

      mockCallVideoModel.mockResolvedValue({
        videoUrl: 'http://localhost:8000/output.mp4',
      });

      const result = await runVideoGenExecution(
        baseInput({ videoModelId: 'empty-cap-1' }),
      );

      expect(mockCallHailuoVideoModel).not.toHaveBeenCalled();
      expect(mockCallVideoModel).toHaveBeenCalled();
    });
  });
});
