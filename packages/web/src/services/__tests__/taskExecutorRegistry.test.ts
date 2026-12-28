import { describe, it, expect, vi, beforeEach } from 'vitest';
import { taskExecutorRegistry } from '../taskExecutorRegistry';
import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mockTask = (overrides: Partial<TaskItem> = {}): TaskItem => ({
  id: 'test-task-1',
  taskType: 'test',
  content: 'Test task',
  assignerId: 'user',
  assigneeId: 'test',
  priority: 'normal',
  status: 'pending',
  dependsOn: [],
  executionLogs: [],
  createdAt: new Date().toISOString(),
  ...overrides,
});

function createMockExecutor(name: string, supported = true, fail = false): TaskExecutor {
  return {
    name,
    isSupported: () => supported,
    async execute(_task, onProgress): Promise<TaskResult> {
      onProgress(50, 'executing...');
      if (fail) {
        return { success: false, error: `${name} failed` };
      }
      return { success: true, data: { result: `${name} done` } };
    },
    async cancel(_taskId: string) {
      /* no-op */
    },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('TaskExecutorRegistry', () => {
  beforeEach(() => {
    taskExecutorRegistry.clear();
  });

  describe('register / resolve', () => {
    it('registers and resolves an executor by taskType', () => {
      const executor = createMockExecutor('asr-executor');
      taskExecutorRegistry.register('asr', executor);
      expect(taskExecutorRegistry.resolve('asr')).toBe(executor);
    });

    it('returns null for unregistered taskType', () => {
      expect(taskExecutorRegistry.resolve('nonexistent')).toBeNull();
    });

    it('overwrites existing registration on duplicate taskType', () => {
      const e1 = createMockExecutor('executor-1');
      const e2 = createMockExecutor('executor-2');
      taskExecutorRegistry.register('test', e1);
      taskExecutorRegistry.register('test', e2); // overwrite
      expect(taskExecutorRegistry.resolve('test')).toBe(e2);
    });

    it('is case-sensitive for taskType', () => {
      const executor = createMockExecutor('asr-executor');
      taskExecutorRegistry.register('asr', executor);
      expect(taskExecutorRegistry.resolve('ASR')).toBeNull();
    });
  });

  describe('execute', () => {
    it('executes a registered executor and returns success', async () => {
      const executor = createMockExecutor('test-exec');
      taskExecutorRegistry.register('test', executor);

      const task = mockTask({ taskType: 'test' });
      const onProgress = vi.fn();
      const result = await taskExecutorRegistry.execute(task, onProgress);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ result: 'test-exec done' });
      expect(onProgress).toHaveBeenCalledWith(50, 'executing...');
    });

    it('returns error when no executor is registered', async () => {
      const task = mockTask({ taskType: 'unknown' });
      const result = await taskExecutorRegistry.execute(task, () => {});
      expect(result.success).toBe(false);
      expect(result.error).toContain('No executor registered');
    });

    it('returns error when executor is not supported', async () => {
      const executor = createMockExecutor('unsupported', false);
      taskExecutorRegistry.register('test', executor);

      const task = mockTask({ taskType: 'test' });
      const result = await taskExecutorRegistry.execute(task, () => {});

      expect(result.success).toBe(false);
      expect(result.error).toContain('not supported in current environment');
    });

    it('returns error when executor fails', async () => {
      const executor = createMockExecutor('failing', true, true);
      taskExecutorRegistry.register('test', executor);

      const task = mockTask({ taskType: 'test' });
      const result = await taskExecutorRegistry.execute(task, () => {});

      expect(result.success).toBe(false);
      expect(result.error).toBe('failing failed');
    });

    it('defaults taskType to "generic" when undefined', async () => {
      const executor = createMockExecutor('generic-exec');
      taskExecutorRegistry.register('generic', executor);

      const task = mockTask({ taskType: undefined });
      const result = await taskExecutorRegistry.execute(task, () => {});
      expect(result.success).toBe(true);
    });
  });

  describe('getSupportedExecutors', () => {
    it('returns only taskTypes whose executor is supported', () => {
      taskExecutorRegistry.register('supported', createMockExecutor('s1', true));
      taskExecutorRegistry.register('unsupported', createMockExecutor('u1', false));
      taskExecutorRegistry.register('also-supported', createMockExecutor('s2', true));

      const supported = taskExecutorRegistry.getSupportedExecutors();
      expect(supported).toContain('supported');
      expect(supported).toContain('also-supported');
      expect(supported).not.toContain('unsupported');
    });
  });

  describe('cancelTask', () => {
    it('calls cancel on the executor if implemented', async () => {
      const cancel = vi.fn();
      const executor: TaskExecutor = {
        name: 'cancellable',
        isSupported: () => true,
        async execute() {
          return { success: true };
        },
        cancel,
      };
      taskExecutorRegistry.register('cancellable', executor);
      await taskExecutorRegistry.cancelTask('task-1', 'cancellable');
      expect(cancel).toHaveBeenCalledWith('task-1');
    });

    it('does not throw when executor has no cancel method', async () => {
      taskExecutorRegistry.register('no-cancel', createMockExecutor('nc'));
      await expect(
        taskExecutorRegistry.cancelTask('task-1', 'no-cancel')
      ).resolves.toBeUndefined();
    });
  });
});
