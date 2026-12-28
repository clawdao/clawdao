/**
 * 多平台分发引擎 — 类型定义
 */

export type PlatformId =
  | 'douyin' | 'xiaohongshu' | 'kuaishou' | 'bilibili' | 'shipinhao'
  | 'youtube' | 'tiktok' | 'facebook' | 'instagram';

export type PublishAuthType = 'apiKey' | 'accessToken' | 'cookieSession' | 'oauth' | 'browserPluginSession';

export interface PlatformAccount {
  id: string;
  platform: PlatformId;
  label: string;
  /** API Key / OAuth token / Cookie — 加密存储；复杂社媒平台后续应使用 cookieSession/oauth/browserPluginSession */
  credentials: Record<string, string>;
  /** 凭证类型：MVP 支持 apiKey/accessToken/cookieSession，后续扩展 OAuth / 浏览器插件会话 */
  authType?: PublishAuthType;
  /** 是否验证通过 */
  verified: boolean;
  /** 平台自定义名称（如 "我的B站账号"） */
  displayName?: string;
}

export interface DistributionMetadata {
  title: string;
  description?: string;
  tags?: string[];
  /** 各平台额外参数（如 YouTube 的 category、B站的分区） */
  extra?: Record<string, string>;
}

export interface DistributionRequest {
  videoPath: string;
  platforms: PlatformId[];
  metadata: DistributionMetadata;
  scheduleAt?: string; // ISO 时间戳，定时发布
}

export interface DistributionResult {
  platform: PlatformId;
  success: boolean;
  /** 发布后的 URL */
  postUrl?: string;
  error?: string;
  /** 平台返回的原始响应 */
  rawResponse?: string;
  timestamp: string;
}

export interface DistTask {
  id: string;
  type: 'distribution';
  request: DistributionRequest;
  results: DistributionResult[];
  status: 'pending' | 'processing' | 'completed' | 'partial' | 'failed';
  createdAt: string;
  updatedAt: string;
}

/**
 * 视频发布审核结果
 * 适用于发布前的预检（标题合规性、封面敏感度等）
 */
export interface DistributionAuditResult {
  /** 是否通过审核 */
  passed: boolean;
  /** 审核状态 */
  status: 'pending' | 'passed' | 'warning' | 'rejected';
  /** 违规/警告原因列表 */
  issues: Array<{
    field: 'title' | 'description' | 'tags' | 'cover' | 'video';
    code: string;
    message: string;
    severity: 'error' | 'warning' | 'info';
  }>;
  /** 建议修改内容 */
  suggestions: Array<{
    field: 'title' | 'description' | 'tags' | 'cover';
    original: string;
    suggested: string;
    reason: string;
  }>;
  /** 各平台单独审核结果 */
  platformResults?: Partial<Record<PlatformId, {
    passed: boolean;
    issues: Array<{ code: string; message: string }>;
  }>>;
}
