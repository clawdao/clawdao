# 本地 dev 开通「DDN 官方算力」配置手册

> 适用：ClawDao 桌面端连**本地** ddn-hub（Egg 在 `:7001`，admin Umi 在 `:8000`）。
> 跨仓依赖：本手册操作的是 **ddn-hub** 仓的库表与 admin 页面；
> 客户端侧只有一处配置（`clawdao/.env.local` 的 `VITE_DDN_HUB_BASE_URL`）。
>
> 规划见 plan 065 §Δ200
> 的「W7 真实流量验收落地清单」——**本手册只讲「本地怎么开通」这一段**，
> 开关全景与灰度策略仍以那份清单为准（每个默认值都取自
> `server/config/config.default.js` 的实际值，不是记忆）。

---

## 0. 先分清两种「不可用」

客户端模型管理页顶栏那句橙字 **「官方算力当前不可用（平台侧问题，你的设置正常）」**
只有一个来源：`syncOfficialGatewayCatalog` 拉 `GET /v1/models` 失败
（`officialGatewaySlice.syncReason === 'gateway-unavailable'`）。
它**只**说明「模型目录拉不到」，原因分两类：

| 现象 | 打这个端点看 | 属于 |
|---|---|---|
| 返回 **503 `allowlist_not_configured`** | 平台侧白名单/模型/凭证没配 | 本手册 |
| 返回 **200 但 `data: []`** | 平台配了，但这个 DAO 没有任何可用模型 | 本手册 §3 |
| 返回 **HTML**（`Content-Type: text/html`） | 请求根本没到 Egg，被前端 dev server 的 history fallback 吞了 | 见 §5 |

> ⚠️ 第三种曾经真实发生过：`200 + HTML` 会让客户端 `res.ok` 为真、
> `res.json()` 抛错被 `catch` ⇒ 表现成「余额/用量读不到」。
> **手测接口时不要只看状态码，要看 Content-Type 和首字符。**

一句话判据：

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:8000/api/v1/user/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"<你的账号>","password":"<密码>"}' \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.token))")

