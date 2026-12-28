/**
 * IM Platform Metadata — single source of truth for display name /
 * icon / connection instructions of every IM channel ClawDao supports.
 *
 * Extracted from `stage/components/ImSettingsTab.tsx` in v1.0.31 so:
 *   1. The settings panel can keep its existing UI
 *   2. Non-UI code (imRouter / imSessionService / SessionPanel) can
 *      look up "feishu → 飞书" / "wechat-work → 企业微信" without
 *      pulling in a settings component (which is a heavyweight
 *      `stage/components/*` import that depends on Redux store +
 *      Tauri invoke + several QR-panel subcomponents)
 *   3. AGENTS.md §10 "单一机制" — one platform list, not two
 *
 * Two helper entry points:
 *   - `getPlatformDisplayName(platformId)` — returns the Chinese
 *     label. Falls back to the platform id itself if unknown so
 *     forward-compat with newer platforms doesn't show blank.
 *   - `getPlatformIcon(platformId)` — emoji badge next to the name
 *     in the "来自：xxx" label, matching the settings panel list.
 *
 * The platform list is intentionally a copy of the one in
 * `ImSettingsTab.tsx` (kept in sync via this file's exports). The
 * settings panel re-imports `IM_PLATFORM_CONFIGS` from here, so the
 * UI and the runtime agree on the catalog.
 */
import type { IMChannelType } from '@clawdao/shared-types';

export interface ImPlatformConfig {
  type: IMChannelType;
  category: 'domestic' | 'international';
  name: string;
  icon: string;
  logoUrl: string;
  description: string;
  connectButtonText: string;
  steps: string[];
  configManualUrl: string;
  supportsTestConnectivity: boolean;
  advancedFields: string[];
  hasQrLogin: boolean;
}

