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
  2. **中栏 · 解析结果（只读）+ 发布设置**：顶部一条步骤条（① 选择内容与安装包 → ② 解析源文件 → ③ 确认并提交审核，对齐 ddn-hub 发布页结构）。字段区**没有输入框**：名称 / 标识 / 版本 / 简介 / 分类 / 标签 / 权限 / 命令或地址 / 工具引用等全部从该项的**源文件**解析，每行标明来源（如 `SKILL.md › display_name`）；解析失败时显示红色「解析失败：」清单（逐条指到文件与字段）+「查看源文件」「让 AI 补全源文件」；下方只留「发布设置（平台字段）」= 定价（唯一可改字段）与发布身份，以及源文件原文（代码即真相）；
  3. **右栏 · 安装包与发布预览**：安装包卡片（文件名、大小、包内文件清单，**用户安装用的就是这份包，发布时上传同一份**）、将提交的 `configSnapshot` 摘要、校验清单（字段全部读自源文件 / 权限 / 只带 env 键名 / 定价 / 大小）、上架后落地说明；底部主按钮 `提交审核`（次按钮 `保存草稿`）。
- 一次只提交**一项**（同一窗口切类别即可连续发布；需要批量时逐个提交，状态互不串）。理由：每项资产都是独立的草稿→提审→审计状态机，批量提交会把「哪一项被拒」变糊。

### 1.2 四类来源适配（唯一实现，不复制）

新增 `services/marketplace/publishSources.ts`：`PublishSourceItem { key; assetType; title; subtitle; sourceRef; status: 'ready' | 'needs-config' | 'blocked'; reason?; buildSnapshot(): MarketplaceSnapshot }`

字段来源一律是**源文件**（用户能看到的、也是安装包里的那一份），不在表单里手填：

| 类别 | 源文件（解析来源） | 安装包（与用户安装同一份） | `buildSnapshot` | 解析失败（缺字段/不合法） |
|---|---|---|---|---|
| 员工 `employee` | `~/.clawdao/employee-templates/<slug>.md` 的 frontmatter（name / slug / version / role / description / category / tags / tools / prompt） | `<slug>-<version>.template.json` + `prompts/` + `tools/` | 复用 `buildEmployeeTemplateSnapshot` | 缺 name/slug/version/description ⇒ 需补全；含 `knowledge_base`（仅本机） ⇒ 不可发布 |
| 技能 `skill` | `~/.clawdao/skills/<id>/SKILL.md` 的 frontmatter（对齐 ddn-hub 技能包校验：`name` / `version` / `display_name` / `display_name_en` / `description_zh` / `description_en` + `metadata.permissions` 等）与**正文** | `<slug>-<version>.zip`（≤3MB，至少 `SKILL.md`，可带 `references/`、`scripts/`） | 复用 `buildSkillSnapshot`（正文取 SKILL.md 正文，`files` 优先） | 逐条列出缺哪个 frontmatter 字段（与 ddn-hub 上传解析同口径）⇒ 需补全；未声明权限 ⇒ 需补全；正文为空 ⇒ 需补全 |
| MCP `mcp` | `~/.clawdao/mcpRegistry.json › servers[id]`（id / name_zh / description_zh / version / transportType / command+defaultArgs / url / requiredEnvKeys） | `mcp-<id>-<version>.json`（**只带 env 键名，绝不带值**） | 复用 `buildMcpSnapshot` | `stdio` 缺 command / `http|streamable_http` 缺 url ⇒ 需补全；无 name_zh / description_zh ⇒ 需补全 |
| 应用 `app` | 项目的 `clawdao.project.json`（name / slug / version / description / category / tags / projectUuid / projectDir） | `<slug>-<version>.zip`（项目目录 + 项目清单） | `assetType:'app'` 的正文（项目名/简介 + 轻量 `app` 快照，不含组织内部数据） | 缺 `projectUuid` ⇒ 不可发布（先在项目里认领/同步）；缺 name/slug/version/description ⇒ 需补全 |

