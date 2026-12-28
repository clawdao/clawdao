/**
 * Tests for autoEditExecutor.task.ts — AutoEdit task executor delegation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock runAutoEditExecution before importing the task executor
const mockRunAutoEditExecution = vi.hoisted(() => vi.fn());
vi.mock('../autoEditExecutor', () => ({
  runAutoEditExecution: mockRunAutoEditExecution,
}));

import { autoEditTaskExecutor } from '../executors/autoEditExecutor.task';

// ── Fixtures ──

function createMockTask(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'autoEdit-test-task-1',
    taskType: 'autoEdit',
    content: 'Auto edit test',
    assignerId: 'tool',
    assigneeId: 'tool',
    priority: 'normal',
    status: 'pending',
    dependsOn: [],
    executionLogs: [],
    params: {
      sourcePath: '/tmp/test.mp4',
      draftMode: 'short',
      subtitleFormat: 'both',
      language: 'zh-CN',
      maxChars: 18,
      ...overrides,
    },
    createdAt: new Date().toISOString(),
  };
}

// ── Tests ──

describe('autoEditTaskExecutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunAutoEditExecution.mockResolvedValue({
      title: '测试标题',
      description: '测试描述',
      tags: ['AI剪辑', '测试'],
      coverPath: '/tmp/cover.png',
      videoPath: '/tmp/test.mp4',
      subtitles: [{ start: '00:00:00,000', end: '00:00:03,000', text: '测试字幕' }],
      transcript: '测试转写文本',
    });
  });

  it('is supported in all environments', () => {
    expect(autoEditTaskExecutor.isSupported()).toBe(true);
  });

  it('executes and delegates to runAutoEditExecution', async () => {
    const task = createMockTask();
    const onProgress = vi.fn();

    const result = await autoEditTaskExecutor.execute(task, onProgress);

    const callArg = mockRunAutoEditExecution.mock.calls[0][0];
    expect(callArg).toMatchObject({
      sourcePath: '/tmp/test.mp4',
      draftMode: 'short',
      subtitleFormat: 'both',
      language: 'zh-CN',
      maxChars: 18,
    });

    expect(result.success).toBe(true);
    expect(result.data).toBeDefined();
    expect(result.data!.title).toBe('测试标题');
    expect(result.data!.tags).toEqual(['AI剪辑', '测试']);
    expect(onProgress).toHaveBeenCalledWith(10, '开始自动剪辑...');
    expect(onProgress).toHaveBeenCalledWith(100, '自动剪辑完成');
  });

  it('handles execution failure gracefully', async () => {
    mockRunAutoEditExecution.mockRejectedValue(new Error('ASR connection failed'));

    const task = createMockTask();
    const result = await autoEditTaskExecutor.execute(task, vi.fn());

    expect(result.success).toBe(false);
    expect(result.error).toContain('ASR connection failed');
  });

  it('handles empty params gracefully', async () => {
    const task = createMockTask({ sourcePath: undefined });
    const result = await autoEditTaskExecutor.execute(task, vi.fn());

    expect(mockRunAutoEditExecution).toHaveBeenCalled();
    expect(result.success).toBe(true);
  });
});
