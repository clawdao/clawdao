import type { DistTask, DistributionRequest, DistributionResult, PlatformId } from './distribution/types';
import { distribute, getDistributionHistory } from './distribution/index';

export interface PublishExecutionInput {
  request: DistributionRequest;
  timeoutMs?: number;
  pollIntervalMs?: number;
  onProgress?: (progress: Array<{
    platform: PlatformId;
    status: 'pending' | 'processing' | 'success' | 'failed';
    error?: string;
  }>) => void;
}

export interface PublishExecutionOutput {
  task: DistTask;
  platforms: PlatformId[];
  postUrls: string[];
  rawResults: DistributionResult[];
}

function mapResults(task: DistTask): Array<{
  platform: PlatformId;
  status: 'pending' | 'processing' | 'success' | 'failed';
  error?: string;
}> {
  if (task.results.length === 0) {
    return task.request.platforms.map((platform) => ({ platform, status: 'pending' as const }));
  }
  return task.results.map((result) => ({
    platform: result.platform,
    status: result.success ? 'success' : result.error ? 'failed' : 'processing',
    error: result.error,
  }));
}

export async function runPublishExecution(input: PublishExecutionInput): Promise<PublishExecutionOutput> {
  const { request, pollIntervalMs = 1000, onProgress } = input;
  const task = await distribute(request);

  if (task.request.scheduleAt) {
    onProgress?.(mapResults(task));
    return {
      task,
      platforms: request.platforms,
      postUrls: [],
      rawResults: task.results,
    };
  }

  const startedAt = Date.now();
  const ABSOLUTE_DEADLINE = startedAt + 1_800_000; // 30 分钟绝对安全网
  const STALE_TIMEOUT = 60_000; // 60s 无任何状态变化 = 超时
  let lastStatusChangeAt = Date.now();
  let lastSnapshot: string | null = null;

  return new Promise((resolve) => {
    const poll = () => {
      const updated = getDistributionHistory();
      const found = updated.find((item) => item.id === task.id) || task;
      const progress = mapResults(found);
      onProgress?.(progress);

      // 检测状态变化：只要平台结果仍在变化，就不算 stale
      const snapshot = JSON.stringify(progress);
      if (snapshot !== lastSnapshot) {
        lastStatusChangeAt = Date.now();
        lastSnapshot = snapshot;
      }

      if (found.status !== 'pending' && found.status !== 'processing') {
        resolve({
          task: found,
          platforms: request.platforms,
          postUrls: found.results.map((result) => result.postUrl).filter(Boolean) as string[],
          rawResults: found.results,
        });
        return;
      }

      // · 只要发布状态持续变化，就不会超时 ·
      // 仅在连续 STALE_TIMEOUT 无任何平台状态变动时回收
      if (Date.now() - lastStatusChangeAt > STALE_TIMEOUT) {
        resolve({
          task: found,
          platforms: request.platforms,
          postUrls: found.results.map((result) => result.postUrl).filter(Boolean) as string[],
          rawResults: found.results,
        });
        return;
      }

      // 绝对安全网
      if (Date.now() >= ABSOLUTE_DEADLINE) {
        resolve({
          task: found,
          platforms: request.platforms,
          postUrls: found.results.map((result) => result.postUrl).filter(Boolean) as string[],
          rawResults: found.results,
        });
        return;
      }

      window.setTimeout(poll, pollIntervalMs);
    };

    poll();
  });
}