> 不再新增快照格式：员工/技能/MCP 三类沿用现有 `build*Snapshot`；`app` 的正文形态在实施第一步先与 ddn-hub 侧对一次「`app` 类型详情/安装对 `configSnapshot` 的消费方式」，再定字段。
> 兼容映射：ClawDao 现有 SKILL.md 多为 `name` / `description` / `metadata.version` 写法（如 `ls ~/.clawdao/skills/*/SKILL.md` 可证）；解析层兼容读取 `metadata.version` 并以 `description` 作为中文简介的回退展示，但 `display_name` / `display_name_en` / `description_en` 等 ddn-hub 必填项缺失时**不改在表单里补**，而是明确报「缺哪个字段、在哪个文件的 frontmatter 里改」。

### 1.3 落道路线（二选一，推荐 A）

**路线 A（推荐）· 客户端自有窗口（源文件解析 + 上传安装包）+ 直连 ddn-hub 用户资产 API**

- 提交：`POST /api/v1/marketplace/user/assets`（body：`type / slug / name / description / version / category / tags / icon / priceType / price / pointsCost / license / readme / configSnapshot / projectUuid`，值由源文件解析得出；技能/应用另上传安装包）→ 得 `uuid`（强制 `draft`）；
- 提审：`POST /api/v1/marketplace/user/assets/:uuid/submit` → 服务端串 AI 审计：`PASS ⇒ active`、`REVIEW/BLOCK/审计不可用 ⇒ pending` 入人工队列；
- 通道：复用既有 `accountFetch` + `getDdnHubAuthHeaders()`（`Authorization: lims_…` + `X-Dao-Id`，`issueClient.ts` / `officialGateway.ts` 已用同一机制）；
- 服务端硬约束（实施时客户端先做一遍同口径校验，避免把 400 抛给用户）：`type ∈ app/skill/mcp/prompt/employee/template`；`slug`、`name` 必填字符串；`(slug, type)` 唯一 ⇒ 409「slug + type 已存在」；`configSnapshot` 必须是 JSON 对象且 ≤ 512KB；创建即 `draft`。
- 收益：不受 R1（embed 重定向）与 R2（跨源消息）影响，彻底去掉 iframe；一次窗口内切 4 类连续发布；**发布信息从源文件解析，上传的包与安装用同一份**；错误能精确到「哪个文件的哪个字段」。代价：需要在客户端实现解析器与打包（与 ddn-hub 网页端字段口径保持同步）。

**路线 B（兜底 / 并存）· 修好既有 iframe 路线**

- B1：ddn-hub `embedOnlyPaths` 放行白名单（`/user/marketplace/publish` 放行，其余 `/user/*` 保持静默回 `/marketplace`）；
- B2：两侧 origin 白名单对齐——ClawDao 发送用 ddn-hub 的 origin（`new URL(getDdnHubAdminBaseUrl()).origin`），ddn-hub 用与 `marketplaceAuthBridge.isAllowedMarketplaceOrigin` 同一套父窗口 origin 白名单（`tauri://localhost` / `http://localhost:1420` / 线上域）；
- B3：prefill 加子 → 父 ack（`clawdao-publish-prefill-ack`），未收到 ack 前显示「正在带入…」，不再误报「✓ 正文已带入」；
- B4：`needsDaoSelection` 时按钮前置拦截：「请先在顶栏选择要发布的组织」（解决 R3/R3b 的 400）；
- 收益：改动小，发布表单/定价/审计全部沿用 ddn-hub；代价：仍是一个 iframe、一次只能发一项、消息协议脆弱。
- **无论走不走 A，B1/B2/B3/B4 都应修**（网页端与客户端之间的嵌入发布入口仍可能被外部 link/旧入口触发）。

### 1.4 提交流程（统一窗口内）

```
选择内容 → 解析源文件(缺字段/语义冲突就地标红) → 确认解析结果(仅定价可改) → 打包安装包 + 预校验 → 创建草稿 → 提交审核 → 展示结果
  ├─ PASS → 「已上架到『发现』」→ 可跳发现 › 应用（plan 203 的卡片列表）
  ├─ REVIEW/BLOCK/审计不可用 → 「已提交，等待平台人工审核」（pending）
  └─ 失败（409/400/401/402 等）→ 原文展示服务端 msg；409 指向「改源文件里的标识」而非手改表单
```

### 1.5 定价可编辑（不写死）

