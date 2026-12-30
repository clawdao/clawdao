# 202 — 发现页版式对齐 demo（页签 / 双栏 / 应用卡片）

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：📝 草案（2026-12-30）
> 触发：用户 2026-12-30 截图反馈——客户端「发现」页仍是旧版式（创意=统计卡+宽表；反馈=左栏+Issue 工作台），与 `project-hub-redesign-demo.html` 的设计不同（demo：胶囊页签带计数、创意/反馈统一「左列表 + 右常驻详情」双栏、反馈无左栏、ClawDao 状态收页头、应用段为已上架应用卡片）。
> 前序：本单**修正 plan 199 的版式范围**——199 只落了数据同源 / 四段详情 / 文案统一，**没有落 demo 的页面版式**（199 §0.1/§0.3 明确保留了旧页头、旧列表、反馈左栏与应用段 iframe）；应用段卡片消费 ddn-hub v1.8.19 plan 061 W3 的 `GET /api/v1/public/apps`。

## §0 现场与取证（2026-12-30）

| 区域 | 现状（旧版式） | demo / 设计稿 | 结论 |
|---|---|---|---|
| 页头 | `发现` + 说明；右上小字面包屑 `创意 › 应用 › 反馈` + 引导 + 右栏开关 | `发现` + 说明；右上 `ClawDao 已连接 · 设备名`；下方胶囊页签 `创意 n ｜ 反馈 n ｜ 应用 n` | 页头改 demo；右栏开关/引导保留 |
| 创意 | 统计卡（创意总数/投票中/已达标）+ 宽表（6 列） | 左列表卡（标题 + 分类/状态/作者 + 票数胶囊），右常驻详情（徽章/标题/达标进度/详情/时间线/行动） | 改为双栏 |
| 反馈 | 左侧 `FeedbackSidePanel`（300px 常驻）+ `Issue 工作台`（作用域页签/统计/筛选/宽表） | 左列表 + 右常驻详情；无左栏；`ClawDao 已连接` 在页头 | 左栏收进「执行细节」抽屉；能力不丢；列表改卡片行 |
| 应用 | `DdnHubMarketplaceView`（iframe 市场） | 已上架应用卡片网格（名称/描述/目录/已上线/URL/打开） | 改为公开应用卡片（接口 061 W3）；内嵌市场入口仍在「员工 › 预设库」（`PresetDdnHubLauncher`） |
| 页签顺序 | `创意 › 应用 › 反馈`（箭头，2026-11-13 旧拍板 G14） | `创意 ｜ 反馈 ｜ 应用`（胶囊带计数） | 以 demo 为准；更新旧守卫 G14 |

## §1 方案

- **W1 页头 + 胶囊页签**：`DiscoverTab` 重写页头与页签行；默认段改为 `创意`；计数由子段回调（创意/反馈）+ `fetchPublicApps`（应用）汇总；保留 `discover-panel-toggle` 与右栏（文件/内容）；连接 chip 只读 `issue_agent_status`（30s 轮询，不触发配对副作用）。
- **W2 创意双栏**：`IdeasSegment` 去掉统计卡与宽表，改为 `grid` 双栏：左列表卡（`idea-table` 容器保留，行 `idea-open-{id}` / `idea-claim-{id}` 锚点保留）+ 右常驻 `SelectionPanel`（默认选中第一条，点行切换）。详情顶部补徽章/标题/元信息；四段顺序与 `data-detail-section` 不变（G-199-2 不破）。
- **W3 反馈双栏**：新增 `FeedbackDiscoverShell`（顶栏连接 chip / 作用域 / 操作 / 执行细节抽屉 + 双栏骨架）；`FeedbackSidePanel` 移入抽屉（默认收起，能力一个不少）；`FeedbackWorkbench` / `IssueTable` 新增 `layout='cards'` 卡片行（默认仍是表格，不影响既有直接渲染测试）；右侧常驻 `SelectionPanel`（默认第一条，点行切换）。
- **W4 应用段卡片**：新增 `publicAppsApi.ts`（`accountFetch` 唯一出口，`/api/v1/public/apps`）与 `DiscoverAppsSegment`（卡片网格、已上线徽章、`apps/<slug>`、在线地址、打开）；空态/失败明确。
- **W5 引导/守卫/回归**：`discover.tour.json` 改为新锚点（`discover.tabs` / `discover.apps` / `discover.note`）；更新旧守卫 G14、G-199-1、`tabTourAnchors` 锚点清单；新增 `plan202DiscoverLayout.test.tsx`；ABAB 变异；`tsc`、文件长度、全量受影响测试。

