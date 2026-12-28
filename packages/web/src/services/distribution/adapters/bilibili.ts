import type { PlatformAdapter } from '../platform-adapter';
import type { PlatformAccount, DistributionMetadata, DistributionResult } from '../types';

/**
 * B站 分发适配器
 * 使用 B站开放平台 API
 */
export const bilibiliAdapter: PlatformAdapter = {
  id: 'bilibili',
  displayName: 'B站',
  supportedFormats: ['mp4', 'flv'],
  maxFileSize: 8 * 1024 * 1024 * 1024, // 8GB

  async validate(account: PlatformAccount): Promise<boolean> {
    // TODO: 调用 B站 API 验证 Cookie/AccessKey
    // docs: https://openhome.bilibili.com/
    return !!account.credentials.accessKey;
  },

  async upload(
    videoPath: string,
    metadata: DistributionMetadata,
    account: PlatformAccount,
  ): Promise<DistributionResult> {
    try {
      // TODO: 实现 B站视频上传 API
      // 1. 预上传（获取 upload_id）
      // 2. 分片上传
      // 3. 完成上传 + 提交稿件

      console.log('[Bilibili] Upload not yet implemented:', { videoPath, metadata, account });
      return {
        platform: 'bilibili',
        success: false,
        error: 'B站适配器: 实现中',
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        platform: 'bilibili',
        success: false,
        error: err instanceof Error ? err.message : '未知错误',
        timestamp: new Date().toISOString(),
      };
    }
  },
};
