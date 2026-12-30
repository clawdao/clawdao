# 201 — 任务中心重排：视图与类别正交

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：📝 草案（2026-12-30）
> 触发：用户 2026-12-30 反馈——任务页「本来是 3 类，结果单独拉出来一类，看不太懂，逻辑混乱，需要重新排版」：列表 / 日历 / 统计是全局视图操作；队列作业（定时 / 循环、应用安装等）、定时任务（本地调度定义）、托管承接单（创意任务、issue 修改等）要一目了然、关系清晰。
> 取证：只读代码（`packages/web/src/features/task-center/TaskCenterPanel.tsx`（587 行，TABS = 列表 / 日历 / 统计 / 承接任务）、`CalendarView.tsx`、`TaskList.tsx`、`unifiedTask.ts`（654 行）、`taskStats.ts`、`orchestration.ts`、`scheduleTruth.ts`、`useManagedIssues.ts`、`__tests__/*`）；取证时间 2026-12-30。
> 前序/相关：本仓 plan 122 / 124 / 133 / 134（任务中心与运行时偏好，回归基线）；[`199`](199-discover-unified-progress.md)（托管承接单来源）；[`200`](200-apps-as-projects-workspace.md)。

## §0 现场与取证

### 0.1 已有实现（不另起炉灶）

- `TaskCenterPanel.tsx` 四个页签：`list`（列表）、`calendar`（日历）、`stats`（统计）、`managed`（承接任务）；`managed` 是同一批数据的另一种切面（按 `sourceRef` 取子集），与列表/日历/统计不在同一维度 → 用户困惑的根因。
- 统一数据出口：`selectUnifiedTasksWithManaged`（`unifiedTask.ts`）；任务来源 `source` 含 `scheduled` / `queue` / `managed`（按 `unifiedTask.ts` 现状）；统计单一出口 `selectTaskStats`；日历语义 `calendarModel.ts`。
- 现有能力：`computeQueuePool` / `computeOrchestratorPool` / `computeUrgentSlots`（`orchestration.ts`）；`useManagedIssues`（托管承接单轮询）；`CreateTaskModal`。
- 测试基线：`__tests__/taskCenterPanel.dispatch.test.tsx`、`unifiedTask.test.tsx`、`managedTaskActions.test.tsx`、`plan122Guards/plan124Guards`、`taskBadgeCount.test.ts` 等。

### 0.2 缺口

1. **维度混用**：视图（列表/日历/统计）与类别（队列作业/定时任务/托管承接单）不是正交轴，`managed` 作为第四页签与另外三个并列。
2. **缺类别说明卡**：队列作业（循环任务 / 应用安装 / 立即执行）、定时任务（本地调度定义，到点生成队列作业）、托管承接单（创意任务、issue 修改等）没有来源说明与容量，用户看不懂三类关系。
3. **列表未分段**：混合列表没有按类别分组；日历未按类别着色；统计未按类别分卡。
4. **无「新建任务」统一入口**（列表/日历/统计顶部操作不一致）。

### 0.3 本轮不做

- 不改任务执行引擎、`taskQueue`、调度器、托管协议（只改任务中心的展示与筛选）。
- 不把「派工」塞回任务中心（沿用 fix-39（38/39）口径：派工不在任务中心）。
- 不删任何现有任务操作（重试/删除/切换/立即执行等）与现有测试覆盖的行为。

## §1 方案

**正交两轴**
- 视图轴（全局操作）：`列表` / `日历` / `统计`（3 个，替代原 4 个）。
- 类别轴（筛选）：`全部` / `队列作业` / `定时任务` / `托管承接单`（`source` 映射：`queue` / `scheduled` / `managed`；「全部」不过滤）。
- 顶部放「新建任务」全局按钮；类别以卡片行展示：名称 + 说明 + 容量/状态计数（复用 `orchestration.ts` + `selectTaskStats`，**不现算数组**，避免 React #185 红线）。

```
任务中心        [新建任务]
视图: 列表 | 日历 | 统计
类别: [队列作业 n] [定时任务 n] [托管承接单 n]   ← 卡片，带来源说明与容量
列表: 按类别分段（无数据段折叠为一行空态）
日历: 同一份日历，按类别着色/可切换筛选
统计: 按类别分卡（总览 / 类别明细）
```

## §2 工作包

