# 199 — 发现统一：创意 / 应用 / 反馈 与进度同步

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：📝 草案（2026-12-30）
> 触发：用户 2026-12-30 反馈——发现页「创意 / 应用 / 反馈」要保留；创意页与反馈页流程相似，要统一并简化；公开创意页与客户端创意详情页要同步显示进度；「交给本机」统一改「交给 ClawDao 执行」。
> 取证：只读代码（`packages/web/src/apps/project/components/DiscoverTab.tsx`、`features/feedback/components/{IdeasSegment,FeedbackSegment,FeedbackSidePanel,IssueDrawer,IssueTable}.tsx`、`features/feedback/{ideasApi,ideaProject,ideaExecution,manageClient}.ts`、`apps/project/components/DiscoverSidePanel.tsx`、`features/feedback/__tests__/*`）；取证时间 2026-12-30。
> 前序/相关：ddn-hub v1.8.19 plan 061（进度投影与公开页字段，本单消费其契约）；ClawDao 2026-12-29 未提交改动（`ideaExecution.ts` 等，见 §0.1）；[`200`](200-apps-as-projects-workspace.md)、[`201`](201-task-center-restructure.md)。

## §0 现场与取证

### 0.1 已有实现（不另起炉灶）

| 能力 | 现有实现 | 结论 |
|---|---|---|
| 发现三段 | `DiscoverTab.tsx`：`SEGMENTS = 创意 / 应用 / 反馈`，默认 `apps`；「应用」= `DdnHubMarketplaceView`（iframe `/marketplace`）；右侧 `DiscoverSidePanel` 默认收起 | **保留三段与顺序**（创意 › 应用 › 反馈）；不改应用段内容 |
| 创意列表/详情 | `features/feedback/components/IdeasSegment.tsx`（657 行）+ `DiscoverSidePanel`；`ideasApi.ts` 取公开创意（`fetchIdeas` / `fetchIdeaSpec` / `ideaPublicUrl`） | 在现有组件上改，不新建页面 |
| 反馈列表/详情 | `FeedbackSegment.tsx`（888 行）、`FeedbackSidePanel.tsx`（370 行）、`IssueDrawer.tsx`、`IssueTable.tsx`；`manageClient.ts` | 在现有组件上简化，不新建第二套 |
| 执行闭环（未提交） | `ideaExecution.ts`（自动/手动模式、幂等启动、建本地项目 + 入队 `enqueueTask`）、`ideaProject.ts`（`docs/创意方案.md`）、`IdeasSegment.tsx` 30s 轮询 | **承接现有未提交改动**，不重做；提交时一并收口 |
| 进度时间线 | 公开 issue 进度在 ddn-hub `server/app/lib/issue-progress.js`；客户端读 `issue` 字段 | 复用服务端投影，不在客户端重算 |

### 0.2 缺口

1. **创意详情缺四段结构**：当前详情（侧栏/抽屉）没按「达标进度 → 创意详情 → 全流程时间线 → 行动区」统一；时间线常为空。
2. **反馈页过重**：`FeedbackSegment` / `FeedbackSidePanel` 含四块运维说明（修复终端 / 当前会话任务 / 租约 / 回报动作），信息密度高，与创意页两套骨架。
3. **进度不同源**：公开创意页与客户端各自拼字段；进度、阶段、时间线可能不一致（待 ddn-hub 061 提供统一 `progress` 契约）。
4. **文案混用**：「交给本机」「本机处理」在 `packages/web/src` 有 60 处（非测试）；Demo 要求统一「交给 ClawDao 执行」。
5. **操作未对齐**：公开页/平台有「认领并交给 ClawDao 执行」「批准并交给 ClawDao 执行」；客户端对应动作（我来实现、直接执行、进入会话）入口分散。

### 0.3 本轮不做

- 不做应用段（iframe 市场）的改版；不新增第四段。
- 不改 ddn-hub 侧 CMS/issue 接口（在 ddn-hub 061）。
- 不删除任何现有反馈/创意能力（租约、回报、承接单等保留，只重新分组/收起说明）。

## §1 方案

**骨架统一**
- 发现页保持三段 `创意 › 应用 › 反馈`；创意与反馈的详情（右侧 `DiscoverSidePanel` / `IssueDrawer`）共用同一四段渲染骨架：`进度（票数/阶段/项目/应用）→ 内容/详情 → 全流程时间线 → 行动区`。
- 反馈侧栏删除四块运维说明面板；「ClawDao 已连接」收进页头 chip；执行细节（租约/回报/承接单）合并到进度/时间线内展示，不再单独排列。
- 进度数据一律消费 ddn-hub 投影字段（061）：`stage / votes / threshold / project / application / timeline`，客户端只做展示映射，不二次推导阶段。