## §2 工作包

| # | 工作包 | 退出标准 |
|---|---|---|
| W1 | 页头 + 胶囊页签 + 应用计数 | 页签顺序/计数/默认段有测试 |
| W2 | 创意双栏 + 详情常驻 | 双栏、默认选中、行切换有测试 |
| W3 | 反馈双栏 + 执行细节抽屉 + 卡片列表 | 双栏、无左栏、抽屉能力、认领/交给 ClawDao/处理锚点有测试 |
| W4 | 应用卡片段 | 卡片字段/打开链接/空态有测试 |
| W5 | 守卫更新 + 新守卫 + 变异 + 回归 | 受影响测试全绿、`tsc` 0 错、文件长度无新增硬超阈值 |

## §3 守卫

| ID | 层级 | 断言 |
|---|---|---|
| G-202-1 | 组件测试 | 页签顺序 = 创意 / 反馈 / 应用，带计数；默认段为创意 |
| G-202-2 | 组件测试 | 创意为左右双栏，首条默认展示在右详情，点另一行后切换 |
| G-202-3 | 组件测试 | 反馈为双栏、默认无左栏；「执行细节」抽屉可打开且租约/回报能力仍在；列表卡片保留认领/托管/处理 |
| G-202-4 | 组件测试 | 发现 › 应用渲染 `/api/v1/public/apps` 卡片（名称/目录/已上线/URL/打开）；空态可读 |
| G-202-5 | 源码守卫（剥注释） | `DiscoverTab` 不再渲染内嵌市场 iframe；市场入口仍在预设库；应用取数走 `accountFetch` |

## §4 风险与回滚

- 旧守卫（G14 箭头顺序、G-199-1 默认应用市场）与本单冲突 ⇒ 属**设计变更**，同步改守卫并在 §6 注明，不是静默放宽。
- 反馈左栏能力（租约/回报/当前会话）移入抽屉而非删除；`FeedbackSidePanel` 组件与全部测试锚点保持不变。
- 应用段依赖 ddn-hub `/api/v1/public/apps`（061 W3，已实现）；接口不可用时显示空态/错误，不崩。
- 回滚：按文件回退；无数据迁移。

## §5 验收

- 自动化：`npx vitest run src/features/feedback src/apps/project src/onboarding --globals`；`npx tsc --noEmit`；`node scripts/check-file-length.mjs`。
- 真机：发现页三个页签版式与 demo 对照截图（待环境）。

## §6 实施记录