export const IM_PLATFORM_CONFIGS: ImPlatformConfig[] = [
  // ── 国内平台 ──
  {
    type: 'wechat',
    category: 'domestic',
    name: '微信',
    icon: '💬',
    logoUrl: '/assets/icons/im/wechat.svg',
    description: '使用微信扫描二维码，连接微信 IM 机器人',
    connectButtonText: '扫码连接微信',
    steps: ['点击「扫码登录」获取微信访问令牌', '使用微信扫描二维码并在手机上确认', '点击「启动微信连接」开始接收微信消息'],
    configManualUrl: 'https://docs.clawdao.app/im/wechat',
    supportsTestConnectivity: false,
    advancedFields: ['mentionTrigger'],
    hasQrLogin: true,
  },
  {
    type: 'dingtalk',
    category: 'domestic',
    name: '钉钉',
    icon: '🔷',
    logoUrl: '/assets/icons/im/dingtalk.svg',
    description: '连接钉钉群机器人，实现群内 AI 对话',
    connectButtonText: '配置钉钉机器人',
    steps: ['点击「扫码配置钉钉」按钮', '使用钉钉扫描二维码完成授权', '系统自动获取 Client ID 和 Secret'],
    configManualUrl: 'https://docs.clawdao.app/im/dingtalk',
    supportsTestConnectivity: true,
    advancedFields: ['webhookUrl', 'apiSecret', 'mentionTrigger'],
    hasQrLogin: true,
  },
  {
    type: 'feishu',
    category: 'domestic',
    name: '飞书',
    icon: '🔵',
    logoUrl: '/assets/icons/im/feishu.svg',
    description: '连接飞书企业自建应用机器人',
    connectButtonText: '配置飞书机器人',
    steps: ['点击「扫码配置飞书」按钮', '使用飞书扫描二维码完成授权', '系统自动获取 App ID 和 Secret'],
    configManualUrl: 'https://docs.clawdao.app/im/feishu',
    supportsTestConnectivity: true,
    advancedFields: ['appId', 'apiSecret', 'encryptKey', 'verificationToken'],
    hasQrLogin: true,
  },
  {
    type: 'wechat-work',
    category: 'domestic',
    name: '企业微信',
    icon: '🟢',
    logoUrl: '/assets/icons/im/wechat-work.svg',
    description: '连接企业微信智能机器人，实现企业内部 AI 助手（WebSocket 长连接，无需公网）',
    connectButtonText: '扫码配置企业微信',
    steps: ['点击「扫码配置企业微信」按钮', '使用企业微信扫描二维码完成授权', '系统自动获取 Bot ID 和 Secret'],
    configManualUrl: 'https://docs.clawdao.app/im/wechat-work',
    supportsTestConnectivity: true,
    advancedFields: ['secret'],
    hasQrLogin: true,
  },
  {
    type: 'qq',
    category: 'domestic',
    name: 'QQ',
    icon: '🐧',
    logoUrl: '/assets/icons/im/qq.svg',
    description: '连接 QQ 机器人，实现 QQ 群/私聊 AI 对话',
    connectButtonText: '配置 QQ 机器人',
    steps: ['前往 QQ 开放平台注册 Bot 账号', '获取 Bot App ID 和 Token', '完成配置后启用消息监听'],
    configManualUrl: 'https://docs.clawdao.app/im/qq',
    supportsTestConnectivity: true,
    advancedFields: ['appId', 'token', 'sandbox'],
    hasQrLogin: false,
  },
  {
    type: 'yunxin',
    category: 'domestic',
    name: '云信',
    icon: '☁️',
    logoUrl: '/assets/icons/im/yunxin.svg',
    description: '连接网易云信 IM，实现即时通讯 AI 对话',
    connectButtonText: '配置网易云信',
    steps: ['点击「扫码配置云信」按钮', '使用网易云信 App 扫描二维码', '系统自动获取 App Key 和 IM 账号'],
    configManualUrl: 'https://docs.clawdao.app/im/yunxin',
    supportsTestConnectivity: true,
    advancedFields: ['appId', 'apiSecret', 'baseUrl'],
    hasQrLogin: true,
  },
  {
    type: 'xiaomifeng',
    category: 'domestic',
    name: '小蜜蜂',
    icon: '🐝',
    logoUrl: '/assets/icons/im/xiaomifeng.svg',
    description: '连接小蜜蜂企业通讯平台',
    connectButtonText: '配置小蜜蜂',
    steps: ['联系小蜜蜂商务获取企业账号', '获取 API 凭证并填入下方', '完成 webhook 回调配置'],
    configManualUrl: 'https://docs.clawdao.app/im/xiaomifeng',
    supportsTestConnectivity: false,
    advancedFields: ['webhookUrl', 'apiSecret'],
    hasQrLogin: false,
  },
  {
    type: 'popo',
    category: 'domestic',
    name: 'POPO',
    icon: '💬',
    logoUrl: '/assets/icons/im/popo.svg',
    description: '连接网易 POPO 即时通讯',
    connectButtonText: '配置网易 POPO',
    steps: ['点击「扫码配置 POPO」按钮', '使用 POPO 扫描二维码完成授权', '系统自动获取 App Key、Secret 和 AES Key'],
    configManualUrl: 'https://docs.clawdao.app/im/popo',
    supportsTestConnectivity: true,
    advancedFields: ['webhookUrl', 'apiSecret'],
    hasQrLogin: true,
  },
  {
    type: 'imap-mail',
    category: 'domestic',
    name: 'IMAP 邮箱',
    icon: '📧',
    logoUrl: '/assets/icons/im/imap-mail.svg',
    description: '通过 IMAP/SMTP 连接任意邮箱，实现邮件自动收发与 AI 回复',
    connectButtonText: '配置 IMAP 邮箱',
    steps: ['在邮箱设置中开启 IMAP/SMTP 并生成授权码', '输入邮箱地址与授权码', '配置自动回复与轮询规则'],
    configManualUrl: 'https://docs.clawdao.app/im/imap-mail',
    supportsTestConnectivity: true,
    advancedFields: ['imapHost', 'smtpHost', 'pollInterval'],
    hasQrLogin: false,
  },

  // ── 国际平台（v1.0.27-pi：暂未开发链接，先注释不删除，后续再补）──
  // {
  //   type: 'telegram',
  //   category: 'international',
  //   name: 'Telegram',
  //   icon: '✈️',
  //   logoUrl: '/assets/icons/im/telegram.svg',
  //   description: '连接 Telegram Bot，实现 Telegram 群组/私聊 AI 对话',
  //   connectButtonText: '配置 Telegram Bot',
  //   steps: ['在 @BotFather 中创建新 Bot', '复制 Bot Token 并粘贴到下方', '设置 Webhook 或轮询模式'],
  //   configManualUrl: 'https://docs.clawdao.app/im/telegram',
  //   supportsTestConnectivity: true,
  //   advancedFields: ['userId'],
  //   hasQrLogin: false,
  // },
  // {
  //   type: 'discord',
  //   category: 'international',
  //   name: 'Discord',
  //   icon: '💬',
  //   logoUrl: '/assets/icons/im/discord.svg',
  //   description: '连接 Discord Bot，实现 Discord 服务器 AI 对话',
  //   connectButtonText: '配置 Discord Bot',
  //   steps: ['前往 Discord Developer Portal 创建 Application', '在 Bot 页面获取 Token 并粘贴到下方', '邀请 Bot 加入你的服务器并授权权限'],
  //   configManualUrl: 'https://docs.clawdao.app/im/discord',
  //   supportsTestConnectivity: true,
  //   advancedFields: ['mentionTrigger'],
  //   hasQrLogin: false,
  // },
  // {
  //   type: 'twitter',
  //   category: 'international',
  //   name: 'X / Twitter',
  //   icon: '🐦',
  //   logoUrl: '/assets/icons/im/twitter.svg',
  //   description: '连接 X API，实现自动回复推文和提及',
  //   connectButtonText: '配置 X API',
  //   steps: ['前往 Twitter Developer Portal 创建项目', '生成 Bearer Token / API Key 并填入下方', '设置自动回复或推文发布规则'],
  //   configManualUrl: 'https://docs.clawdao.app/im/twitter',
  //   supportsTestConnectivity: true,
  //   advancedFields: ['userId'],
  //   hasQrLogin: false,
  // },
];