**行动统一**
| 场景 | 客户端动作 | 说明 |
|---|---|---|
| 创意未达标 | 「投票支持」+「我来实现」（提交实现计划申请） | 复用现有 `IdeasSegment` 逻辑 |
| 创意达标未认领 | 「认领并交给 ClawDao 执行」 | 复用 `ideaExecution` 自动模式（建本地项目 + 入队任务） |
| 创意审批通过 | 自动模式检测 `accepted/implemented` 即执行；手动模式给「打开应用 / 直接执行 / 进入会话」 | 复用现有 `ideaExecution`，不改协议 |
| 反馈 | 「认领处理」「交给 ClawDao 执行」「验证通过」 | 复用 `manageClient.ts`；文案统一 |

**文案**：`交给本机` / `本机处理` / `本机执行` → `交给 ClawDao 执行` / `ClawDao 处理` / `ClawDao 执行`；保留「本机」仅用于真正的设备语义（如「这台电脑」），逐条评审。

## §2 工作包

| # | 工作包 | 内容 | 退出标准 |
|---|---|---|---|
| W1 | 三段与页头 | 保留 `创意 › 应用 › 反馈`；页头说明与「ClawDao 已连接」chip；应用段保持 iframe 不变 | 现有 `discover-segment-*` 测试更新通过 |
| W2 | 创意详情四段 | `IdeasSegment` + 侧栏：达标进度（票/阈值/步骤条）、创意详情、时间线、行动区；时间线消费服务端 `timeline` | 组件测试（有进度、有时间线、行动按阶段） |
| W3 | 反馈简化 | `FeedbackSegment` / `FeedbackSidePanel`：移除左侧四块说明面板，改四段骨架；保留认领/交给 ClawDao/验证能力 | 现有反馈测试更新通过；操作路径不丢 |
| W4 | 进度同源 | `ideasApi.ts` 增加对 `progress` 字段的类型与映射（服务端未上线时兼容旧字段，不崩） | 单测：有/无 `progress` 均正确渲染 |
| W5 | 文案统一 | `packages/web/src` 非测试 0 处「交给本机」；提示/日志/toast 用 ClawDao 口吻 | `grep` 守卫 + 全量受影响测试 |
| W6 | 回归与真机 | vitest 受影响文件 → 全量；`tsc --noEmit`；真机走 投票→达标→认领执行→审批通过→上线 路径 | 证据归档（截图/命令输出） |

## §3 守卫

| ID | 层级 | 断言 | 防的回归 |
|---|---|---|---|
| G-199-1 | 组件测试 | `discover-segments` 顺序 = 创意 › 应用 › 反馈，且应用段仍渲染 iframe/市场容器 | 误删「应用」 |
| G-199-2 | 组件测试 | 创意详情四段按顺序出现；时间线条数与数据一致 | 结构回退 |
| G-199-3 | 源码守卫（剥注释） | `packages/web/src` 非测试文本不含「交给本机」 | 文案回流 |
| G-199-4 | 组件测试 | 反馈侧栏不再渲染四块运维说明；认领/交给 ClawDao/验证按钮仍在 | 简化误删能力 |
| G-199-5 | 单测 | `progress` 字段缺失时走旧字段兜底，不抛错 | 接口灰度期崩溃 |

## §4 风险与回滚

- 服务端 `progress` 字段未上线前，客户端必须可回退到旧字段（W4 兜底）；上线顺序：ddn-hub 061 → ClawDao 199。
- `FeedbackSegment` 888 行、`IdeasSegment` 657 行接近 800 行阈值 → 拆分展示子组件，不加豁免。
- 未提交的 `ideaExecution.ts` 等改动是本单前置：先提交现有闭环（或在本单 W1 之前落一个 `chore`/`feat` 提交），防止并行会话清理未跟踪文件。
- 回滚：单 commit 回退；发现页组件无数据迁移。

## §5 验收

- 自动化：`cd packages/web && yarn vitest run src/features/feedback src/apps/project`；`yarn typecheck`；受影响 lint。
- 真机：发现页三段切换；创意 007 认领 → 审批 → 自动执行 → 上线；公开页与客户端进度一致；反馈详情简化后操作可用。
- 证据：截图 + 测试输出归档 `outputs/`。

## §6 实施记录