curl -s -i http://127.0.0.1:8000/v1/models -H "Authorization: Bearer $TOKEN" | head -5
```

---

## 1. 数据落在哪：一份权威 + 一层兼容

网关能不能用，取决于三份数据。本地 dev 全新库默认**全是空的**，
于是 `/v1/models` 直接 503。

> ⚠️⚠️ **模型与凭证历史上各有两条写入路径、两个存储，读取时才合并。**
> 2026-10-10 已收敛为**单一权威入口**（见下），旧入口从平台配置页下线。

| 数据 | 装什么 | 空的后果 | ✅ 权威入口（唯一） | 已下线的入口 |
|---|---|---|---|---|
| **凭证** | **平台自己的**上游厂商 Key | 有模型也调不通厂商 | `/platform/ai/credentials`（写 `ai_keys` 表）<br>侧边栏：**AI 管理 → 凭证管理** | `/platform/config/home?category=ai_keys` |
| **模型目录** | 平台可售模型（`model_type='chat'`、`status=启用`） | 白名单没东西可指 | `/platform/ai/models`（写 `ai_models` 表）<br>侧边栏：**AI 管理 → 模型管理** | `/platform/config/home?category=ai_models` |
| **网关白名单** | 哪些 `model_key` 允许走赠送额度 | `allowedModelKeys.length===0` ⇒ **fail-closed** ⇒ 503 | `/platform/ai/gateway`（侧边栏：**AI 管理 → 算力网关**） | — |

**为什么下线的是「平台配置页」那两个 Tab，而不是反过来**（这是取舍，不是偏好）：

平台配置页的 `ai_keys` / `ai_models` schema 是两张表的**字段子集**：

| | 表（权威） | 平台配置页 schema | 缺失字段 |
|---|---|---|---|
| 凭证 | `ai_keys` 17 列 | 11 个字段 | `quota_used`、`quota_remaining`、`rate_limit`、`expires_at` |
| 模型 | `ai_models` | — | **`model_config`、`pricing_config`**（后者是成本计算的输入） |

而读取侧合并顺序是 **v9 > 统一配置 > 表行**（`ai/key.js::_loadManagementKeys`、
`ai/model.js::_loadRuntimeModels` 都先用统一配置项填 `seen`，表行随后被去重掉）。
⇒ 在平台配置页配一条同名条目，会**顶掉表里那条更完整的**，而它自己又表达不出
额度余量与定价 ⇒ **额度统计与成本计算随之失真**。

> 更远的目标其实是 v9 资源表（`ai_model_catalogs` / `ai_credential_pools`），
> 但 `config.default.js::createAiV9RolloutConfig` 的四个开关默认全是 `false`、
> `AI_V9_DAO_ALLOWLIST` 默认空 ⇒ v9 全程未启用，注释明写
> 「legacy Unified Config remains authoritative」。
> 所以**现在收敛到 `ai_models`/`ai_keys` 表**，而不是直接奔 v9。

⚠️ **下线不等于删数据**：本页已配过的条目仍留在 `unified_configs` 里、
仍参与读取合并，只是不能再从平台配置页编辑。要彻底清干净需人工核对两张表后
删对应配置行。

## 2. 配置入口（admin 页面）

推荐走**路径 A**（平台配置页）：它在「平台管理 → 平台配置 → 系统设置」侧边栏里，
点得到、不用背 URL，且与「算力网关」页同属平台管理面。

顺序**不能颠倒** —— 第 ③ 步的下拉数据源就是第 ② 步的模型列表
（`Platform/Gateway/index.tsx` 用 `getV1AiModels({ status: '1' })` 拉 `selectableModels`），
**没先注册模型，白名单下拉就是空的，什么都选不了**。

| # | 做什么 | 侧边栏 | 页面 | 写到哪 |
|---|---|---|---|---|
| ① | 加一条**平台侧**厂商 API Key（DeepSeek 是 W7 首个真实厂商，接入路径最短） | 平台管理 → **AI 管理 → 凭证管理** | `/platform/ai/credentials` | 表 `ai_keys` |
| ② | 加模型：`model_type = chat`、`status = 启用`、填 `model_key` | 平台管理 → **AI 管理 → 模型管理** | `/platform/ai/models` | 表 `ai_models` |
| ③ | 在「网关白名单」卡里勾选刚加的模型并保存 | 平台管理 → **AI 管理 → 算力网关** | `/platform/ai/gateway` | 表 `entitlement_gateway_models` |

> 三个入口 2026-10-10 由散落节点合并为平台端 `/platform/ai/*` 一棵子树
> （`config/routes/platform.ts::ai`），**组件与路由都是真搬家**：
>
> | 原地址 | 现地址 |
> |---|---|
> | `/platform/gateway` | `/platform/ai/gateway` |
> | `/platform/config/models` | `/platform/ai/models` |
> | `/admin/ai/config/keys` | `/platform/ai/credentials` |
>
> 旧地址保留 `hideInMenu` 的兼容跳转（老书签/老工单不 404），但**不再出现在菜单里**
> ——「同一个页面在侧边栏出现两次」是比 404 更糟的形态：用户看到两个一样的入口，
> 改一个另一个不一定跟着变。

**平台级 AI 行为/呈现类配置**（默认模型、对话设置、语音配置、内容审核、敏感词设置）
仍在 `平台配置 → 系统设置 → AI配置` 分组里，用统一配置那套机制。
侧边栏 **AI 管理** 子树与「平台配置 → 系统设置 → AI配置」分组是**两套并存的配置面**，前者管模型/凭证/闸门，后者管行为与呈现类参数。

**白名单的真值源优先级**（`entitlement/gatewayAllowlist.js`）：
表里有任何一行 ⇒ **以表为准**（env 完全不参与判定）；
表里一行都没有 ⇒ 才回落 `ENTITLEMENT_GATEWAY_ALLOWED_MODELS`。
页面上会回显 `source: db | env`，**不做静默回落**。
两处一起配不冲突，但改 env 后要记得表里也得有行，否则 env 永远不生效。

**改了白名单约 30 秒全实例生效**（TTL 缓存 `ENTITLEMENT_GATEWAY_ALLOWLIST_TTL_MS`，
默认 30000ms；写后本地立即失效）。等 30 秒或重启 Egg。

---

## 3. 验收：怎么确认真的通了

按顺序打，逐条都要看到对的东西：

```bash
# ① 模型目录：必须是 200 + JSON，且 data 非空
curl -s http://127.0.0.1:8000/v1/models -H "Authorization: Bearer $TOKEN" | head -c 400

# ② 余额：注册赠送（100 万 / 7 天有效期）
curl -s http://127.0.0.1:8000/v1/balance -H "Authorization: Bearer $TOKEN" | head -c 400

# ③ 真的打一次对话，并带上会话 id（账本按会话分桶靠它）
curl -s -X POST http://127.0.0.1:8000/v1/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'x-clawdao-session-id: local-smoke-1' \
  -d '{"model":"<上一步返回的 id>","messages":[{"role":"user","content":"说「ok」"}]}' | head -c 400

# ④ 账本：③ 之后这里必须多一行，且 usage 明细不再是 0
curl -s "http://127.0.0.1:8000/v1/usage?period=day" -H "Authorization: Bearer $TOKEN" | head -c 400
```

落库自查：

```sql
-- 逐笔消耗：③ 之后应有新行，metadata.model_key / session_id 在位
select created_at, amount, metadata->>'modelKey' as model, metadata->>'sessionId' as session
from entitlement_consumptions order by created_at desc limit 5;

-- 余额：available 应已从 100 万往下走
select * from entitlement_balances where user_id = '<user id>';
```

> **「用量明细 0」是判定官方算力有没有真被调用的唯一硬证据。**
> 客户端药丸上的「消耗 xx k token / N%」是**上下文窗口占用**
> （分母是模型 context window，例如 1M），**与算力额度无关**，
> 它在请求打到自有 Key 时照样增长 —— 不要拿它当「官方额度在扣」的证据。

---

## 4. 可选：env 兜底（不配表也能开）

不想动 admin 页面时，设 `ENTITLEMENT_GATEWAY_ALLOWED_MODELS` 即可
（⚠️ 仅当 `entitlement_gateway_models` **一行都没有**时才生效）：

```yaml
# docker/docker-compose.dev.yml → ddn-hub-server-dev.environment
- ENTITLEMENT_GATEWAY_ALLOWED_MODELS=deepseek-flash,deepseek-v4-pro
```

env 全景与各自默认值见
plan 065 §Δ200.1（11 个变量表）。
最常踩的两个反直觉点：

- `ENTITLEMENT_GATEWAY_DAO_ALLOWLIST=''` 是**全量放行**，不是「不放行」。
  **「打开灰度」= 把它设成非空。**
- `ENTITLEMENT_GATEWAY_ALLOW_NO_DAO` 默认放行（`!== 'false'`）——
  所以「刚注册、还没加入任何 DAO」的用户也能用赠送额度。
  账本归属用**已验证**的 DAO，没验证过就落 `NULL`，
  绝不会记到别人的组织名下。

---

## 5. ⚠️ dev 环境专属坑：网关路径被前端 dev server 吞掉

**ClawDao 桌面端 dev 的 `VITE_DDN_HUB_BASE_URL` 指向 `http://localhost:8000`**（admin 的
Umi dev server），因为 `/auth/desktop-callback` 这个登录回跳路由**只存在于 admin**。
于是同一个 baseUrl 要同时服务三类路径：

| 路径前缀 | 谁在服务 | 现状 |
|---|---|---|
| `/api/*` | admin 的 proxy 转发到 Egg `:7001` | ✅ |
| `/v1/*`（模型 / 余额 / 用量 / 对话） | **Egg 根路径注册**，admin 原本没有这条代理 | ⚠️ 必须有 `/v1/` proxy，否则落到 Umi history fallback 返回 HTML |
| 其他 | admin SPA | ✅ |

`admin/config/proxy.ts` 里已补上 `/v1/` 代理（**刻意不加 `pathRewrite`** ——
Egg 的 `/v1/*` 就是根路径注册的，剥前缀反而 404）。

> ⭐⭐ **改完 dev proxy 必须重启 admin dev server 才生效**：
> umi 的代理是**启动时读一次**的，热更新不覆盖它。
> 「配置文件里已经写好了」≠「进程里已经有了」。
>
> 启动命令是 **`yarn dev`**（= `node scripts/dev-with-tailwind.js`）。
> 直接 `npx max dev` 会在 `tailwindcss generate failed after 5 seconds`
> 处 `process.exit(1)`，表现为「启动到一半就没了、8000 永远不监听」。

生产环境不受影响：`docker/nginx/nginx.conf` 的 `location /` 兜底代理到 Egg，
`https://limschain.com/v1/balance` 天然可达。

---

## 6. 排查对照表

| 症状 | 先打哪一条 | 大概率原因 |
|---|---|---|
| 「余额读取失败」 | `GET /v1/balance` | 请求没到 Egg（§5），或没有 Authorization 头 |
| 「官方算力当前不可用（平台侧问题）」 | `GET /v1/models` | 503 `allowlist_not_configured`（§1 三份数据都没配）/ 503 `gateway_not_in_rollout`（DAO 灰度名单）/ `gateway_disabled`（总闸） |
| 模型下拉是空的，但没报错 | `GET /v1/models` 返回的 `data` | `ai_models` 没有 `status=1` 的 chat 模型，或白名单里的 `model_key` 与 `ai_models.model_key` 对不上 |
| 「用量明细 0」但确实聊了 | `entitlement_consumptions` | 请求没走网关（模型解析落到了用户自己的 Key），或 usage 字段一个都不认识（服务端会打 `markUnbilled` 日志） |
| 送的钱显示 0 | `GET /v1/balance` | 读不到时客户端**刻意不显示 0**（显示「读不到」），别把「读不到」当「没有」 |
