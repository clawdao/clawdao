# features/notifications —— ddn-hub 通知铃铛（桌面端）

> 归属：**v1.0.35** / plan **127**（挂载）+ plan **130**（⭐ 端定向范围）。
> 入口：**左侧轨道底部**、账号按钮之上（用户 2026-11-17 图2 标注处）。
> 数据源：ddn-hub 服务端**既有**的通知模块（`server/app/service/notice/notification.js`）
> ⇒ 本特性**不新建服务端能力**，只把既有接口接到桌面端。
> ⭐ **服务端配套**：ddn-hub `docs/plans/v1/v1.8.14/025-client-targeted-notifications.md`
> （**端定向契约的定义权在服务端** ⇒ 本仓只镜像、不另立一份）。

## 功能边界

| 能做 | 不能做（不在本特性范围） |
|---|---|
| 显示未读角标 | 不做系统级通知（未接 Tauri 原生通知） |
| 打开面板看最近的通知 | 不做「待办」页签（ddn-hub 的另一个模块） |
| 点通知 ⇒ 标记已读 + 用系统浏览器打开 website 落点 | 不在客户端内复刻 website 页面 |
| 「查看全部通知」⇒ 打开 website 的「我的通知」页 | 不做通知的分页 / 搜索 / 删除 |
| ⭐ **只显示「定向到本机」的通知**（服务端按 `clientUid` 过滤 ⇒ 更新 / 活动 / 打折这类客户端消息） | 不并入**本机版本更新提示**（已有 `AppUpdateBadge` / `UpdateToast` / `AppUpdateDialog`，自成一域） |
| — | ⛔ **不再显示任何官网向通知**（投稿 / 文章 / 商城 / 评论…）—— 用户 2026-11-18 批注 |

## 模块地图

| 文件 | 职责 |
|---|---|
| `notificationClient.ts` | ddn-hub 通知数据层（列表 / 未读数 / 标记已读 / 全部已读）+ 落点 URL 解析 + **带 `clientUid`** |
| `notificationTarget.ts` | ⭐ **端定向契约镜像**（服务端 `lib/notice-target.js` 那份契约的客户端副本）+ 本地兜底判定 |
| `useNotificationCenter.ts` | 取数与状态（客户端 UID / 未读数轮询 / 列表拉取 / 乐观标记已读） |
| `NotificationBell.tsx` | 铃铛按钮（角标 / 开关 / 事件委托） |
| `NotificationPanel.tsx` | 面板（通知中心头 / 列表 / 空态 / 全部已读 / 查看全部） |

## 三条硬边界

1. **传输只有一条通道**：打账号服务一律走 `services/http/accountFetch.ts`
   （sidecar 代理 ⇒ 绕开 CORS 预检）。守卫：`services/http/__tests__/noRawAccountFetch.test.ts`。
2. **凭证只有一处**：用 `getDdnHubAuthHeaders()`（ADR-045），渲染层不自己读凭证。
3. **范围由服务端过滤**（`?clientUid=`）⇒ 角标与列表**同一口径**
   （客户端自己筛就会出现「角标说 3、列表空」的矛盾）；
   ⭐ 客户端**只做兜底**（旧服务端忽略 `clientUid` 时才生效），**不自己数**未读数。

## ⭐ 通知范围：端定向（plan 130）

### 为什么不再按分类过滤

上一版（plan 127）用「分类」当「端」的代理指标 —— 但**分类是主题域、不是端**：
ddn-hub 的 `_getCategoryByType` 对**未知 type 一律兜底成 `system`**
⇒ 官网的 CMS 投稿类通知（`收到新的投稿` / `文章《…》提交投稿` / `投稿已发布`）
全落进 `system` ⇒ 客户端订阅 `system` 就等于订阅了官网向内容。
⇒ 用户 2026-11-18 截图批注：「这里显示的都是当前登录用户官网才应该处理的通知，不对」。

⇒ **端信息必须一等落库**：服务端给通知加 `target`（JSONB），客户端带 `clientUid` 请求。

### 判定规则（用户批注原文 → 两个都必须成立）

> 「只要通知**以分发客户端**，且**客户端 UID 在通知之列**就可以」

1. 通知声明了「面向客户端」（`target.channels` 含 `client`）；
2. 本机客户端 UID 在通知的定向名单里（`target.clientUids`；为空 = 广播给所有客户端）。

### 契约（**定义权在服务端** = ddn-hub plan 025 §1.2）

| `target` | 语义 | 客户端可见性 |
|---|---|---|
| `NULL` | 网站向（历史默认） | ❌ |
| `{ channels: ['client'], clientUids: [] }` | 面向客户端 · 广播 | ✅ |
| `{ channels: ['client'], clientUids: ['<uid>'] }` | 面向客户端 · 定向名单 | ✅ 仅名单内 |
| `{ channels: ['website','client'], … }` | 两端都发 | ✅ |

### 客户端标识（CID）

= 本机 `~/.clawdao/identity.json` 的 `clientId`（sidecar 生成、UUID、不采硬件指纹）
⇒ 取自 `services/clientIdentity.ts`（`getClientId()`）；与服务端 `client_installations.client_id` 同形态。

### ⭐ 为什么客户端还要本地再判一次

桌面端与 ddn-hub **独立发版** ⇒ 旧服务端会**忽略** `clientUid` 并把官网通知原样返回
⇒ 没有本地兜底，面板里又会变回「一堆官网通知」。
⇒ 本地判定 **fail-closed**（拿不到 UID / 没有 `target` ⇒ 一律不给看）。
服务端回声 `scope` 让客户端能区分「服务端是否真的收窄了」
⇒ 旧服务端下角标改用**已取到且已过滤的列表**本地计数（宁可少算，也不显示官网通知的数量）。

## ⭐ 字段名以服务端为准（别照抄 website 的前端）

| 语义 | 服务端（真值） | ddn-hub website 前端 | 本特性 |
|---|---|---|---|
| 列表项 | `data.items` | 读 `.list` ⇒ **恒空** | 读 `items`（`list` 回落） |
| 未读数 | `data.total` | 读 `.count` ⇒ **角标恒 0** | 读 `total`（`count` 回落） |
| 作用域回声 | `data.scope`（`client` / `user`） | 无 | 读 `scope`（缺省 ⇒ 降级本地计数） |

⇒ 照抄 website 的前端代码会把这两个坑一起搬过来。

## 依赖

- `services/accountBridge`（凭证）/ `services/ddnHubConfig`（基址）/ `services/http/accountFetch`（传输）
- `services/clientIdentity`（本机客户端 UID）
- `hooks/useDdnHubAccountSession`（登录态）
- `utils/relativeTime`（相对时间；与 `features/feedback` 共用同一份实现）

## 相关计划

- 客户端侧：`docs/plans/v1/v1.0.35/127-ddn-hub-notification-bell.md`（挂载）
  / `docs/plans/v1/v1.0.35/130-client-targeted-notification-scope.md`（⭐ 端定向范围）
- 服务端侧（**契约定义方**）：ddn-hub `docs/plans/v1/v1.8.14/025-client-targeted-notifications.md`
