# 204 — 统一发布中心（「去发布」：员工 / 技能 / MCP / 应用）

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：🟡 设计完成 · 待评审（**本轮只出证据、方案与演示稿，未改任何业务代码**）
> 触发：用户 2026-12-30 截图反馈——员工「发布到市场」、技能「发布」、MCP「发布」三个入口点开都是同一张「应用市场 · 与 ClawDao 一站式打通」页（不是发布表单）；要求：先看源码逻辑 → 设计一个统一发布窗口，用一个「去发布」按钮把员工、技能、MCP、应用一起发布。
> 演示稿（仓库外，工作区空间）：`/Users/imfly/WorkBuddy/spaces/2026_12_29_20-22-46/unified-publish-demo.html`

## §0 取证：发布窗口为什么三个入口都坏

### 0.1 现有入口矩阵（ClawDao 侧）

| 资产 | 入口文件 | 前置收集 | 构造正文 | 落地 |
|---|---|---|---|---|
| 员工（单个模板） | `features/employee-tab/components/EmployeeTemplateCards.tsx`（`buildEmployeeTemplateSnapshot`） | 无弹窗，直接构快照 | `assetType: 'employee'` | `MarketplacePublishModal` |
| 员工（组织模板） | `stage/components/EmployeeTemplateLibraryModal.tsx`、`features/org-editor/components/OrgEditorCanvas.tsx` | — | `buildOrgTemplateSnapshot` → `'template'` | 同上 |
| 技能 | `apps/capabilities/components/SkillsTab.tsx`（`PublishToMarketCard testId=skill-publish-card`）+ `SkillCard/SkillRow` 单条「发布」 | `SkillPublishDialog`（勾权限、`skillService.getUserSkillContent`） | `buildSkillSnapshot`（权限为空抛错） | `MarketplacePublishModal` |
| MCP | `features/mcp/components/McpPage.tsx`（`PublishToMarketCard testId=mcp-publish-card`） | `McpPublishDialog`（选我创建的 MCP） | `buildMcpSnapshot`（只带 env 键名） | `MarketplacePublishModal` |
| 应用 | **无入口**（ClawDao 侧没有「发布应用」动作；只有 ddn-hub 网页 `/user/marketplace/publish` 能发 `app` 类型） | — | — | — |

三条链路汇聚到同一个组件：`components/Marketplace/MarketplacePublishModal.tsx` → `DdnHubMarketplaceView path="/user/marketplace/publish"` → iframe `src = <adminBase>/user/marketplace/publish?embed=true`。

### 0.2 故障链（按代码事实排序）

