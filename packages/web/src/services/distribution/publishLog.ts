/**
 * 发布记录服务 — 持久化到 localStore
 */

import { localStore } from '../store';
import type { PlatformId } from './types';

export type PublishLogStatus = 'pending' | 'processing' | 'success' | 'failed' | 'cancelled';

export interface PublishLogEntry {
  /**记录 ID */
  id: string;
  /** 目标平台 */
  platform: PlatformId;
  /** 视频文件路径 */
  videoPath: string;
  /** 视频标题 */
  title: string;
  /** 发布状态 */
  status: PublishLogStatus;
  /** 发布成功后的 URL */
  postUrl?: string;
  /** 错误信息 */
  error?: string;
  /** 发布时间 / 创建时间 */
  timestamp: string;
  /** 额外元数据 */
  metadata?: {
    description?: string;
    tags?: string[];
    coverPath?: string;
    scheduleAt?: string;
    accountId?: string;
    [key: string]: unknown;
  };
}

const STORE_KEY = 'aigc_publish_log_v1';

/** 从 localStore 加载所有记录 */
async function loadAll(): Promise<PublishLogEntry[]> {
  return (await localStore.getItem<PublishLogEntry[]>(STORE_KEY)) ?? [];
}

/** 持久化所有记录 */
async function persistAll(entries: PublishLogEntry[]): Promise<void> {
  await localStore.setItem(STORE_KEY, entries);
}

export const publishLog = {
  /**
   * 保存一条发布记录（新增或覆盖同 id）
   */
  async save(entry: PublishLogEntry): Promise<void> {
    const entries = await loadAll();
    const filtered = entries.filter((item) => item.id !== entry.id);
    await persistAll([entry, ...filtered]);
  },

  /**
   * 列出所有发布记录，按时间倒序
   */
  async list(): Promise<PublishLogEntry[]> {
    const entries = await loadAll();
    return entries.sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );
  },

  /**
   * 获取单条记录
   */
  async get(id: string): Promise<PublishLogEntry | null> {
    const entries = await loadAll();
    return entries.find((entry) => entry.id === id) ?? null;
  },

  /**
   * 删除一条记录
   */
  async delete(id: string): Promise<void> {
    const entries = await loadAll();
    await persistAll(entries.filter((entry) => entry.id !== id));
  },

  /**
   * 按平台筛选记录
   */
  async listByPlatform(platform: PlatformId): Promise<PublishLogEntry[]> {
    const entries = await loadAll();
    return entries.filter((entry) => entry.platform === platform);
  },

  /**
   * 按状态筛选记录
   */
  async listByStatus(status: PublishLogStatus): Promise<PublishLogEntry[]> {
    const entries = await loadAll();
    return entries.filter((entry) => entry.status === status);
  },

  /**
   * 清除所有记录（谨慎使用）
   */
  async clear(): Promise<void> {
    await persistAll([]);
  },
};