| # | 工作包 | 内容 | 退出标准 |
|---|---|---|---|
| W1 | 视图与类别状态 | `TaskCenterPanel`：`tab` 改 3 项；新增 `category` 状态（all/queue/scheduled/managed）；`managed` 不再是 tab | 现有 `taskCenterPanel` 测试更新并通过 |
| W2 | 类别卡片行 | `TaskCategoryCards` 组件：每类计数、来源说明、容量（队列池/编排池/待验收）；数据来自既有 selector / `orchestration` | 组件测试（计数与筛选联动） |
| W3 | 列表按类别分段 | `TaskList`/`UnifiedTaskList` 增加按类别分组渲染；保持现有行操作（重试/删除/切换/立即执行） | 现有任务操作测试全绿 + 分段测试 |
| W4 | 日历按类别 | 日历沿用已有事件模型，加类别筛选/着色；不改变日期落点语义 | 日历测试 |
| W5 | 统计按类别 | `StatCards`/`selectTaskStats` 增加按类别分卡；保持统计单一出口 | 统计测试 |
| W6 | 回归 | vitest 受影响 + 全量（任务中心 + feedback 托管来源）；`tsc`；真机 | 证据归档 |

## §3 守卫

| ID | 层级 | 断言 | 防的回归 |
|---|---|---|---|
| G-201-1 | 组件测试 | 视图页签只有 3 个（列表/日历/统计），不存在「承接任务」tab | 维度混用回归 |
| G-201-2 | 组件测试 | 类别筛选 `managed` 时列表只剩托管承接单；`all` 时含三类 | 筛选/切面错误 |
| G-201-3 | 组件测试 | 类别卡片计数与 `selectTaskStats` 一致（不现算） | React #185 / 口径分叉 |
| G-201-4 | 组件测试 | 日历按类别着色/筛选后条数正确 | 日历回归 |
| G-201-5 | 组件测试 | 列表行既有操作（重试/删除/立即执行/切换定时）仍可用 | 重排误删能力 |

## §4 风险与回滚

- `TaskCenterPanel.tsx` 587 行 + 新增类别卡片可能超 800 行 → 拆到 `components/TaskCategoryCards.tsx` 等文件。
- 既有测试大量引用 `managed` tab / 文本「承接任务」→ 逐条更新并写清是「迁移」不是「删除」。
- 统计数据全部走 selector，禁止在组件内 `.filter` 生成新数组传入 selector（React #185 红线，`TaskCenterPanel.tsx` 顶部注释已警示）。
- 回滚：单 commit 回退；无数据迁移。

## §5 验收

- 自动化：`cd packages/web && yarn vitest run src/features/task-center`；`yarn typecheck`；受影响 lint。
- 真机：任务中心三视图切换；三类筛选；列表操作；日历着色；统计分卡；新建任务。
- 证据归档 `outputs/`。

## §6 实施记录

- 2026-12-30：计划建立（草案）。未改业务代码。
- 2026-12-30 11:00：W1~W5 实施完成（真机验收待补环境）：
  - W1 视图与类别状态：`TaskCenterPanel` 的 `TABS` 改为 3 项（列表 / 日历 / 统计），`managed` 不再是页签；新增 `category` 状态（`all` / `queue` / `scheduled` / `managed`）与 `taskCategory.ts`（类别唯一定义 + 筛选/分组纯函数，面板内不现算 `.filter(...status...)`，守住 plan 122 G11）。
  - W2 类别卡片行：`components/TaskCategoryCards.tsx`（全部 / 队列作业 / 定时任务 / 托管承接单；计数取 `selectTaskStats.bySource`，容量取 `computeQueuePool` / `computeOrchestratorPool`）。
  - W3 列表按类别分段：`all` 时按队列作业 / 定时任务 / 托管承接单三段渲染（无数据段折叠为一行空态，托管空态沿用 `task-center-managed-empty`）；筛选时单段渲染；行操作（立即执行 / 暂停 / 编辑 / 删除 / 历史 / 绑定项目）全部保留。
  - W4 日历按类别：`CalendarView` 新增 `colorBySource`（格子按当天类别画色点 + 类别图例 + 选中日类别徽章），日期落点语义不变；筛选走 `visibleTasks`。
  - W5 统计按类别分卡：`taskStats.ts` 新增 `bySource`（与 `total` / `byStatus` 同一次遍历）；新增 `components/TaskCategoryStats.tsx`；`UnifiedStatsDetail` 拆到 `components/UnifiedStatsDetail.tsx`（行为与 testid 不变）。
  - 守卫：`__tests__/plan201TaskCenterRestructure.test.tsx`（G-201-1~5 + `taskCategory` 单测，11 例）；ABAB 变异 4 项（filter 短路 / `bySource` 漏加 / 日历不着色 / `onToggle` 断开）均转红后还原全绿。
  - 回归：`vitest run src/features/task-center` 11 文件 225 例全绿；`tsc --noEmit` 0 错；文件长度 `TaskCenterPanel.tsx` 617 行（< 800）。
  - 未做：真机截图/操作验收（当前无桌面端运行环境）待补。