| # | 位置 | 事实 | 判定 |
|---|---|---|---|
| **R1** | ddn-hub `website/src/app.tsx` L551-559 `onRouteChange` | `isEmbed`（`embed=true`）且 `pathname.startsWith('/user')`（`embedOnlyPaths` 首项就是 `/user`）⇒ **`history.replace('/marketplace'); return;`**。发布页路径正是 `/user/marketplace/publish` ⇒ **任何情况下都落到公共市场首页** | **确定性主因**：与登录态无关，三个入口必然如此，与截图完全一致（截图里就是公共 `/marketplace` 页） |
| **R2a** | ClawDao `MarketplacePublishModal.tsx` L71-80 | prefill `postMessage(..., window.location.origin)`：targetOrigin 是 **ClawDao 自己的 origin**（Tauri `tauri://localhost` / dev `http://localhost:1420`），而 iframe 是 ddn-hub（`http://localhost:8000` / `https://www.limschain.com`）≠ 同源 ⇒ 浏览器**丢弃**该消息 | 确定性（即使 R1 修好，正文也带不过去） |
| **R2b** | ddn-hub `website/src/pages/User/Marketplace/PublishEdit.tsx` L167 | `const ALLOWED = [\`${abs('/')}\`, \`${abs('/')}\`]` —— **两项是同一个市场域**，父窗口（ClawDao）origin 不在白名单 ⇒ 即使收到也 `return` | 确定性（两侧 origin 白名单互不认识） |
| **R2c** | `MarketplacePublishModal.tsx` L81 | 发出即 `setSent(true)`，界面显示「✓ 正文已带入」—— 浏览器丢消息时无反馈；无子 → 父 ack | 体验缺陷（误报成功） |
| **R3** | ddn-hub `utils/clawdaoClientAuth.ts` L169-171 | `applyClawDaoClientSession` 仅在 `daoId` 非空时写 `localStorage.currentDaoId`；多组织且 `needsDaoSelection` 时客户端 `session.daoId` 为空（fix-08 不静默取第一个）⇒ 网页端请求不带 `X-Dao-Id` | 条件触发（多组织用户） |
| **R3b** | ddn-hub `server/app/middleware/auth/appAuth.js` L1224 | 客户端凭证 `lims_` 是 `scope=user`（跨组织）令牌，缺 `X-Dao-Id` 时 **400「用户级令牌必须显式指定目标组织（X-Dao-Id），不允许自动选择默认组织」** | 与 R3 组合成多组织用户的 400 |
| **R4** | ddn-hub `website/src/config/routes` `/user/*` `access:'isLoggedIn'` + `UserContext` / `UserLayout` | 网页端以 `token + currentUser` 判登录，并 `getV1UserMe()` / `loadUserDaos()`；`lims_` 凭证能否被网页端会话接口接受、`UserLayout` 会不会跳 `/user/onboarding` —— **代码未证实，待真机验证** | 未验证（不作为主因，列为 R1/R2 修复后的下一步验证点） |
| **R5** | 产品缺口 | 「应用」在 ClawDao 侧没有发布入口；员工/技能/MCP 三个弹窗各写各的前置校验，没有统一的发布体验 | 设计动因 |

结论：**三个入口的「同一张错误页」由 R1 单独决定**；R2a/R2b/R3/R3b 是修好 R1 之后会依次暴露的第二层问题；R4 需真机确认。不要把 R1 与「token/权限问题」混为一谈。

## §1 方案：一个「去发布」入口 + 一个统一发布中心

### 1.1 信息架构

- **唯一按钮**：`去发布`（沿用现有 `PublishToMarketCard` 的视觉骨架与 `data-testid` 约定），出现在「能力」页顶部动作区 + 员工 / 技能 / MCP 三个页面；任何单条卡片上的「发布」也改为打开同一个窗口并预选该项。
- **一个窗口**：`UnifiedPublishCenter`（全屏大弹窗，约 1180×760，与现有 `MarketplacePublishModal` 同尺寸），三段式：
  1. **左栏 · 选内容**：四个类别页签（员工 / 技能 / MCP / 应用），各自列出「我可发布的内容」；每项带来源标签与可发布状态（可发布 / 缺权限 / 缺正文 / 缺命令）；
  2. **中栏 · 发布信息**：统一表单（名称、标识 slug、版本、分类、标签、简介、图标、定价、使用说明）+ 按类别的专属区块（技能=权限勾选；MCP=传输类型/命令/URL/环境变量键名；员工=成员数与引用工具；应用=关联项目）；
  3. **右栏 · 发布预览**：将提交的 `configSnapshot` 摘要（大小 KB、类型、落地说明、别人点「{verb}」会得到什么）+ 校验清单；底部主按钮 `提交审核`（次按钮 `保存草稿`）。
- 一次只提交**一项**（同一窗口切类别即可连续发布；需要批量时逐个提交，状态互不串）。理由：每项资产都是独立的草稿→提审→审计状态机，批量提交会把「哪一项被拒」变糊。

### 1.2 四类来源适配（唯一实现，不复制）

新增 `services/marketplace/publishSources.ts`：`PublishSourceItem { key; assetType; title; subtitle; sourceRef; status: 'ready' | 'needs-config' | 'blocked'; reason?; buildSnapshot(): MarketplaceSnapshot }`

