# ADR-043: 官方 LLM 网关走 OpenAI 兼容协议面

> **状态**: ✅ 已定案并落码（2026-09-21 定案 / 2026-09-30 W1-a + W2 实施）
> **作者**: Mavis
> **承接**: plan 065 §0.0 Δ2（Q-1 官方网关 Provider）/ §0.0 Δ14 / P-4
> **范围**: v1.0.32，clawdao 客户端 + ddn-hub 双端

---

## 0. 背景

用户要求（2026-09-21 原文，见 plan 065 §0）：

> 「对于登录的用户，直接可以请求 ddn-hub 平台提供的 LLM 接口，所以客户端接入要增加一个默认的官方平台支持」

扩围后（2026-09-30，plan 065 §0.0 Δ2）这一条从「单 Provider 入口」升级为
**多厂商聚合网关**：客户端只认一个「官方算力」入口，ddn-hub 内部按白名单路由到多个厂商模型，
并在同档位内做透明换模（Q-13）。

## 1. 决策

**客户端通过标准 OpenAI 兼容协议面访问 ddn-hub，路径 `/v1/*`，不挂在 `/api/v1/*` 下。**

| 端点 | 方法 | 用途 |
|---|---|---|
| `/v1/chat/completions` | POST | 聊天（非流式 + SSE 流式） |
| `/v1/models` | GET | 官方可用模型目录（白名单收窄后的） |
| `/v1/balance` | GET | 当前用户剩余算力（客户端顶栏 pill 用） |
| `/v1/usage` | GET | 当前用户消耗统计 |

## 2. 关键理由

### 2.1 路径必须是 `/v1/*` 而非 `/api/v1/*`

客户端 `services/llm/catalog.ts` 的 `callOpenAiModelsEndpoint` 直接拼
`${baseUrl}/v1/models`，`ApiProviderConfigForm` 的「API 协议」下拉里
`openai-completions` 是既有取值。走标准协议面意味着：

- **客户端零改造**即可对接 —— 已有 OpenAI 兼容 provider 的全套逻辑（协议分发、
  baseUrl 拼接、模型目录校验、错误映射）直接复用
- 不需要为官方网关新写一套 request/response 类型
- 将来 ddn-hub 若要独立成服务（换域名/换端口），客户端只改一个 baseUrl

`/api/v1/...` 是 ddn-hub 自己的业务 API 前缀（`success()` 信封 + `@appAuth`），
语义上表达的是「平台内部业务接口」，不是「对外的模型服务面」。

### 2.2 响应刻意**不走** `success()` 信封

ddn-hub 既有业务 API 统一返回 `{ status, data, msg }`。
但 `/v1/*` 必须返回**裸 JSON**（OpenAI 原生形状），否则客户端任何 OpenAI 兼容
代码都解析不了。已在 `server/app/controller/ai/openaiCompat.js` 显式绕过 `success()`。

路由注册沿用 `api-tokens` 的先例在 `server/app/router.js` 手动挂载，并显式声明 `appAuth`
（装饰器自动路由对无 `/api` 前缀的路径不生效）。

### 2.3 鉴权复用 `appAuth`，凭证是用户自己的

Bearer token 即 ddn-hub 的 `lims_` api token，与用户自有 Key 走**同一套鉴权**。
客户端不新增凭证类型，只新增一个「官方算力」provider 条目。

## 3. message 展平（防 token 双算）

⚠️ 这是本 ADR 最容易被实现错的一处，已用断言钉死。

OpenAI 协议允许客户端把完整历史放在 `messages` 数组里。但 **ddn-hub 服务端已经持有会话历史**
（`ai/chat` 自带 `sessionId`），若客户端再把历史发一遍，同一轮对话会被计费两次。

`server/app/service/ai/openaiCompat.js` 的展平规则：

| 输入 | 处理 |
|---|---|
| 所有 `system` / `developer` 消息 | 合并成一条 `systemPrompt` |
| `messages` 数组 | **只取最后一条 `user`** |
| 更早的历史 | **一律丢弃**（服务端已有） |

集成测试用 `historyDropped === 3` 断言钉死这条规则。

## 4. 模型白名单与日 cap（Q-11 / Q-12）

`/v1/models` 与 `/v1/chat/completions` 共用同一份白名单
（`config.entitlement.gateway.allowedModelKeys`），配置见 ADR-044 关联的 `gateway` 段。

**白名单 fail-closed**：空清单默认**全拒**（返回 503 `allowlist_not_configured`），
而不是全放行。理由：「配漏了就默默敞成本」等于没闸门 —— 100 万赠送额度能直接烧成真金白银。
本地/测试可用 `ENTITLEMENT_GATEWAY_FAIL_CLOSED=false` 临时放开。

> ⚠️ **部署阻塞项**：`ENTITLEMENT_GATEWAY_ALLOWED_MODELS` 未设置时，
> 网关对所有模型返回 503。上线前必须显式配置。已记入 plan 065 Δ15.1。

## 5. 客户端侧配套（尚未实施，归属 W2.5 / W3）

- **官方 provider 条目**：`apiProtocol: 'openai-completions'`，`baseUrl` 指向网关根
- ⚠️ **模型目录校验必须覆写 URL**：
  `validation: { strategy: 'v1-models', url: <网关根，不带 /v1> }`。
  `callOpenAiModelsEndpoint` 取 `entry.validation?.url || entry.baseUrl` 后再拼 `/v1/models`，
  若 `baseUrl` 已含 `/v1` 会打成 `/v1/v1/models` → 404。
- **总开关入口**：设置 → 模型管理「全部使用官方算力」，一次切换全部场景

## 6. 后果

**正面**
- 客户端零改造复用既有 OpenAI 兼容链路
- 厂商可替换：白名单换 key 即可切模型/切厂商，客户端无感
- 同档位透明换模（Q-13）对用户完全不可见，容错性提升

**负面 / 待办**
- 白名单目前只能改 env，无 admin 可视化管理（留 W5）
- 非流式与流式分两刀落地（W3 非流式已做 / W3.5 流式待做），当前流末 usage 结算依赖
  `aihubService.sendStandardChatStream` 补发的 `usage` 事件

## 7. 关联

- plan 065 §0.0 Δ14（W1-a 实施记录）/ Δ15（W2 成本闸门）/ Δ2
- ADR-044（计量与结算口径）/ ADR-045（账号与凭证模型）
- 实现：`ddn-hub server/app/controller/ai/openaiCompat.js`、`server/app/service/ai/openaiCompat.js`
