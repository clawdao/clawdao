import type { PlatformAccount, DistributionMetadata, DistributionResult } from './types';

/**
 * 平台分发适配器接口
 * 每个平台独立实现此接口
 */
export interface PlatformAdapter {
  /** 平台唯一标识 */
  id: string;

  /** 平台显示名称 */
  displayName: string;

  /** 支持的视频格式 */
  supportedFormats: string[];

  /** 最大视频大小 (bytes) */
  maxFileSize: number;

  /** 验证账号凭证是否有效 */
  validate(account: PlatformAccount): Promise<boolean>;

  /** 发布视频 */
  upload(
    videoPath: string,
    metadata: DistributionMetadata,
    account: PlatformAccount,
  ): Promise<DistributionResult>;
}