/**
 * Map a `IMChannelType` id to the user-facing Chinese label.
 * Returns the raw id when unknown so a forward-compat platform
 * (added after this bundle was built) still shows something
 * readable instead of an empty bubble label.
 */
export function getPlatformDisplayName(platformId: string | undefined | null): string {
  if (!platformId) return '';
  const cfg = IM_PLATFORM_CONFIGS.find((p) => p.type === platformId);
  return cfg?.name ?? platformId;
}

/**
 * Map a `IMChannelType` id to its emoji badge. Same fallback rule
 * as `getPlatformDisplayName`.
 */
export function getPlatformIcon(platformId: string | undefined | null): string {
  if (!platformId) return '';
  const cfg = IM_PLATFORM_CONFIGS.find((p) => p.type === platformId);
  return cfg?.icon ?? '💬';
}

/**
 * 员工设置页里那个连接开关的**统一文案**。
 *
 * ⭐ v1.0.34 plan 096 W5 —— 原来写死「启动 Gateway」有两个问题：
 *
 * 1. **撞名**。ClawDao 自己也有一个 gateway（agent-server，生产 5291 /
 *    开发 5292），而这个按钮拉起的是**IM 渠道网关**（一个独立的外部
 *    进程）。同一个界面里出现两个"Gateway"会让人分不清 —— 用户当时的
 *    原话就是「这里的 gateway 不应该 ClawDao 的 gateway 吧，别搞错了」。
 *    ⇒ 改成「启动{平台}连接」，彻底避开这个词。
 *
 * 2. **平台写死**。提示语里「开始接收**微信**消息」是硬编码的 ⇒
 *    飞书 / 钉钉 / 企业微信面板全都显示"微信"。
 *    ⇒ 一律用当前平台的显示名。
 *
 * @param platformName 平台显示名（来自 `getPlatformDisplayName`）
 * @param action       `start` = 启动，`stop` = 停止
 */
export function gatewayActionLabel(
  platformName: string,
  action: 'start' | 'stop'
): string {
  return action === 'start' ? `启动${platformName}连接` : `停止${platformName}连接`;
}

/**
 * IM 设置页「连接状态」卡片里的一句话说明 —— 用来**显式消歧**：
 * 这里连的是 IM 平台，不是 ClawDao 自身的网关。
 */
export const IM_GATEWAY_DISAMBIGUATION_HINT =
  'IM 渠道网关（连接外部 IM 平台，与 ClawDao 自身的应用网关无关）';
