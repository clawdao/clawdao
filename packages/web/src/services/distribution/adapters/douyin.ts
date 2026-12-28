import type { PlatformAdapter } from '../platform-adapter';
import type { PlatformAccount, DistributionMetadata, DistributionResult } from '../types';

/**
 * 抖音 分发适配器
 * 使用抖音开放平台 API
 */
export const douyinAdapter: PlatformAdapter = {
  id: 'douyin',
  displayName: '抖音',
  supportedFormats: ['mp4', 'mov'],
  maxFileSize: 4 * 1024 * 1024 * 1024, // 4GB

  async validate(account: PlatformAccount): Promise<boolean> {
    // TODO: 调用抖音 API 验证 AccessToken
    // docs: https://developer.open-douyin.com/
    return !!account.credentials.accessToken;
  },

  async upload(
    videoPath: string,
    metadata: DistributionMetadata,
    account: PlatformAccount,
  ): Promise<DistributionResult> {
    try {
      // TODO: 实现抖音视频上传 API
      // 1. OAuth2 认证
      // 2. 创建视频上传任务
      // 3. 分片上传
      // 4. 设置元数据（标题、描述、话题标签）

      console.log('[Douyin] Upload not yet implemented:', { videoPath, metadata, account });
      return {
        platform: 'douyin',
        success: false,
        error: '抖音适配器: 实现中',
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        platform: 'douyin',
        success: false,
        error: err instanceof Error ? err.message : '未知错误',
        timestamp: new Date().toISOString(),
      };
    }
  },
};
