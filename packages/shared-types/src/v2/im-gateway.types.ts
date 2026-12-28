/**
 * IM Gateway Types — v2.6
 *
 * Unified IM adapter architecture. All IM platforms connect to ClawDao
 * via independent sidecar processes that speak the module bus protocol.
 *
 * Design principle: ClawDao is the message hub. No IM platform bypasses
 * the hub to talk directly to an agent.
 */

// ── Platform Types ──

export type IMGatewayPlatform =
  // 国内平台
  | 'wechat'
  | 'dingtalk'
  | 'feishu'
  | 'wechat-work'
  | 'qq'
  | 'yunxin'
  | 'xiaomifeng'
  | 'popo'
  | 'imap-mail'
  // 国际平台
  | 'telegram'
  | 'discord'
  | 'twitter';

export type IMGatewayStatus = 'stopped' | 'starting' | 'running' | 'error';

export type IMGatewayDmPolicy = 'open' | 'pairing' | 'allowlist' | 'disabled';
export type IMGatewayGroupPolicy = 'open' | 'allowlist' | 'disabled';

// ── Gateway Config ──

export interface IMGatewayConfig {
  /** Platform identifier */
  platform: IMGatewayPlatform;

  /** Whether this gateway is enabled (will auto-start on app launch) */
  enabled: boolean;

  /** Human-readable display name (optional, defaults to platform name) */
  displayName?: string;

  // ── Credentials ──
  /** Platform-specific credentials (token, appKey, clientId, etc.) */
  credentials: Record<string, string>;

  // ── Policy ──
  /** Direct message (DM) policy */
  dmPolicy: IMGatewayDmPolicy;
  /** Group chat policy */
  groupPolicy: IMGatewayGroupPolicy;
  /** Whitelist of allowed user IDs for DM */
  allowFrom: string[];
  /** Whitelist of allowed group IDs */
  groupAllowFrom: string[];

  // ── Behavior ──
  /** Auto-reply to messages */
  autoReply: boolean;
  /** Only respond when @mentioned in groups */
  mentionTrigger: boolean;

  // ── Advanced ──
  /** Platform-specific advanced config */
  advanced?: Record<string, unknown>;
}

// ── Gateway Instance (runtime state) ──

export interface IMGatewayInstance {
  platform: IMGatewayPlatform;
  status: IMGatewayStatus;

  // Process info
  pid?: number;
  startedAt?: string;
  stoppedAt?: string;

  // Activity
  lastError?: string;
  lastInboundAt?: string;
  lastOutboundAt?: string;

  // Account info (populated after login)
  accountInfo?: {
    accountId?: string;
    accountName?: string;
    botUsername?: string;
    [key: string]: unknown;
  };

  // Wechaty-specific: QR login status
  wechatyQrUrl?: string;
  wechatyLoginStatus?: 'waiting' | 'scanning' | 'confirming' | 'logged_in' | 'timeout';
}

// ── Bus Events (sent by Gateway sidecars) ──

export interface IMIncomingMessageEvent {
  type: 'im:incoming:message';
  data: {
    /** Platform identifier */
    platform: string;
    /** Unique message ID from the platform */
    messageId: string;
    /** Conversation ID (chat ID, room ID, etc.) */
    conversationId: string;
    /** Sender user ID */
    senderId: string;
    /** Sender display name */
    senderName?: string;
    /** Message content (plain text) */
    content: string;
    /** Chat type */
    chatType: 'direct' | 'group';
    /** Unix timestamp (ms) */
    timestamp: number;
    /** Group name (if chatType === 'group') */
    groupName?: string;
    /** Whether the message @mentions the bot */
    isMentioned?: boolean;
    /** Additional metadata (platform-specific) */
    metadata?: Record<string, unknown>;
  };
}

export interface IMOutgoingMessageEvent {
  type: 'im:outgoing:message';
  data: {
    platform: string;
    conversationId: string;
    content: string;
    /** Reply to a specific message (optional) */
    replyToMessageId?: string;
  };
}

// ── Sidecar ↔ Rust IPC Events ──

/** Event emitted by Wechaty sidecar to Rust */
export interface WechatySidecarEvent {
  type: 'qr' | 'login' | 'logout' | 'message' | 'error' | 'status';
  data: Record<string, unknown>;
}

/** Event emitted by Generic sidecar to Rust */
export interface GenericSidecarEvent {
  type: 'connected' | 'disconnected' | 'message' | 'error' | 'status';
  data: Record<string, unknown>;
}

// ── Default Configs ──

export const DEFAULT_DM_POLICY: IMGatewayDmPolicy = 'open';
export const DEFAULT_GROUP_POLICY: IMGatewayGroupPolicy = 'open';

export const DEFAULT_IM_GATEWAY_CONFIG: Omit<IMGatewayConfig, 'platform'> = {
  enabled: false,
  credentials: {},
  dmPolicy: DEFAULT_DM_POLICY,
  groupPolicy: DEFAULT_GROUP_POLICY,
  allowFrom: [],
  groupAllowFrom: [],
  autoReply: true,
  mentionTrigger: false,
};

// ── Platform Display Names ──

export const IM_PLATFORM_DISPLAY_NAMES: Record<IMGatewayPlatform, string> = {
  wechat: '微信',
  dingtalk: '钉钉',
  feishu: '飞书',
  'wechat-work': '企业微信',
  qq: 'QQ',
  yunxin: '网易云信',
  xiaomifeng: '小蜜蜂',
  popo: 'POPO',
  'imap-mail': '龙虾邮箱',
  telegram: 'Telegram',
  discord: 'Discord',
  twitter: 'X / Twitter',
};

// ── Platform Categories ──

export const IM_PLATFORM_CATEGORIES: Record<string, IMGatewayPlatform[]> = {
  domestic: ['wechat', 'dingtalk', 'feishu', 'wechat-work', 'qq', 'yunxin', 'xiaomifeng', 'popo', 'imap-mail'],
  international: ['telegram', 'discord', 'twitter'],
};

// ── Platform Icons (emoji) ──

export const IM_PLATFORM_ICONS: Record<IMGatewayPlatform, string> = {
  wechat: '💬',
  dingtalk: '🔷',
  feishu: '🔵',
  'wechat-work': '🟢',
  qq: '🐧',
  yunxin: '☁️',
  xiaomifeng: '🐝',
  popo: '💬',
  'imap-mail': '📧',
  telegram: '✈️',
  discord: '💬',
  twitter: '🐦',
};