- 定价三选一：**免费 / 积分 / 付费**；选积分时出现「数量」输入框（正整数 1~100000），选付费时出现「¥ 金额」输入框（>0，可小数）；不再把 50 分 / ¥19 固定成按钮文案。
- 请求字段对齐 ddn-hub：`priceType: free|points|paid`、`pointsCost`（积分模式取输入值，否则 0）、`price`（付费模式取输入值，否则 0）。
- 客户端预校验：积分非正整数 / 售价 ≤0 ⇒ 红框 + 校验清单 ✕ + 提交按钮禁用；免费模式不校验金额。
- 默认值只是初值（50 分 / ¥19），用户随时可改；草稿与提交结果展示的定价取当前输入值。

### 1.6 AI 帮发布（内置技能 `publish-to-market`）

- **内置技能**：随客户端内置的 `publish-to-market`（不需要用户去市场安装），窗口右上「🤖 让 AI 帮我发布」调用它；**它不改表单（表单已无输入框），只读源文件、补源文件**：补丁写回源文件后由同一套解析器重新解析，字段仍以源文件与安装包为准；不绕过平台审核。
- **四步**：① 读源文件（当前选中项的源文件 + 正文）→ ② 校验字段（缺哪个 frontmatter / 配置字段、是否引用仅本机资源、是否带密钥）→ ③ 起草源文件补丁（如 SKILL.md frontmatter 补 `version / display_name / display_name_en / description_zh / description_en`；员工模板补 `description`）→ ④ 交用户确认（写回源文件并重新解析 / 写回、重解析并提交审核）。
- **不编造**：缺 `url`（MCP）、缺 `projectUuid`（应用）、依赖仅本机知识库（员工）——AI 不改也不猜，只列出原因并禁用提交；源文件已齐全时只做校验并给「直接提交审核」。
- **不擅自改价**：AI 只展示当前定价，金额始终以「发布设置」里用户填的为准。
- **确认后才落地**：面板给 diff（「源文件里没有」→ 新值，并标出文件路径），两个动作：`写回源文件并重新解析`（先不提交）、`写回、重解析并提交审核`（重新解析通过后才走 1.4 的 create → submit）。

### 1.7 源文件即真相：解析规则与安装包（本轮新增）

- **原则**：信息全部在代码/文件里定义（用户能改的也只有文件和 `clawdao.project.json` / `mcpRegistry.json`），发布窗口不再提供手填输入框；**发布上传的包 = 用户安装用的包**，两侧读同一份，不会再出现「发布的写一套、安装的读另一套」。
- **解析器**（实施时放 `services/marketplace/publishParse.ts`，纯函数、无 IO）：
  - 技能：解析 `SKILL.md` 的 YAML frontmatter（标量、数组、一级嵌套），必填 `name / version / display_name / display_name_en / description_zh / description_en`，`metadata.permissions` 至少一项；正文非空。错误文案与 ddn-hub 上传解析一致：「缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写」等。
  - 员工：解析员工模板 `.md` frontmatter（`name / slug / version / role / description / category / tags / tools / prompt`）；含 `knowledge_base` ⇒ 不可发布（本机资源不会随包走）。
  - MCP：解析 `mcpRegistry.json` 对应项（`id / name_zh / description_zh / version / transportType / command+defaultArgs 或 url / requiredEnvKeys`）；`stdio` 缺 command、`http|streamable_http` 缺 url 均报明确错误；**只带键名，不带任何值**。
  - 应用：解析 `clawdao.project.json`（`name / slug / version / description / category / tags / projectUuid`）；缺 `projectUuid` ⇒ 不可发布。
- **安装包**：技能打 zip（`SKILL.md` + `references/` 等，≤3MB，对齐 ddn-hub 上传限制）；员工打模板 JSON（`presets` + `prompts/` + `tools/`）；MCP 打 `mcp-<id>-<version>.json`；应用打项目目录 zip。客户端用同一份包做「上传 → 服务端解析/审计」，安装侧 `installSkillAsset / employeeImport / mcpImport` 读同一份。
- **可编辑字段只剩定价**（见 §1.5）：它不是内容信息，是平台发布策略；默认取源文件里的 `price_type`（缺省 free），发布者可覆盖。

### 1.8 守卫（实施阶段）