| 类别 | 数据来源 | `buildSnapshot` | 前校验（发布前必须通过） |
|---|---|---|---|
| 员工 `employee` | 本地员工预设（employee-tab 的数据源） | 复用 `buildEmployeeTemplateSnapshot` | 无成员/无名称 ⇒ blocked |
| 技能 `skill` | `skillService` 我的技能（含 `isUserCreated`） | 复用 `buildSkillSnapshot`（`files` 优先、否则 `content`） | 未声明权限 ⇒ needs-config（窗口内勾权限后可变 ready）；无 SKILL.md 正文 ⇒ blocked |
| MCP `mcp` | MCP 注册表中「我创建的」 | 复用 `buildMcpSnapshot`（**只带 env 键名**） | `stdio` 缺 command / `http|streamable_http` 缺 url ⇒ blocked；无名称 ⇒ blocked |
| 应用 `app` | 我的项目（`apps/project` 服务） | `assetType:'app'` 的正文：项目名/简介 + 轻量 `app` 快照（不含组织内部数据），可带 `projectUuid` | 未选项目 ⇒ needs-config；`projectUuid` 是否在 ddn-hub 项目表内且属于我 ⇒ 由服务端 `_resolveProjectUuid` 校验，失败把 404「关联的项目不存在」原样显示 |

> 不再新增快照格式：员工/技能/MCP 三类沿用现有 `build*Snapshot`；`app` 的正文形态在实施第一步先与 ddn-hub 侧对一次「`app` 类型详情/安装对 `configSnapshot` 的消费方式」，再定字段。

### 1.3 落道路线（二选一，推荐 A）

**路线 A（推荐）· 客户端自有表单 + 直连 ddn-hub 用户资产 API**

- 提交：`POST /api/v1/marketplace/user/assets`（body：`type / slug / name / description / version / category / tags / icon / priceType / price / pointsCost / license / readme / configSnapshot / projectUuid`）→ 得 `uuid`（强制 `draft`）；
- 提审：`POST /api/v1/marketplace/user/assets/:uuid/submit` → 服务端串 AI 审计：`PASS ⇒ active`、`REVIEW/BLOCK/审计不可用 ⇒ pending` 入人工队列；
- 通道：复用既有 `accountFetch` + `getDdnHubAuthHeaders()`（`Authorization: lims_…` + `X-Dao-Id`，`issueClient.ts` / `officialGateway.ts` 已用同一机制）；
- 服务端硬约束（实施时客户端先做一遍同口径校验，避免把 400 抛给用户）：`type ∈ app/skill/mcp/prompt/employee/template`；`slug`、`name` 必填字符串；`(slug, type)` 唯一 ⇒ 409「slug + type 已存在」；`configSnapshot` 必须是 JSON 对象且 ≤ 512KB；创建即 `draft`。
- 收益：不受 R1（embed 重定向）与 R2（跨源消息）影响，彻底去掉 iframe；一次窗口内切 4 类连续发布；错误能精确到字段。代价：需要在客户端重画发布表单（字段与 ddn-hub 网页一致），并保证与网页端字段口径同步。

**路线 B（兜底 / 并存）· 修好既有 iframe 路线**

- B1：ddn-hub `embedOnlyPaths` 放行白名单（`/user/marketplace/publish` 放行，其余 `/user/*` 保持静默回 `/marketplace`）；
- B2：两侧 origin 白名单对齐——ClawDao 发送用 ddn-hub 的 origin（`new URL(getDdnHubAdminBaseUrl()).origin`），ddn-hub 用与 `marketplaceAuthBridge.isAllowedMarketplaceOrigin` 同一套父窗口 origin 白名单（`tauri://localhost` / `http://localhost:1420` / 线上域）；
- B3：prefill 加子 → 父 ack（`clawdao-publish-prefill-ack`），未收到 ack 前显示「正在带入…」，不再误报「✓ 正文已带入」；
- B4：`needsDaoSelection` 时按钮前置拦截：「请先在顶栏选择要发布的组织」（解决 R3/R3b 的 400）；
- 收益：改动小，发布表单/定价/审计全部沿用 ddn-hub；代价：仍是一个 iframe、一次只能发一项、消息协议脆弱。
- **无论走不走 A，B1/B2/B3/B4 都应修**（网页端与客户端之间的嵌入发布入口仍可能被外部 link/旧入口触发）。

### 1.4 提交流程（统一窗口内）