- 2026-12-30：计划建立（用户截图反馈发现页版式未按 demo 改）。
- 2026-12-30：**W1~W5 实施完成**（真机截图待环境）：
  - W1 页头 + 胶囊页签：`DiscoverTab.tsx` 改为「发现」页头 + 说明（`data-guide-id="discover.note"`）+ 右上 `DiscoverConnectionChip`（`useDiscoverConnection` 读 `issue_agent_status`，30s 轮询；已连接显示设备名）+ 引导入口 + 右栏开关（保留 `discover-panel-toggle` / `DiscoverSidePanel` 默认收起）；页签 `discover-segments`（`data-guide-id="discover.tabs"`）顺序改为 创意 / 反馈 / 应用（`data-segment=ideas/feedback/apps`，应用页签内 `data-guide-id="discover.apps"`），计数由子段 `onCountChange` 与应用列表已上线数汇总；默认段改为 `ideas`。
  - W2 创意双栏：`IdeasSegment.tsx` 去掉统计卡与宽表，改为 `idea-table` 左列表卡（行 `idea-row-{id}`、`idea-open-{id}`、`idea-claim-{id}`、`idea-votes-{id}`，含分类/状态/作者/申请状态）+ 右常驻 `idea-detail-pane`（`SelectionPanel`，默认首条，点行切换）；`DetailSection` 增 `hint`（达标进度 `x / y 票`、时间线条数）；`SelectionPanel` 创意头部按 demo 重排（阶段徽章/分类/已交付 → 标题 → 创意 #/作者/票数），四段顺序与 `data-detail-section` 锚点未动；全部认领抽屉/执行方式逻辑保留。
  - W3 反馈双栏：新增 `FeedbackDiscoverLayout.tsx`（顶栏作用域切换 + 自动领一条 + 刷新 + 执行细节；左 `feedback-list-pane` 卡片列表 + 右 `feedback-detail-pane` 常驻 `SelectionPanel`；执行细节抽屉默认收起，展开渲染原 `FeedbackSidePanel`，关闭按钮 `feedback-details-close`）；`FeedbackSegment` 增 `layout='workbench'|'discover'`（DiscoverTab 传 `discover`；默认仍 workbench 保持裸渲染兼容）、`onCountChange`；`IssueTable` 增 `layout='cards'`（`issue-row-*`/`data-selected`/`issue-open-*`，共用 `deriveIssueRowModel` 与全部认领/托管/处理/rehost 锚点）与 `selectedPublicNo`；抽出 `FeedbackFilterBar.tsx`、`FeedbackRuntimeNotices.tsx`、`FeedbackWorkbenchLayout.tsx`、`FeedbackSegmentOverlays.tsx`（`FeedbackSegment.tsx` 889 → 790 行，低于 800 硬阈值）。
  - W4 应用卡片段：新增 `apps/project/services/publicAppsApi.ts`（唯一出口 `accountFetch` → `/api/v1/public/apps?limit=200`，`normalizePublicApp` 形状归一化，非 2xx/业务错误抛人话）与 `DiscoverAppsSegment.tsx`（只展示 `online` 应用；卡片 `discover-app-card-{slug}`：名称/描述/`discover-app-online-{slug}` 已上线/`apps/{slug}`/在线 host/`discover-app-open-{slug}` 打开链接；空态 `discover-apps-empty`、失败 `discover-apps-error`、刷新 `discover-apps-refresh`）。
  - W5 引导/守卫：`onboarding/tours/discover.tour.json` 改新锚点 `discover.tabs`/`discover.apps`/`discover.note` 并重写步骤文案；`tabTourAnchors.test.ts` mustExist 同步；`feedbackGuard` G14 改为胶囊页签顺序 `ideas/feedback/apps`、无箭头分隔、应用段断言 `discover-apps`；`plan199` G-199-1 改为默认创意 + 应用卡片 + 源码不含市场 iframe；`plan123` G35、`plan178` 源码守卫（注册提示条改查 `FeedbackRuntimeNotices.tsx`）随重构更新，均属设计/抽文件同步非放宽；新增 `plan202DiscoverLayout.test.tsx` 9 例覆盖 G-202-1~5（页签顺序/计数/默认创意、创意双栏默认+切换、反馈双栏无左栏+切行+抽屉能力、应用卡片字段/链接/空态、源码守卫）。
  - ABAB 变异（均转红后还原全绿）：M1 默认段改 `apps`（G-202-1 红）；M2b 创意行点击不更新选中（G-202-2 红）；M3 DiscoverTab 不传 `layout="discover"`（G-202-3 红）；M4 应用徽章文案改「上线」（G-202-4 红）；M5 DiscoverTab 重新出现 `DdnHubMarketplaceView` 标识（G-202-5 红）。
  - 回归：`npx vitest run src/features/feedback src/apps/project src/onboarding --globals` 29 文件 423 例中 421 通过（仅剩 2 例基线失败：`tabTourAnchors` 的 `sessions.newSession` 锚点经 `newSessionGuideId` 透传到 `SessionListHeader` 非字面量 `data-guide-id`，属既有基线，与本单无关未动）；`npx tsc --noEmit` 0 错；`node scripts/check-file-length.mjs` 中 `packages/web` 无新增硬超阈值（`FeedbackSegment.tsx` 已 790 行；余下 3 条为主仓 clawdao 既有基线）。
  - 未做 / 说明：真机截图待环境；应用段由 iframe 市场改为已上架应用卡片（按 demo），内嵌市场入口仍在预设库 `openDdnHubMarketplaceWindow`（未删）；旧守卫冲突均为设计变更同步，见 §4。

### 2026-12-30 审计回查（对照 demo 设计稿、§1 方案与既有守卫）

