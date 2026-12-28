# ClawDao IM 机器人配置指南

> 本指南为 ClawDao v2.6-IM 用户提供各平台 IM 机器人的配置说明。

---

## 目录

- [概述](#概述)
- [国内平台](#国内平台)
  - [微信](#微信)
  - [钉钉](#钉钉)
  - [飞书](#飞书)
  - [企业微信](#企业微信)
  - [QQ](#qq)
  - [网易云信](#网易云信)
  - [小蜜蜂](#小蜜蜂)
  - [POPO](#popo)
  - [龙虾邮箱](#龙虾邮箱)
- [国际平台](#国际平台)
  - [Telegram](#telegram)
  - [Discord](#discord)
  - [X / Twitter](#x--twitter)
- [通用配置项](#通用配置项)
- [连接测试与排错](#连接测试与排错)

---

## 概述

ClawDao 支持通过 IM（即时通讯）平台将 AI 员工接入各类聊天环境，实现：

- **私聊对话**：用户与 AI 员工一对一交流
- **群聊对话**：AI 员工在群组中响应消息
- **自动回复**：根据策略自动回复消息
- **提及触发**：仅在 @提及 时响应（可选）

### 架构说明

ClawDao 的 IM 集成采用 **OpenClaw Gateway** 架构：

```
用户手机/客户端
      ↓
IM 平台服务器（微信/钉钉/飞书等）
      ↓
OpenClaw Gateway（ClawDao 内置）
      ↓
ClawDao AI 员工（通过模块总线）
```

每个 AI 员工可以独立配置多个 IM 平台，互不影响。

---

## 国内平台

### 微信

微信机器人通过 **扫码登录** 方式接入，无需申请开发者资质。

#### 配置步骤

1. 在 ClawDao 中打开员工设置 → IM → 微信
2. 点击「扫码连接微信」按钮
3. 使用微信扫描弹出的二维码
4. 在手机上确认登录
5. 连接成功后，AI 员工即可通过微信收发消息

#### 支持的功能

| 功能 | 支持情况 |
|------|----------|
| 私聊对话 | ✅ |
| 群聊对话 | ✅ |
| 自动回复 | ✅ |
| 图片/视频 | ⚠️ 文本描述为主 |

#### 注意事项

- 微信扫码登录使用 Web 微信协议，可能存在登录态过期问题
- 建议定期检查连接状态，如遇掉线需重新扫码
- 频繁操作可能触发微信风控，建议合理设置响应策略

---

### 钉钉

钉钉机器人支持 **多实例** 配置（最多 5 个），每个实例可接入不同的钉钉群。

#### 配置方式（二选一）

**方式一：扫码快速配置（推荐）**

1. 点击「扫码配置钉钉」
2. 使用钉钉扫描二维码
3. 系统自动获取 `clientId` 和 `clientSecret`
4. 选择要接入的群聊

**方式二：手动配置**

1. 在钉钉开放平台创建「企业内部应用」
2. 获取 **Client ID** 和 **Client Secret**
3. 在 ClawDao 中填入凭证
4. 配置消息接收模式（Webhook 或 Stream）

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `clientId` | 钉钉应用 Client ID | 是 |
| `clientSecret` | 钉钉应用 Client Secret | 是 |
| `dmPolicy` | 私聊策略：`open`/`pairing`/`allowlist` | 否，默认 `open` |
| `groupPolicy` | 群聊策略：`open`/`allowlist` | 否，默认 `open` |
| `sessionTimeout` | 会话超时时间（毫秒） | 否，默认 30 分钟 |
| `separateSessionByConversation` | 按对话分离会话 | 否，默认 `true` |

#### 私聊策略说明

- **`open`**：允许所有用户私聊
- **`pairing`**：需要发送配对码，管理员 approve 后才可对话
- **`allowlist`**：仅允许白名单用户（`allowFrom` 列表）私聊

---

### 飞书

飞书机器人支持 **多实例** 配置（最多 5 个），支持国内版和海外版（Lark）。

#### 配置方式（二选一）

**方式一：扫码快速配置**

1. 点击「扫码配置飞书」
2. 选择版本：国内版（feishu）或海外版（lark）
3. 使用飞书扫描二维码
4. 系统自动获取 `appId`、`appSecret` 和 `domain`

**方式二：手动配置**

1. 在[飞书开放平台](https://open.feishu.cn/)创建「企业自建应用」
2. 开启「机器人」能力
3. 订阅 `im.message.receive_v1` 事件
4. 获取 **App ID** 和 **App Secret**
5. 在 ClawDao 中填入并保存

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `appId` | 飞书应用 ID | 是 |
| `appSecret` | 飞书应用密钥 | 是 |
| `domain` | 域名：`feishu` 或 `lark` | 否，默认 `feishu` |
| `dmPolicy` | 私聊策略 | 否 |
| `groupPolicy` | 群聊策略 | 否 |
| `historyLimit` | 历史消息保留条数 | 否，默认 50 |
| `streaming` | 是否启用流式回复 | 否，默认 `true` |
| `replyMode` | 回复模式：`auto`/`static`/`streaming` | 否 |
| `mediaMaxMb` | 媒体文件大小限制（MB） | 否，默认 30 |

#### 群聊 @提及配置

在 `groups` 配置中可以按群设置是否需要 @提及：

```json
{
  "groups": {
    "*": { "requireMention": true },
    "oc_xxx": { "requireMention": false }
  }
}
```

- `"*"` 表示默认规则
- `oc_xxx` 是群聊的 `chat_id`，可在飞书开放平台查看

---

### 企业微信

企业微信支持 **多实例** 配置（最多 5 个）。

#### 配置步骤

1. 在企业微信管理后台 → 应用管理 → 创建应用
2. 获取 **AgentId** 和 **Secret**
3. 设置「接收消息」的回调 URL（ClawDao 会自动提供）
4. 在 ClawDao 中填入凭证

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `botId` | 企业微信 AgentId | 是 |
| `secret` | 企业微信 Secret | 是 |
| `sendThinkingMessage` | 发送"思考中"提示 | 否，默认 `true` |
| `dmPolicy` | 私聊策略 | 否 |

---

### QQ

QQ 机器人通过 QQ 开放平台注册，支持 **多实例** 配置（最多 5 个）。

#### 配置步骤

1. 前往 [QQ 开放平台](https://q.qq.com/)注册 Bot 账号
2. 创建应用并获取 **App ID** 和 **App Secret**
3. 在 ClawDao 中填入凭证
4. 配置消息订阅和回调

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `appId` | QQ 应用 ID | 是 |
| `appSecret` | QQ 应用密钥 | 是 |
| `markdownSupport` | 是否支持 Markdown | 否，默认 `true` |
| `imageServerBaseUrl` | 图片服务器地址 | 否 |

---

### 网易云信

网易云信（NIM）支持 **多实例** 配置（最多 3 个），适合需要深度 IM 定制的场景。

#### 配置方式（二选一）

**方式一：扫码快速配置**

1. 点击「扫码配置云信」
2. 使用网易云信 App 扫描二维码
3. 系统自动获取 `appKey`、`account` 和 `token`

**方式二：手动配置**

1. 在[网易云信控制台](https://app.yunxin.163.com/)创建应用
2. 获取 **App Key**
3. 创建 IM 账号，获取 **Account** 和 **Token**
4. 在 ClawDao 中填入凭证

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `appKey` | 网易云信 App Key | 是 |
| `account` | IM 登录账号 | 是 |
| `token` | IM 登录 Token | 是 |
| `p2p` | 单聊策略配置 | 否 |
| `team` | 群聊策略配置 | 否 |
| `qchat` | 圈组策略配置 | 否 |

#### 策略配置示例

```json
{
  "p2p": { "policy": "allowlist", "allowFrom": ["user1", "user2"] },
  "team": { "policy": "open" },
  "qchat": { "policy": "disabled" }
}
```

---

### 小蜜蜂

小蜜蜂（NetEase Bee）是有道内部企业通讯平台。

#### 配置步骤

1. 联系小蜜蜂管理员获取企业账号
2. 获取 **Client ID** 和 **Secret**
3. 在 ClawDao 中填入凭证
4. 配置 Webhook 回调地址

---

### POPO

网易 POPO 支持 WebSocket 和 Webhook 两种连接模式。

#### 配置方式（二选一）

**方式一：扫码快速配置**

1. 点击「扫码配置 POPO」
2. 使用 POPO 扫描二维码
3. 系统自动获取 `appKey`、`appSecret`、`token` 和 `aesKey`

**方式二：手动配置**

1. 在 POPO 管理后台创建机器人
2. 获取 **App Key**、**App Secret**、**Token** 和 **AES Key**
3. 选择连接模式：WebSocket 或 Webhook
4. 在 ClawDao 中填入凭证

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `appKey` | POPO App Key | 是 |
| `appSecret` | POPO App Secret | 是 |
| `token` | POPO Token | 是 |
| `aesKey` | 消息加密密钥 | 是 |
| `connectionMode` | 连接模式：`websocket`/`webhook` | 否，默认 `websocket` |
| `webhookBaseUrl` | Webhook 基础地址 | Webhook 模式必填 |

---

### 龙虾邮箱

龙虾邮箱支持 IMAP/SMTP 和 WebSocket 两种传输模式，可实现邮件自动回复。

#### 配置步骤

1. 在龙虾邮箱设置中开启 IMAP/SMTP 访问
2. 生成授权码（非登录密码）
3. 在 ClawDao 中选择传输模式并填入凭证

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `email` | 邮箱地址 | 是 |
| `password` | 授权码（IMAP 模式）| IMAP 必填 |
| `apiKey` | API Key（WS 模式）| WS 必填 |
| `transport` | 传输模式：`imap`/`ws` | 否，默认 `ws` |
| `imapHost` | IMAP 服务器地址 | 否 |
| `smtpHost` | SMTP 服务器地址 | 否 |
| `replyMode` | 回复模式：`immediate`/`accumulated`/`complete` | 否，默认 `complete` |

#### A2A（Agent-to-Agent）协作

启用 `a2aEnabled` 后，龙虾邮箱可以与其他 Agent 进行多轮协作对话：

```json
{
  "a2aEnabled": true,
  "a2aAgentDomains": ["agent1@domain.com", "agent2@domain.com"],
  "a2aMaxPingPongTurns": 20
}
```

---

## 国际平台

### Telegram

Telegram Bot 支持 **多实例** 配置（最多 5 个），功能最完善。

#### 配置步骤

1. 在 Telegram 中联系 [@BotFather](https://t.me/botfather)
2. 发送 `/newbot` 创建新 Bot
3. 获取 **Bot Token**（格式：`123456789:ABCdefGHIjklMNOpqrsTUVwxyz`）
4. 在 ClawDao 中填入 Token

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `botToken` | Bot Token | 是 |
| `dmPolicy` | 私聊策略 | 否 |
| `groupPolicy` | 群聊策略 | 否 |
| `historyLimit` | 历史消息保留条数 | 否，默认 50 |
| `replyToMode` | 回复模式：`off`/`first`/`all` | 否 |
| `linkPreview` | 是否开启链接预览 | 否，默认 `true` |
| `streaming` | 流式模式：`off`/`partial`/`block`/`progress` | 否 |
| `proxy` | 代理地址（如有需要）| 否 |
| `webhookUrl` | Webhook 地址（可选）| 否 |

#### 隐私模式提示

Telegram Bot 默认开启隐私模式（Privacy Mode），在群聊中只能看到：
- 直接 @Bot 的消息
- 回复 Bot 的消息
- Bot 发送的消息

如需接收所有消息，需要在 @BotFather 中关闭隐私模式。

---

### Discord

Discord Bot 支持 **多实例** 配置（最多 5 个）。

#### 配置步骤

1. 前往 [Discord Developer Portal](https://discord.com/developers/applications)
2. 创建 Application → Bot 页面
3. 获取 **Bot Token**
4. 使用 OAuth2 URL Generator 生成邀请链接，授权 Bot 加入服务器
5. 在 ClawDao 中填入 Token

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `botToken` | Discord Bot Token | 是 |
| `dmPolicy` | 私聊策略 | 否 |
| `groupPolicy` | 群聊策略 | 否 |
| `historyLimit` | 历史消息保留条数 | 否，默认 50 |
| `streaming` | 流式模式 | 否 |
| `proxy` | 代理地址 | 否 |

---

### X / Twitter

X API 用于自动回复提及和发布推文。

#### 配置步骤

1. 前往 [Twitter Developer Portal](https://developer.twitter.com/)
2. 创建项目并生成 **Bearer Token** 或 **API Key Pair**
3. 在 ClawDao 中填入凭证
4. 设置自动回复规则

#### 关键配置项

| 配置项 | 说明 | 必填 |
|--------|------|------|
| `apiKey` / `bearerToken` | API 凭证 | 是 |
| `username` | 监控的用户名 | 是 |
| `autoPost` | 是否自动发布推文 | 否 |
| `replyMode` | 回复模式 | 否 |

---

## 通用配置项

以下配置项适用于大多数平台：

### 策略配置

| 策略类型 | 选项 | 说明 |
|----------|------|------|
| `dmPolicy` | `open` | 允许所有用户私聊 |
| | `pairing` | 需要配对码验证 |
| | `allowlist` | 仅允许白名单用户 |
| | `disabled` | 禁用私聊 |
| `groupPolicy` | `open` | 允许所有群聊 |
| | `allowlist` | 仅允许白名单群 |
| | `disabled` | 禁用群聊 |

### 白名单配置

- `allowFrom`：用户白名单（用户 ID 列表）
- `groupAllowFrom`：群聊白名单（群 ID 列表）

### 全局 IM 设置

在「IM 设置」页面的「高级」选项卡中，可以配置全局选项：

| 配置项 | 说明 |
|--------|------|
| `systemPrompt` | 全局系统提示词（覆盖员工默认提示词）|
| `skillsEnabled` | 是否启用技能/工具调用 |
| `platformAgentBindings` | 按平台绑定不同 Agent |

---

## 连接测试与排错

### 连通性测试

每个平台支持「测试连通性」功能，会执行以下检查：

1. **凭证检查**：验证 Token/Key 是否已填写
2. **认证检查**：验证凭证是否有效
3. **网关状态**：检查 OpenClaw Gateway 是否运行
4. **入站活动**：检查最近是否收到消息
5. **出站活动**：检查最近是否成功发送消息
6. **平台错误**：检查平台返回的最后错误

###  verdict 结果

| 结果 | 含义 | 建议操作 |
|------|------|----------|
| ✅ pass | 全部正常 | 无需操作 |
| ⚠️ warn | 部分警告 | 查看具体警告项，可能不影响使用 |
| ❌ fail | 存在错误 | 根据错误提示修复配置 |

### 常见问题

**Q: 连接状态显示黄色（enabled 但未 connected）**

A: 表示已启用但未成功连接。请：
1. 检查凭证是否正确
2. 点击「测试连通性」查看具体错误
3. 检查网络连接

**Q: 扫码后没有反应**

A: 请检查：
1. 二维码是否在有效期内（通常 5-10 分钟）
2. 手机端是否完成确认操作
3. 网络是否通畅

**Q: 群聊中 AI 不响应**

A: 请检查：
1. 群聊策略是否设置为 `open` 或群是否在白名单中
2. 是否开启了「需要 @提及」选项
3. 机器人是否已成功加入群聊

**Q: 如何查看详细的错误日志？**

A: 开启平台的 `debug` 选项，错误信息会显示在平台状态卡片中。

---

## 多实例管理

以下平台支持多实例配置：

| 平台 | 最大实例数 | 用途 |
|------|-----------|------|
| 钉钉 | 5 | 接入不同企业/部门 |
| 飞书 | 5 | 接入不同租户 |
| Telegram | 5 | 不同 Bot 账号 |
| QQ | 5 | 不同 Bot 应用 |
| Discord | 5 | 不同 Bot 应用 |
| 企业微信 | 5 | 不同企业 |
| 网易云信 | 3 | 不同 AppKey/账号 |
| 龙虾邮箱 | 5 | 不同邮箱账号 |

每个实例独立运行，拥有独立的配置和状态。
