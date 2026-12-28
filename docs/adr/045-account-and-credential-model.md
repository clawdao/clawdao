# ADR-045: 账号与凭证模型

> **状态**: ✅ 已定案并落码（2026-09-21 定案 / 2026-09-30 W1-a + W1-c 实施）
> **作者**: Mavis
> **承接**: plan 065 §0.0 Δ2（Q-3 账号与凭证模型）/ D3 D7 D10 / R-4 R-5
> **范围**: v1.0.32，clawdao 客户端 + ddn-hub 双端

---

## 0. 背景

赠送算力必须登录（未登录 = 0 算力），于是「账号」和「凭证」第一次成为 LLM 调用链路的
一等公民。三条诉求互相拉扯：

1. 降低门槛 —— 新用户不该被「先去注册」挡住
2. 安全 —— 桌面应用是用户自己的机器，但凭证明文落盘仍是风险
3. 降级体验 —— 额度耗尽时不能把用户堵死

## 2. 凭证模型（D3）

### 2.1 官方凭证明文的**静态泄露面**被限定在一个文件里

官方网关的 Bearer token（`lims_` / appAuth 链路）**会**以明文落在应用自己的会话存储
`store.bin`（`~/.local/share/<app>/` 一类位置）里。这是**设计如此**，不是漏进来的：
不落盘就无法在重启后保持登录态，而保持登录态正是「注册即送 100 万算力」能被
日常使用的前提。

因此本节的承诺**不是**「磁盘上没有明文凭证」（它不成立），而是把它收窄成一个
**可验证的边界**：

> **G-7（改写自 plan 065 Δ131）**：官方凭证明文**只**出现在应用自己的会话存储
> `store.bin` 这**一个**文件里。除它之外的磁盘产物、其它凭证文件、
> 以及全部 console / 日志输出，**零命中**。

验收方式与现状测量值见 `packages/web/src/store/__tests__/officialCredentialOnDisk.test.ts`
（真实临时目录落盘 + 真实 fs 扫盘，**4 条**：读回链路 / 文件数=1 且名为 `store.bin` /
console 零命中 / 落盘范围清单）。该测试**故意钉住当前值 `toHaveLength(1)` 而不是期望值 0**
—— 一旦有人把 token 挪进系统钥匙串，它会立刻变红，逼人同步更新本节与 G-7，
而不是让一条「本来就绿」的断言悄悄烂掉。

> ⚠️ 历史说明：本节此前写的是「客户端侧**不写入**任何明文凭据文件」。
> plan 065 Δ120 用上述测试证明**该承诺被实现违反**（四跳实测：
> `resolveOfficialGatewayChatApiKey` → `getDdnHubSessionToken` → `normalizeSession`
> 保留 `authToken` → `persistSession` 落盘），且因既有测试把 `services/store`
> mock 成内存 Map 而**零覆盖**、从未被发现。此处按事实改写，而非按意图保留。

**明确不做的事**：不用「设备绑定密钥加密落盘」冒充加密 —— 密钥本身也在盘上，
那是**假安全感**，比明文更危险（它会让运维以为已经在防）。

**为何暂不接系统钥匙串**：桌面端现有 8 个 Tauri 插件中**零个**提供安全凭证存储。
接入 `tauri-plugin-stronghold` / `keyring` 属架构变更，还需既有会话迁移
与「钥匙串不可用」的降级路径（否则用户会被锁在登录态之外）。这属 v1.0.32 之后的独立批次，
不在 plan 065 范围内。

⚠️ 诚实边界：桌面应用无法真正保守秘密（进程内可读）。D3 降低的是**静态泄露面**
（备份同步、日志、截图、误传），不等于「绝对安全」。真正的吊销能力在服务端（见 2.3）。

### 2.2 未登录用户用自有 Key 完全不受影响（G-8）

免费版保留（0 算力、永久可用）。下载后不登录也能聊天、也能用自有 Key 跑全部模型。

这是「降低门槛」的最后一块 —— 强制注册会把一批只想试一下的人挡在门外。

### 2.3 服务端保留吊销能力

`account_disabled` 是结构化错误码，客户端收到后**明确提示、不无限重试**（验收 G-4）。

> ⚠️ Δ143 更正：本节原先写的是 `llm_token_revoked` / `account_disabled`。
> 「服务端**保留吊销能力」」这个**决策仍然成立**（吊销能力在 `apiAccessToken`
> 里没删），但**发出去的码**被有意收敛了 ——
> 「不存在 / 已吊销 / 已过期」三者都返回 `invalid_api_key`
> （clawdao plan 065 Δ68 查实），因为用户动作完全相同。
> ⇒ 客户端按 `invalid_api_key` 引导（重配凭证）并把它列入不可重试。