```
选择内容 → 可发布校验(needs-config/blocked 就地修) → 填发布信息 → 客户端预校验 → 创建草稿 → 提交审核 → 展示结果
  ├─ PASS → 「已上架到『发现』」→ 可跳发现 › 应用（plan 203 的卡片列表）
  ├─ REVIEW/BLOCK/审计不可用 → 「已提交，等待平台人工审核」（pending）
  └─ 失败（409/400/401/402 等）→ 原文展示服务端 msg + 定位到该字段
```

### 1.5 定价可编辑（不写死）

- 定价三选一：**免费 / 积分 / 付费**；选积分时出现「数量」输入框（正整数 1~100000），选付费时出现「¥ 金额」输入框（>0，可小数）；不再把 50 分 / ¥19 固定成按钮文案。
- 请求字段对齐 ddn-hub：`priceType: free|points|paid`、`pointsCost`（积分模式取输入值，否则 0）、`price`（付费模式取输入值，否则 0）。
- 客户端预校验：积分非正整数 / 售价 ≤0 ⇒ 红框 + 校验清单 ✕ + 提交按钮禁用；免费模式不校验金额。
- 默认值只是初值（50 分 / ¥19），用户随时可改；草稿与提交结果展示的定价取当前输入值。

### 1.6 AI 帮发布（内置技能 `publish-to-market`）

- **内置技能**：随客户端内置的 `publish-to-market`（不需要用户去市场安装），窗口右上「🤖 让 AI 帮我发布」调用它；它只是**替用户写表单**，不绕过表单、不绕过平台审核。
- **四步**：① 读内容（当前选中的员工/技能/MCP/应用）→ ② 查风险（技能权限是否声明、MCP 地址/命令是否缺、应用是否关联项目、是否依赖仅本机资源）→ ③ 起草文案（简介、标签、使用说明、分类；技能未声明权限时给**最小必要**权限建议）→ ④ 交审核（用户确认后才提交）。
- **不编造**：缺 `url`、缺来源项目、依赖仅本机知识库等，AI 不改也不猜，只列出原因让用户在表单里补（或直接标不可发布）。
- **不擅自改价**：AI 只展示当前定价与建议，金额始终以用户在表单里填的为准。
- **确认后才落地**：面板给 diff（原文 → 草拟），两个动作：「只填入表单」（落表后可改再提交）、「采用并提交审核」（填入后直接走 1.2 的 create → submit 流程）。

### 1.7 守卫（实施阶段）

| ID | 层级 | 断言 |
|---|---|---|
| G-204-1 | 组件测试 | 「去发布」在能力页与员工/技能/MCP 页存在且打开同一个 `UnifiedPublishCenter`；四类页签可切；`SkillPublishDialog` / `McpPublishDialog` 不再有独立弹窗 |
| G-204-2 | 组件测试 | 四类来源：ready/needs-config/blocked 判定（技能未声明权限 → needs-config；MCP 缺 command/url → blocked；应用未选项目 → needs-config）；快照构造调用既有 `build*Snapshot` |
| G-204-3 | 组件测试 | 提交流程：先 create 得 uuid 再 submit；PASS → 已上架文案；REVIEW → 待人工审核文案；409/400 → 原样显示服务端 msg 不吞；`needsDaoSelection` → 前置拦截不发请求 |
| G-204-4 | 源码守卫（剥注释） | `UnifiedPublishCenter` 不含 `iframe` / `DdnHubMarketplaceView`；请求一律走 `accountFetch` + `getDdnHubAuthHeaders`；不含 `window.location.origin` 作 postMessage 目标；若 B1 已修则 ddn-hub `app.tsx` 的 `embedOnlyPaths` 不含 `/user/marketplace/publish` 拦截（由 ddn-hub 侧守卫） |
| G-204-5 | 组件测试 | 定价不写死：切积分/付费出现可编辑输入框；改值后请求体 `priceType/pointsCost/price` 随之变化；非法值（积分 0/小数、售价 ≤0）红框 + 校验不过 + 提交禁用；免费模式不携带金额 |
| G-204-6 | 组件测试 | AI 帮发布：入口调用内置 `publish-to-market`；起草结果先给 diff 且**不直接提交**；「只填入表单」只改表单不发请求；「采用并提交审核」才走 create → submit；缺 url / 缺项目 / 仅本机依赖不被 AI 编造；定价不被 AI 擅自修改 |

