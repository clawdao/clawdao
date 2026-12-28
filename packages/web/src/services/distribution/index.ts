import type { PlatformAdapter } from './platform-adapter';
import type {
  PlatformId, PlatformAccount, DistributionRequest,
  DistributionResult, DistTask,
} from './types';
import { bilibiliAdapter } from './adapters/bilibili';
import { youtubeAdapter } from './adapters/youtube';
import { douyinAdapter } from './adapters/douyin';
import { tiktokAdapter } from './adapters/tiktok';

// ── Adapter registry ──

const adapterRegistry = new Map<string, PlatformAdapter>();

/** Register a platform adapter */
export function registerAdapter(adapter: PlatformAdapter): void {
  adapterRegistry.set(adapter.id, adapter);
}

/** Get all registered adapters */
export function getAdapters(): PlatformAdapter[] {
  return Array.from(adapterRegistry.values());
}

/** Get a specific adapter */
export function getAdapter(platformId: string): PlatformAdapter | undefined {
  return adapterRegistry.get(platformId);
}

// Register built-in adapters
registerAdapter(bilibiliAdapter);
registerAdapter(youtubeAdapter);
registerAdapter(douyinAdapter);
registerAdapter(tiktokAdapter);

// ── Account management ──

const accounts: Map<string, PlatformAccount> = new Map();

export function saveAccount(account: PlatformAccount): void {
  accounts.set(account.id, account);
}

export function getAccount(id: string): PlatformAccount | undefined {
  return accounts.get(id);
}

export function listAccounts(): PlatformAccount[] {
  return Array.from(accounts.values());
}

export function deleteAccount(id: string): void {
  accounts.delete(id);
}

// ── Distribution ──

const taskHistory: DistTask[] = [];

/**
 * 发布视频到指定平台
 */
export async function distribute(request: DistributionRequest): Promise<DistTask> {
  const task: DistTask = {
    id: `dist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'distribution',
    request,
    results: [],
    status: 'pending',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  taskHistory.unshift(task);

  // If scheduled, keep as pending — scheduler handles it
  if (request.scheduleAt) {
    task.status = 'pending';
    task.updatedAt = new Date().toISOString();
    return task;
  }

  // Execute immediately
  return executeTask(task);
}

/**
 * 执行分发任务
 */
export async function executeTask(task: DistTask): Promise<DistTask> {
  task.status = 'processing';
  task.updatedAt = new Date().toISOString();

  const results: DistributionResult[] = [];

  for (const platformId of task.request.platforms) {
    const adapter = adapterRegistry.get(platformId);
    if (!adapter) {
      results.push({
        platform: platformId,
        success: false,
        error: `未注册的平台适配器: ${platformId}`,
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    // Find matching account
    const account = Array.from(accounts.values()).find(
      (a) => a.platform === platformId && a.verified,
    );
    if (!account) {
      results.push({
        platform: platformId,
        success: false,
        error: `未配置已验证的 ${adapter.displayName} 账号`,
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    try {
      const result = await adapter.upload(
        task.request.videoPath,
        task.request.metadata,
        account,
      );
      results.push(result);
    } catch (err) {
      results.push({
        platform: platformId,
        success: false,
        error: err instanceof Error ? err.message : '未知错误',
        timestamp: new Date().toISOString(),
      });
    }
  }

  task.results = results;
  const successCount = results.filter((r) => r.success).length;
  if (successCount === results.length) {
    task.status = 'completed';
  } else if (successCount > 0) {
    task.status = 'partial';
  } else {
    task.status = 'failed';
  }
  task.updatedAt = new Date().toISOString();
  return task;
}

/** 获取分发历史 */
export function getDistributionHistory(): DistTask[] {
  return taskHistory;
}