- 2026-12-30：计划建立（草案）。未改业务代码。
- 2026-12-30 11:20：**W1~W5 实施完成**（W6 真机待环境）：
  - W1 三段与页头：`DiscoverTab.tsx` 保留 `创意 › 应用 › 反馈` 三段与箭头分隔（默认仍落「应用」段，引导锚点 `discover.market` / `discover.install` 不动）；应用段仍为 `DdnHubMarketplaceView path="/marketplace"`（iframe 市场，未改）。
  - W2 创意详情四段：新增 `components/DetailSection.tsx`（统一段壳 + `data-detail-section` 顺序锚点，`DETAIL_SECTION_ORDER = progress/content/timeline/action`）与 `components/IdeaProgressPanel.tsx`（`IdeaProgressPanel` / `IdeaProgressTimeline` / `IssueProgressPanel` / `IssueTimeline`）；`SelectionPanel.tsx` 改写为创意/反馈共用四段骨架：创意 = 达标进度（票数/阈值/步骤条/项目/应用）→ 创意详情 → 时间线（消费服务端 `progress.timeline`）→ 行动区（按 `progress.stage` 给动作：voting 去公开页投票 + 我来实现；ready 认领并交给 ClawDao 执行；reviewing 审批提示；claimed/building 查看执行；online 打开应用；offline 已下线）；反馈 = 处理进度（`context.progress` / `project`，缺失兜底状态文案）→ 问题详情（描述/公开评论/相似 issue，保留 plan 126 S4 代发标注）→ 处理时间线（`context.timeline`）→ 行动提示。创意行动区通过 `onIdeaAction` 回调委托 `IdeasSegment` 既有认领抽屉（`onRegisterDetailAction` 登记），不在详情另起一套。
  - W3 反馈简化：`FeedbackSidePanel.tsx` 收敛为两层——① `ClawDao 已连接/连接中/未连接` 紧凑 chip（保留 `device-status-card` 锚点，含登录/重试/重连）；② 「当前进度」（当前会话任务 + 「服务端状态 / 本机」两行 + `bound-local-execution` + `在老板页打开`，并保留 `report-actions-agent-badge` 代发标注）；③ 「执行细节（租约 / 回报）」折叠区**默认收起**，展开后 `lease-panel`（心跳/释放）与 `report-actions`（评论/进展/反问/完成回报、Alert 均保留），能力一个不少。
  - W4 进度同源：`types.ts` 新增 `IdeaProgress` / `IdeaProgressStep` / `IdeaProgressTimelineEvent` / `IdeaProgressProject` / `IdeaProgressApplication` / `FeedbackIssueProgress` / `FeedbackProjectBrief` / `FeedbackTimelineItem`，`FeedbackIdea` 增 `progress?` / `threshold?`，`FeedbackIssueContext` 增 `progress?` / `project?` / `timeline?` / `events?`；`ideasApi.ts` 新增 `normalizeIdeaProgress` / `extractIdeaProgress` / `fetchIdeaProgress`（按 `publishedPostId` 详情取 `data.progress`，失败按 slug 兜底，均失败返回 null），`fetchIdeas` 映射 `progress` 与 `threshold`；`deriveIdeaStatus` / 旧字段保持兼容。
  - W5 文案统一：`manageClient.ts:211` 「已认领并交给本机 ClawDao 处理…」→「已认领并交给 ClawDao 执行（进度只在这台电脑上）。」；`grep -rn "交给本机" packages/web/src`（非测试，剥注释）0 处。
  - 守卫：新增 `features/feedback/__tests__/plan199DiscoverUnified.test.tsx`（13 例：G-199-1 三段顺序+应用市场容器+源码；G-199-2 创意/反馈四段顺序、时间线条数、按阶段行动（voting/building/offline）与 onIdeaAction 回调、源码顺序；G-199-3 非测试源码 0 处「交给本机」+ 提示口吻；G-199-4 左栏默认无 `bound-task-card`/`lease-panel`/`report-actions`、chip 显示已连接、展开后能力全在、主区 `claim-CL-9`/`manage-toggle-CL-9`/`交给 ClawDao`/`handle-CL-9` 仍在；G-199-5 normalize 脏数据安全返回、组件无 progress 兜底不崩、`fetchIdeaProgress` 映射/失败返回 null、列表映射保留 progress/阈值与老接口 null）。
  - ABAB 变异（均转红后还原全绿）：M1 `SelectionPanel` 时间线段 id 改成 content（段顺序守卫红 1 例）；M2 `fetchIdeas` progress 映射改 null（G-199-5 红 1 例）；M3 `detailsOpen` 默认 true（G-199-4 红 3 例）；M4 文案回退「交给本机」（G-199-3 红 2 例）。
  - 回归：`npx vitest run src/features/feedback src/apps/project --globals` 19 文件 265 例全绿；`npx tsc --noEmit` 0 错；`node scripts/check-file-length.mjs` 新增/修改文件均未新增超硬阈值（既有 `FeedbackSegment.tsx` 889 行为基线超长，未改）。
  - 已知 / 待办：ddn-hub agent 详情路径（`issue_agent_detail` → `/api/v1/agent/issues/:no`）目前只回 `{ issue, context: { comments, similar, crash } }`，尚未下发 `progress/project/timeline`（061 W3 落在公开/作者详情）；客户端已按可选字段消费，缺失时走状态兜底文案，待服务端补齐后自动生效（不在 199 改 ddn-hub 接口）。W6 真机走查（投票→达标→认领执行→审批→上线）待环境。
- 2026-12-30（补记）：页面版式未在 199 落地（199 只做数据同源 / 四段详情 / 文案统一），发现页页头、胶囊页签、创意/反馈双栏与应用卡片版式由 **plan 202** 承接并对齐 demo；本单 G-199-1 的旧版式断言（默认应用段 + iframe 市场）已按设计变更同步改到 plan 202。