### 2.4 桌面端客户端凭证的生命周期（plan 141 · v1.0.36）

§2.1 写了「官方凭证明文落在 `store.bin`」，但**没写这张凭证从哪来、谁能吊销**。
plan 141 之前的实现有个致命缺口：桌面端「网页登录」拿到的是**浏览器自己的用户
会话 JWT**（`a.b.c` 三段、payload = `id/username/roleId/daoContext`、`exp` 7 天），
两端共用一张票 ⇒ 网页端 token 一过期 / 切 DAO，桌面端全部接口（余额 / 用量 /
官方网关 / 通知 / issue / 发布文章）同时哑掉，而界面还写着「已连接」。

⇒ 现按下面的模型收口（**核心不变量：浏览器那张用户 JWT 永不进入桌面端**）：

| 维度 | 口径 |
|---|---|
| 凭证种类 | 服务端**专为桌面端签发**的 `lims_` API 访问令牌（PAT，`apiAccessToken` 链路），不是用户会话 JWT |
| 签发 | 网页端用户确认授权后调 `POST /api/v1/desktop-auth/authorize`（带浏览器会话 ⇒ `appAuth` 校验），服务端取用户当前 DAO 签发 PAT（可绑 DAO / 有独立有效期） |
| 交接 | 服务端把凭证写进**交接信箱**，网页端只把一次性 `device_code` 交给桌面端；桌面端调公开端点 `POST /api/v1/desktop-auth/token` 换取 ⇒ **token 不进 loopback URL、不进 deep-link** |
| 信箱边界 | 内存（不落库 / 不落日志）、TTL 60s、**取出即删**（一次性消费）、绑 userId；⚠️ 这是**对「信箱不存 token」旧约定的显式修改**（`ddn-hub server/app/service/desktopAuthHandoff.js`），存的是可吊销 PAT 而非用户 JWT，泄露面更小 |
| 有效期 | 沿用 `expiresInDays`（默认 30 天，长于会话 JWT 的 7 天）—— 靠下面的吊销 / 轮换闭环兜底，不靠短 TTL |
| 自助轮换 | `appAuth` 认 `lims_` ⇒ 客户端持自己的令牌调 `POST /api/v1/user/api-tokens/:uuid/refresh` 换新的 ⇒ **桌面端不再依赖网页端续命**；uuid 随凭证一起落盘 |
| 吊销 | 服务端 `DELETE /api/v1/user/api-tokens/:uuid` 可单独吊销这一张（网页端那张照旧）；桌面端下次请求 401 ⇒ `accountBridgeService.handleAuthFailure()` 清会话 + 广播 + 提示一次 |
| 本地过期判定 | `lims_` 不是 JWT、没有 `exp` ⇒ 本地**不判「可用」**（`authTokenExpiry.isSessionTokenUsable` 按凭证结构分叉：只有三段 JWT 走本地 exp，非 JWT 以服务端 401 为准）；hook 按 `credentialKind` 分叉，避免刚登录就被误判「未登录」 |
| 归因 | PAT 绑 DAO ⇒ 桌面端余额 / 用量归因不随网页端切组织漂移 |

**明确不做**：① 不铺 `cld_` 设备令牌到 `appAuth` 全域（设备主体化 CID 属 L2，排 v1.0.37+）；
② 不改 PAT 的 TTL 语义；③ 不接系统钥匙串（§2.1 已登记为后续批次）。

实现：`docs/plans/v1/v1.0.36/141-desktop-client-independent-credential.md`、
`packages/web/src/services/accountClientToken.ts`、`services/authTokenExpiry.ts`、
`services/accountAuthFailure.ts`。

## 3. 切换语义：显式，且禁止自动跨档

| 场景 | 行为 |
|---|---|
| 同档位内厂商失败 | ✅ 自动换模重试（Q-13）。用户无感，能力不降级 |
| 免费算力耗尽 → 自有 Key | ❌ **绝不自动切**。必须显式提示用户 |
| 任何自动降级 | ❌ 一律禁止 |

**理由**：自动切到自有 Key 意味着用户以为在用官方算力，实际开始消耗自己的钱。
这类「静默切换」是信任崩塌的头号来源（plan 065 R-4）。

额度耗尽时的降级链（W4）：

