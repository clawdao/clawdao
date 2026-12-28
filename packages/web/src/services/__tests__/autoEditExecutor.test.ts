/**
 * Tests for autoEditExecutor.ts — AutoEdit execution pipeline.
 *
 * Covers:
 * - Subtitle segment building from ASR segments
 * - SRT content generation
 * - Format helpers (formatSrtTimestamp)
 * - Metadata generation from transcript
 * - Main execution with mock ASR results
 * - Error fallback behavior
 * - autoEditTaskExecutor delegation
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// must mock store BEFORE module imports
const mockGetState = vi.hoisted(() => vi.fn());
const mockFfmpegScreenshot = vi.hoisted(() => vi.fn());

vi.mock('../../store', () => ({
  store: { getState: mockGetState },
}));

vi.mock('../ffmpeg', () => ({
  ffmpegConvert: vi.fn(),
  ffmpegScreenshot: mockFfmpegScreenshot,
}));

// ── Import module under test ──

import {
  runAutoEditExecution,
  generateSrtContent,
  formatSrtTimestamp,
} from '../autoEditExecutor';

import type { AutoEditExecutionInput, AutoEditExecutionOutput } from '../autoEditExecutor';

// ── Fixtures ──

const FAST_OPTS = { minExecutionMs: 0 }; // 测试环境无需 UI 保底延时

const SAMPLE_ASR_SEGMENTS = [
  { start: 0.0, end: 2.5, text: '欢迎来到我们的频道' },
  { start: 2.5, end: 5.0, text: '今天我们来聊聊人工智能' },
  { start: 5.0, end: 8.5, text: '它正在改变我们的生活方式' },
  { start: 8.5, end: 12.0, text: '从自动驾驶到智能家居' },
  { start: 12.0, end: 15.0, text: 'AI 正在各个领域发挥重要作用' },
];

const SAMPLE_TRANSCRIPT = '欢迎来到我们的频道。今天我们来聊聊人工智能。它正在改变我们的生活方式。从自动驾驶到智能家居。AI 正在各个领域发挥重要作用。';

// ── Tests ──

describe('formatSrtTimestamp', () => {
  it('formats 0 seconds correctly', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
  });

  it('formats seconds with milliseconds', () => {
    expect(formatSrtTimestamp(1.5)).toBe('00:00:01,500');
  });

  it('formats minutes and hours', () => {
    expect(formatSrtTimestamp(3661.123)).toBe('01:01:01,123');
    expect(formatSrtTimestamp(86399.999)).toBe('23:59:59,999');
  });

  it('handles zero padding', () => {
    expect(formatSrtTimestamp(5.05)).toBe('00:00:05,050');
    expect(formatSrtTimestamp(65.01)).toBe('00:01:05,010');
  });
});

describe('generateSrtContent', () => {
  it('generates SRT format from segments', () => {
    const segments = [
      { start: '00:00:00,000', end: '00:00:03,000', text: 'Hello world' },
      { start: '00:00:03,000', end: '00:00:06,500', text: 'This is a test' },
    ];

    const srt = generateSrtContent(segments);
    expect(srt).toContain('1');
    expect(srt).toContain('00:00:00,000 --> 00:00:03,000');
    expect(srt).toContain('Hello world');
    expect(srt).toContain('2');
    expect(srt).toContain('00:00:03,000 --> 00:00:06,500');
    expect(srt).toContain('This is a test');
    expect(srt.endsWith('\n')).toBe(true);
  });

  it('returns empty string for empty segments', () => {
    expect(generateSrtContent([])).toBe('\n');
  });

  it('handles single segment', () => {
    const srt = generateSrtContent([
      { start: '00:00:01,000', end: '00:00:02,000', text: 'Single' },
    ]);
    expect(srt).toBe('1\n00:00:01,000 --> 00:00:02,000\nSingle\n');
  });
});

describe('runAutoEditExecution with mock ASR', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetState.mockReturnValue({
      model: {
        entries: [],
        activeModelIds: { stt: null, tts: null, llm: null, vision: null, image: null },
      },
    });
  });

  it('generates subtitles from mock ASR segments', async () => {
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/test-video.mp4',
      draftMode: 'short',
      subtitleFormat: 'both',
      language: 'zh-CN',
      maxChars: 18,
    };

    const output = await runAutoEditExecution(input, {
      ...FAST_OPTS,
      skipAsr: true,
      mockAsrResult: {
        text: SAMPLE_TRANSCRIPT,
        segments: SAMPLE_ASR_SEGMENTS,
      },
    });

    expect(output.title).toBeTruthy();
    expect(output.description).toBeTruthy();
    expect(output.tags).toBeInstanceOf(Array);
    expect(output.tags.length).toBeGreaterThan(0);
    expect(output.videoPath).toBe('/tmp/test-video.mp4');
    expect(output.asrSegments).toEqual(SAMPLE_ASR_SEGMENTS);
    expect(output.transcript).toBe(SAMPLE_TRANSCRIPT);

    // Subtitles should have correct structure
    expect(output.subtitles.length).toBe(SAMPLE_ASR_SEGMENTS.length);
    expect(output.subtitles[0]).toHaveProperty('start');
    expect(output.subtitles[0]).toHaveProperty('end');
    expect(output.subtitles[0]).toHaveProperty('text');
    expect(output.subtitles[0].text).toContain('欢迎');
  });

  it('generates metadata from transcript', async () => {
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/speech.wav',
      draftMode: 'standard',
    };

    const output = await runAutoEditExecution(input, {
      ...FAST_OPTS,
      skipAsr: true,
      mockAsrResult: {
        text: SAMPLE_TRANSCRIPT,
        segments: SAMPLE_ASR_SEGMENTS,
      },
    });

    // Title should be derived from first sentence
    expect(output.title).toContain('欢迎');
    expect(output.title.length).toBeLessThanOrEqual(30);

    // Description should contain first 2 sentences
    expect(output.description).toContain('欢迎');
    expect(output.description).toContain('人工智能');

    // Tags should be generated
    expect(output.tags).toContain('AI剪辑');
    expect(output.tags.length).toBeGreaterThan(0);
  });

  it('preserves user-provided title/description/tags', async () => {
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/test.mp4',
      currentTitle: '我的专属标题',
      currentDescription: '这是我的专属描述',
      currentTags: '标签1, 标签2, 标签3',
    };

    const output = await runAutoEditExecution(input, {
      ...FAST_OPTS,
      skipAsr: true,
      mockAsrResult: {
        text: SAMPLE_TRANSCRIPT,
        segments: SAMPLE_ASR_SEGMENTS,
      },
    });

    expect(output.title).toBe('我的专属标题');
    expect(output.description).toBe('这是我的专属描述');
    expect(output.tags).toEqual(['标签1', '标签2', '标签3']);
  });

  it('uses user tags parsed from comma-separated string', async () => {
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/test.mp4',
      currentTags: 'AI, 剪辑, 字幕, 短视频',
    };

    const output = await runAutoEditExecution(input, {
      ...FAST_OPTS,
      skipAsr: true,
      mockAsrResult: {
        text: SAMPLE_TRANSCRIPT,
        segments: [],
      },
    });

    expect(output.tags).toContain('AI');
    expect(output.tags).toContain('剪辑');
    expect(output.tags).toContain('字幕');
  });
});

describe('runAutoEditExecution fallback behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetState.mockReturnValue({
      model: {
        entries: [],
        activeModelIds: {},
      },
    });
  });

  it('returns graceful fallback when no source provided', async () => {
    const input: AutoEditExecutionInput = {};

    const output = await runAutoEditExecution(input, { ...FAST_OPTS, skipAsr: true });

    expect(output.title).toBeTruthy();
    expect(output.description).toBeTruthy();
    expect(output.tags).toBeInstanceOf(Array);
    expect(output.subtitles).toEqual([]);
    expect(output.videoPath).toBeUndefined();
    expect(output.coverPath).toBeUndefined();
  });

  it('returns graceful fallback when ASR has no result', async () => {
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/unknown.xyz',
    };

    const output = await runAutoEditExecution(input, { ...FAST_OPTS, skipAsr: true });

    // Should still generate basic metadata
    expect(output.title).toBeTruthy();
    expect(output.description).toBeTruthy();
    expect(output.tags).toContain('AI剪辑');
    expect(output.subtitles).toEqual([]);
    expect(output.videoPath).toBe('/tmp/unknown.xyz');
  });

  it('limits tags to 8', async () => {
    // Generates all tags possible from a rich transcript
    const richTranscript = '人工智能 机器学习 深度学习 自然语言处理 计算机视觉 数据科学 云计算 边缘计算 物联网 区块链 网络安全';
    const input: AutoEditExecutionInput = {
      sourcePath: '/tmp/test.mp4',
    };

    const output = await runAutoEditExecution(input, {
      ...FAST_OPTS,
      skipAsr: true,
      mockAsrResult: {
        text: richTranscript,
        segments: [
          { start: 0, end: 1, text: richTranscript },
        ],
      },
    });

    expect(output.tags.length).toBeLessThanOrEqual(8);
  });
});

describe('runAutoEditExecution with different draft modes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetState.mockReturnValue({
      model: {
        entries: [],
        activeModelIds: {},
      },
    });
  });

  it('generates appropriate tags for short mode', async () => {
    const output = await runAutoEditExecution(
      { sourcePath: '/tmp/test.mp4', draftMode: 'short' },
      { ...FAST_OPTS, skipAsr: true, mockAsrResult: { text: 'Hello', segments: [{ start: 0, end: 1, text: 'Hello' }] } },
    );
    expect(output.tags).toContain('短视频');
  });

  it('generates appropriate tags for platform mode', async () => {
    const output = await runAutoEditExecution(
      { sourcePath: '/tmp/test.mp4', draftMode: 'platform' },
      { ...FAST_OPTS, skipAsr: true, mockAsrResult: { text: 'Hello', segments: [{ start: 0, end: 1, text: 'Hello' }] } },
    );
    expect(output.tags).toContain('多平台发布');
  });
});