| ID | 层级 | 断言 |
|---|---|---|
| G-204-1 | 组件测试 | 「去发布」在能力页与员工/技能/MCP 页存在且打开同一个 `UnifiedPublishCenter`；四类页签可切；`SkillPublishDialog` / `McpPublishDialog` 不再有独立弹窗 |
| G-204-2 | 组件测试 | 四类来源 ready / 需补全 / 不可发布判定由**源文件解析**得出（技能缺 frontmatter 字段 → 需补全并逐条给「缺哪个字段」；MCP 缺 command/url → 需补全；含 `knowledge_base` 员工、缺 `projectUuid` 应用 → 不可发布）；快照构造调用既有 `build*Snapshot` |
| G-204-3 | 组件测试 | 提交流程：先 create 得 uuid 再 submit；PASS → 已上架文案；REVIEW → 待人工审核文案；409/400 → 原样显示服务端 msg 不吞；`needsDaoSelection` → 前置拦截不发请求 |
| G-204-4 | 源码守卫（剥注释） | `UnifiedPublishCenter` 不含 `iframe` / `DdnHubMarketplaceView`；请求一律走 `accountFetch` + `getDdnHubAuthHeaders`；不含 `window.location.origin` 作 postMessage 目标；若 B1 已修则 ddn-hub `app.tsx` 的 `embedOnlyPaths` 不含 `/user/marketplace/publish` 拦截（由 ddn-hub 侧守卫） |
| G-204-5 | 组件测试 | 定价不写死：切积分/付费出现可编辑输入框；改值后请求体 `priceType/pointsCost/price` 随之变化；非法值（积分 0/小数、售价 ≤0）红框 + 校验不过 + 提交禁用；免费模式不携带金额 |
| G-204-6 | 组件测试 | AI 帮发布：调用内置 `publish-to-market`；结果先给源文件 diff 且**不直接提交**；`写回源文件并重新解析` 只改源文件不请求；`写回、重解析并提交审核` 需重新解析通过才走 create → submit；缺 url / 缺 projectUuid / 仅本机知识库不被 AI 编造；定价不被 AI 擅自修改 |
| G-204-7 | 组件 + 源码守卫 | 中栏**无手填输入框**（除定价与数值输入）：不含名称/标识/版本/简介/分类/标签的 `input/textarea/select`；每行解析结果带来源标注（`SKILL.md › xxx`）；解析失败清单原文含「缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写」类文案；上传/安装用同一份安装包（`installSkillAsset` / `employeeImport` / `mcpImport` 与本窗口包构造字段一致） |

## §2 实施拆分（本轮不做，评审后另开）

| # | 工作包 | 退出标准 |
|---|---|---|
| W0 | 真机确认 R4（`lims_` 能否通过网页端 `/user/*` 与 `getV1UserMe`） | 日志/截图；决定 B4 是否足够 |
| W1 | `publishSources.ts`（四类来源 + 校验 + 快照） | G-204-2 |
| W2 | `UnifiedPublishCenter` 窗口 + 入口替换（能力/员工/技能/MCP + 单条「发布」） | G-204-1/G-204-3 |
| W3 | ddn-hub 小修 B1（embed 白名单）+ B2/B3（若保留 iframe 兜底） | ddn-hub 守卫 |
| W4 | `app` 快照字段与 ddn-hub 对齐 + 发布后跳转发现 › 应用 | 证据 + 真机截图 |
| W5 | 定价可编辑（免费/积分数量/付费金额）+ 校验 + 请求字段落值 | G-204-5 |
| W6 | 内置技能 `publish-to-market` + AI 发布助手面板（读源文件 → 校验 → 源文件补丁 → 写回重解析 / 提交） | G-204-6 |
| W7 | `publishParse.ts` 源文件解析器（四类 frontmatter / json 解析 + 与 ddn-hub 同口径错误文案）+ 安装包打包（技能 zip ≤3MB / 模板 json / MCP json / 项目 zip） | G-204-2 / G-204-7 |
| W8 | 中栏改为只读解析结果（带来源标注）+ 右栏安装包卡 + 解析失败清单（查看源文件 / 让 AI 补全） | G-204-7 |

## §3 风险与回滚

- 路线 A 在实施前需 1 次字段口径对齐（`app` 快照、`category` 枚举、`priceType` 枚举、`slug` 规则以 ddn-hub 网页表单为准）；未对齐不上线。
- 旧入口 `SkillPublishDialog` / `McpPublishDialog` 在切换期间保留但不再被任何按钮引用，删除由守卫兜底。
- 回滚：新窗口不落库即回退到旧 `MarketplacePublishModal`（旧代码保持可编译）。

## §4 验收

