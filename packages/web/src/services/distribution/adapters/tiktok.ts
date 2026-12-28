import type { PlatformAdapter } from '../platform-adapter';
import type { PlatformAccount, DistributionMetadata, DistributionResult } from '../types';

/**
 * TikTok 分发适配器
 * 使用 TikTok Content Posting API
 */
export const tiktokAdapter: PlatformAdapter = {
  id: 'tiktok',
  displayName: 'TikTok',
  supportedFormats: ['mp4', 'mov'],
  maxFileSize: 512 * 1024 * 1024, // 512MB

  async validate(account: PlatformAccount): Promise<boolean> {
    // TODO: 调用 TikTok API 验证 access token
    // docs: https://developers.tiktok.com/
    return !!account.credentials.accessToken;
  },

  async upload(
    videoPath: string,
    metadata: DistributionMetadata,
    account: PlatformAccount,
  ): Promise<DistributionResult> {
    try {
      // TODO: 实现 TikTok 视频上传
      // 1. OAuth2 认证
      // 2. 发起上传请求
      // 3. 上传视频文件
      // 4. 设置标题、隐私等元数据

      console.log('[TikTok] Upload not yet implemented:', { videoPath, metadata, account });
      return {
        platform: 'tiktok',
        success: false,
        error: 'TikTok 适配器: 实现中',
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        platform: 'tiktok',
        success: false,
        error: err instanceof Error ? err.message : '未知错误',
        timestamp: new Date().toISOString(),
      };
    }
  },
};