- 修正项（均已改代码并补守卫）：
  1. **反馈右详情面板窄窗口被隐藏**：`FeedbackDiscoverLayout` 原 `hidden xl:block` ⇒ 1280px 以下整块详情消失（且点行不再自动展开右栏）；改为与创意一致的响应式双栏（`grid-cols-1 xl:grid-cols-[minmax(0,1.06fr)_minmax(380px,0.94fr)]`，窄窗口上下堆叠），G-202-3 增加「详情面板不得被 `hidden`」断言（变异 M8 转红）。
  2. **反馈页签计数口径**：原实现回报当前作用域 / 筛选后的条数（切「我的反馈」或筛类型后页签数字跟着变，偏离 demo 的「全部反馈总数」）；改为仅未筛选的「全部反馈」回报服务端 `total`，其它视图保持原计数；G-202-1 补「切我的反馈后计数仍为 2」断言（变异 M6 转红）。
  3. **应用卡片边界**：`normalizePublicApp` 原 `online !== false` 会把缺 `online` 字段的行当已上线 ⇒ 改为 `online === true`（缺字段按未上线）；在线但缺 URL 的行原在右下角显示「未上线」（与「已上线」徽章矛盾）⇒ 去掉；`publicAppsApi` 去掉吞异常的 `catch → []` 与误导注释，传输失败 / 非 2xx / 业务错误都抛人话（不出现 HTTP 状态码）；空态 / 失败由发现页显式展示；G-202-4 补无地址 / 缺 online 两例（变异 M7 转红）。
  4. **版式对齐小修**：应用卡片网格改回 demo 的 `minmax(340px,1fr)`；去掉发现 › 应用顶部与页头说明重复的一句话（保留刷新按钮）；创意图行选中加左侧强调条（对齐 demo `.lrow.on::before`）。
  5. **plan 123 / G15 守卫恢复强度**：G15「点创意标题 ⇒ 右栏内容打开」此前因详情内嵌常驻而误命中内嵌面板（右栏并未打开）；改为先点 `discover-panel-toggle` 展开右栏，再断言 `discover-side-panel` 内的 `selection-panel-idea` 文案（同时验证 plan 117/123 能力未被破坏）。
- 与 demo 的**有意偏差**（保留既有能力 / 计划约束，非遗漏）：
  - 页头保留引导入口（`GuideHelpButton`）与右栏开关（`DiscoverSidePanel` 默认收起，plan 123）；demo 仅有连接 chip。
  - 创意列表行保留「我来实现」箭头按钮（`idea-claim-*` 既有锚点）与只读票数胶囊（ClawDao 无客户端投票端点，投票仍在公开页）；demo 行内只有投票按钮。
  - 反馈卡片保留三道门、托管开关 / 原因行与认领 / 处理 / 重新托管按钮（plan W3 与 G-202-3、既有锚点要求），比 demo 单行 + 「可交给 ClawDao」徽章信息更密。
  - 发现 › 应用按设计稿 §0 第 11 行只给名称 / 描述 / 目录 / 已上线 / 在线地址 / 打开；未把 demo 我的应用卡片的「项目详情 / 同步状态」搬进发现页。
  - 计划 123「点列表行自动展开右栏」调整为「详情内嵌常驻 + 右栏手动展开且与选中内容同步」（demo 无右栏列；右栏作为既有能力保留）。
- 回归：`npx vitest run src/features/feedback src/apps/project src/onboarding --globals` 424 例中 422 通过（仍仅 2 例既有基线 `tabTourAnchors` 的 `sessions.newSession`）；`npx tsc --noEmit` 0 错；`check-file-length` 无新增硬超阈值；变异 M6 / M7 / M8 均转红并还原全绿。真机截图仍待环境。

### 2026-12-30 收尾：清理 2 例基线失败（tabTourAnchors）

- 根因：`sessions.newSession` / `sessions.list` 是经共享组件 prop 透传的锚点（员工页 `<SessionListHeader newSessionGuideId="sessions.newSession" />` → `SessionListHeader` 内 `{ 'data-guide-id': newSessionGuideId }`；`<SessionColumnShell guideId="sessions.list" />` → 同理），旧扫描只认字面量 `data-guide-id="..."`，且把 JSDoc 注释里的 `data-guide-id="sessions.list"` 误判成已落地。
- 修法（仅改守卫，不改产品代码/行为）：`tabTourAnchors.test.ts` 改用 TypeScript AST 扫描真实 JSX 属性（注释不计），并新增「调用点字面量传参 + 共享组件内透传到 data-guide-id」双条件解析；模板锚点判定保留。
- ABAB 变异（均独立转红后还原全绿）：去掉 `SessionListHeader` 透传 → `sessions.newSession` 两例红；去掉调用点 `newSessionGuideId` 传参 → 红；去掉 `SessionColumnShell` 透传（注释仍在）→ `sessions.list` 红（证明注释不再充当锚点）。
- 回归：`npx vitest run src/onboarding src/features/feedback src/apps/project --globals` 29 文件 424 例全绿；`npx tsc --noEmit` 0 错；文件长度无新增硬超阈值。

### 2026-12-30 口径修正（→ plan 203）

- 发现 › 应用的数据源由 `/api/v1/public/apps`（只投影 `app_instance`，本地为空且不含员工/技能/MCP）改为公开市场 `GET /api/v1/marketplace/asset`（`status='active'`），卡片泛化为应用/技能/MCP/员工/提示词/组织模板；空态文案改为主动提交发布，不再写「自动上线」。详见 [203](203-discover-published-assets.md)。