## §2 实施拆分（本轮不做，评审后另开）

| # | 工作包 | 退出标准 |
|---|---|---|
| W0 | 真机确认 R4（`lims_` 能否通过网页端 `/user/*` 与 `getV1UserMe`） | 日志/截图；决定 B4 是否足够 |
| W1 | `publishSources.ts`（四类来源 + 校验 + 快照） | G-204-2 |
| W2 | `UnifiedPublishCenter` 窗口 + 入口替换（能力/员工/技能/MCP + 单条「发布」） | G-204-1/G-204-3 |
| W3 | ddn-hub 小修 B1（embed 白名单）+ B2/B3（若保留 iframe 兜底） | ddn-hub 守卫 |
| W4 | `app` 快照字段与 ddn-hub 对齐 + 发布后跳转发现 › 应用 | 证据 + 真机截图 |
| W5 | 定价可编辑（免费/积分数量/付费金额）+ 校验 + 请求字段落值 | G-204-5 |
| W6 | 内置技能 `publish-to-market` + AI 发布助手面板（diff → 填入 / 采用并提交） | G-204-6 |

## §3 风险与回滚

- 路线 A 在实施前需 1 次字段口径对齐（`app` 快照、`category` 枚举、`priceType` 枚举、`slug` 规则以 ddn-hub 网页表单为准）；未对齐不上线。
- 旧入口 `SkillPublishDialog` / `McpPublishDialog` 在切换期间保留但不再被任何按钮引用，删除由守卫兜底。
- 回滚：新窗口不落库即回退到旧 `MarketplacePublishModal`（旧代码保持可编译）。

## §4 验收

- 本轮（设计）：演示稿可交互走通「选内容 → 填信息 → 预览 → 提交 → 结果」；根因表每条都有代码位置。
- 实施后：G-204-1~4 全绿；真机四类各发一次截图（PASS 与 pending 各一）；`tsc --noEmit` 0 错；文件长度合规。

## §6 本轮记录（2026-12-30）

- 只做源码取证 + 设计 + 演示稿（`unified-publish-demo.html`）；**未改 ClawDao / ddn-hub 任何业务代码**。
- 取证确认：R1（ddn-hub `app.tsx` L551-559）是三个发布窗口显示公共市场页的确定性主因；R2a/R2b 是修好 R1 后的第二层断点；R3/R3b 为多组织条件触发；R4 列为待真机验证项。
- 设计结论：统一「去发布」入口 + `UnifiedPublishCenter` 窗口；落道推荐路线 A（客户端自有表单 + `accountFetch` + `getDdnHubAuthHeaders` 直连 `/api/v1/marketplace/user/assets` 与 `/submit`），并同步修 B1~B4 作为兜底。
- 2026-12-30（第二轮，按用户截图反馈改 demo）：
  - **定价不写死**：demo 的定价从固定「积分（50 分）/ 付费（¥19）」改为「免费 / 积分数量输入框 / 付费金额输入框」；同步补 `priceText/priceCheck`，积分 1~100000 整数、售价 >0，非法即红框 + 校验清单 ✕ + 提交禁用；预览、清单、草稿与提交结果都显示当前实际定价（见 §1.5、G-204-5）。
  - **AI 帮发布**：demo 增加「🤖 让 AI 帮我发布」按钮与 AI 发布助手面板（内置技能 `publish-to-market`）：读内容 → 查风险 → 起草文案（简介/标签/使用说明/技能最小权限）→ 交用户确认；给 diff；「只填入表单」/「采用并提交审核」两个动作；缺 url / 缺项目 / 仅本机依赖只提示不编造；不擅自改价（见 §1.6、G-204-6）。
  - 演示稿验证：无头 Chrome 跑通（积分 120 / 付费 88.5 清单与请求值、售价 0 禁用提交、AI 思考态 → diff → 填入 → 提交 PASS、MCP 缺 url 提示且提交禁用），无控制台报错。