- 本轮（设计）：演示稿可交互走通「选内容（源文件/安装包）→ 解析（只读带来源）→ 缺字段报错 → AI 写回源文件重解析 → 确认定价 → 提交 → 结果」；根因表每条都有代码位置。
- 实施后：G-204-1~7 全绿；真机四类各发一次截图（PASS 与 pending 各一，且技能/应用上传的安装包能被 `installSkillAsset` / 应用安装端原样装回）；`tsc --noEmit` 0 错；文件长度合规。

## §6 本轮记录（2026-12-30）

- 只做源码取证 + 设计 + 演示稿（`unified-publish-demo.html`）；**未改 ClawDao / ddn-hub 任何业务代码**。
- 取证确认：R1（ddn-hub `app.tsx` L551-559）是三个发布窗口显示公共市场页的确定性主因；R2a/R2b 是修好 R1 后的第二层断点；R3/R3b 为多组织条件触发；R4 列为待真机验证项。
- 设计结论：统一「去发布」入口 + `UnifiedPublishCenter` 窗口；落道推荐路线 A（客户端自有表单 + `accountFetch` + `getDdnHubAuthHeaders` 直连 `/api/v1/marketplace/user/assets` 与 `/submit`），并同步修 B1~B4 作为兜底。
- 2026-12-30（第二轮，按用户截图反馈改 demo）：
  - **定价不写死**：demo 的定价从固定「积分（50 分）/ 付费（¥19）」改为「免费 / 积分数量输入框 / 付费金额输入框」；同步补 `priceText/priceCheck`，积分 1~100000 整数、售价 >0，非法即红框 + 校验清单 ✕ + 提交禁用；预览、清单、草稿与提交结果都显示当前实际定价（见 §1.5、G-204-5）。
  - **AI 帮发布**：demo 增加「🤖 让 AI 帮我发布」按钮与 AI 发布助手面板（内置技能 `publish-to-market`）：读内容 → 查风险 → 起草文案（简介/标签/使用说明/技能最小权限）→ 交用户确认；给 diff；「只填入表单」/「采用并提交审核」两个动作；缺 url / 缺项目 / 仅本机依赖只提示不编造；不擅自改价（见 §1.6、G-204-6）。
  - 演示稿验证：无头 Chrome 跑通（积分 120 / 付费 88.5 清单与请求值、售价 0 禁用提交、AI 思考态 → diff → 填入 → 提交 PASS、MCP 缺 url 提示且提交禁用），无控制台报错。
- 2026-12-30（第三轮，按用户截图「ddn-hub 发布技能：上传压缩包自动解析，缺字段报 SKILL.md frontmatter」改 demo）：
  - **信息全部来自源文件，不手填**：demo 改为真实解析器（读取 mock 的 `SKILL.md` frontmatter / 员工模板 `.md` frontmatter / `mcpRegistry.json` 项 / `clawdao.project.json`），中栏字段全部只读并标来源（`SKILL.md › display_name` 等）；发布的包就是「安装包」卡片里那份（技能 `.zip`、员工 `.template.json`、MCP `.json`、应用 `.zip`），右栏明示「用户装的就是这一份」。
  - **解析失败对齐 ddn-hub 文案**：周报生成器技能缺 `version / display_name / display_name_en / description_zh / description_en` 时逐条报「缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写」等；员工缺 `description`、MCP 缺 `url`、含本机知识库、应用缺 `projectUuid` 各有明确报错；按钮只有「查看源文件 / 让 AI 补全源文件」，没有手填框。
  - **AI 改为补源文件**：`publish-to-market` 生成补丁（diff 标出文件路径与要加的 frontmatter 行），动作改为「写回源文件并重新解析」「写回、重解析并提交审核」；不能编造的值（MCP url、projectUuid、本机知识库）只提示并禁用提交；定价仍不被 AI 改动。
  - **定价保留可编辑**：移入「发布设置（平台字段，不属于内容包）」，作为唯一可改字段；其余字段无输入框。
  - 新增 §1.7（解析规则与安装包）、G-204-7 / W7 / W8；演示稿无头 Chrome 验证：解析成功 12 字段带来源、skl-2 五条报错 → AI 补丁 → 写回重解析 → 提交 PASS、emp-2 补 `description`、emp-3/mcp-2/app-3 不可发布且 AI 禁用、定价 120 积分生效 / 0 被拦、未选组织前置拦截、刷新后状态还原，无控制台报错。