```
预检 402 insufficient_balance
  → 顶栏算力 pill 变红
  → 弹窗：算力已用完
     ├─ [继续用自有 API Key]  → 显式切到自有 Key（用户确认后）
     └─ [了解如何获取算力]  → ddn.net 文档页（v1.0.32 不做 API Key 对外售卖，见 Q-14）
```

## 4. 赠送额度是 DAO 无关的全局额度（D10）

注册赠送建成 **`dao_id = NULL` 的全局额度**，而不是绑到某个具体 DAO。

**为什么**：注册那一刻用户根本还没有 `currentDaoId`（两个真实注册点
`server/app/controller/user/session.js`、`server/app/service/user/wechat_auth.js` 都故意不传 daoId）。
若强行绑一个 DAO，等于把「注册即赠」绑死在 `defaultDao` 的 join 时机上 ——
用户换 DAO 后额度查不到，正是要规避的问题。

| 机制 | 位置 |
|---|---|
| `dao_id` 放开 nullable | 迁移 `20260930000001`（见 plan 065 Δ16） |
| 全局额度回退查询 | `server/app/service/entitlement/access.js:90-93` |
| 消费侧合并「全局 + DAO 专属」 | `access.listUsableBalances`（`Op.and` 嵌套 `Op.or`） |
| 钱包总览同样合并 | `server/app/service/wallet/overview.js` |
| 多租户分账 | `entitlement_consumptions.dao_id` 取「**请求发生的 DAO**」，保持 NOT NULL |

最后一行是多租户能正确分账的关键：**即使额度本身是全局的，每一笔消费仍能定位到具体 DAO。**

## 5. 注册赠送的触发与兜底

| 注册路径 | 是否触发 | 理由 |
|---|---|---|
| 短信注册 `server/app/controller/user/session.js:677` | ✅ | 真实注册 |
| 微信注册 `server/app/service/user/wechat_auth.js:59` | ✅ | 真实注册 |
| `server/app/controller/admin/user.js` 手工建号 | ❌ | 运营建号，不应批量刷额度 |
| `server/app/controller/user/wechat_login.js:195-217` | ❌ | 函数注释自述为「模拟扫码确认 (开发用)」，且末尾写死 `data.isNewUser = false` |

**永不阻断注册**：`grantOnRegistration` 全程 catch + log。
注册已经成功，赠送是可补偿的旁路能力，不能因为赠送失败把用户挡在门外。

幂等靠 `grantKey` UNIQUE 索引（`registration_gift:{userId}:{campaignKey}`），
重复注册 / 事件重放不会重复发放（验收 G-19）。

## 6. 有效期（D7）

默认 **7 天**，可通过 `ENTITLEMENT_FREE_GIFT_VALIDITY_DAYS` 覆盖。

选 7 天而非永久的理由：永久额度会被脚本化小号囤积，直接变成成本敞口（plan 065 R-3）。
到期前有站内通知 + 邮件提醒（ADR 见 plan 065 Δ17）。

`expiresAt = NULL` 的语义是「永不过期」，消费侧与展示侧都显式处理这个分支。

## 7. 多租户共用网关

多租户（运营 / 企业客户）**共用同一套网关，按 DAO 隔离账目**。
不为每个客户起一套网关 —— 运维成本与代码复杂度不划算，隔离靠账本维度已经足够。

## 8. 后果

**正面**
- 未登录用户零阻力可用（保留免费版）
- 赠送额度不与 DAO 生命周期耦合，用户换 DAO 不丢额度
- 自动降级被彻底禁止，不存在「静默烧用户钱」

**负面 / 待办**
- 客户端「一次设置全部切换」有技术前提：必须先修
  `SessionPanel/index.tsx:1185` 的 `if (!character?.provider?.engineId) return null;` ——
  硬 return null 不走 `resolveModelConfig` fallback，导致总开关切不干净（归属 W3）
- API Key 对外售卖 v1.0.32 **不做**（Q-14），耗尽弹窗先指向 ddn.net 文档页

## 9. 关联

- plan 065 §0.0 Δ8.4（赠送发放路径）/ Δ16（`dao_id` nullable P0 修复）/ Δ17（到期提醒）
- plan 141（v1.0.36）—— §2.4 桌面端客户端凭证生命周期（`lims_` PAT 交接 / 轮换 / 吊销）
- ADR-043（协议面）/ ADR-044（计量与结算口径）
- 实现：`ddn-hub server/app/service/entitlement/freeGift.js`、
  `server/app/service/entitlement/fulfillment.js`（`grantFreeGift`）、
  `server/app/controller/base.js`（`getCurrentUserId` 上提）
