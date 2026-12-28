# features/feedback —— 客户端「反馈 / 创意」工作台

> 归属：**v1.0.34** / plan **117**（发现页闭环 + 右侧栏 + 错误人话化）+ plan **113**（界面去开发者化）+ plan **099 §22**（工作台本体）。
> 入口：**「发现」页内分段切换**（**创意 › 应用 › 反馈**，箭头样式）—— 按 ddn-hub plan 018 §1.2 ⑬，**不作为工作台独立 Tab**。
> ⭐ 发现页**常驻一列右侧栏**（「文件」fileManager / 「内容」选中条目）⇒ 点列表行在右栏打开，不糊抽屉在主区（plan 117）。

## 功能边界

| 段 | 能做什么 | 数据源 |
|---|---|---|
| **反馈 › 反馈队列** | 浏览队列（口径可切「全部 / 可认领」）/ 筛选 / 分诊 / 认领（抢单或按编号）/ 评论 / 进展 / 反问 / 结案申请 / 心跳续租 / 释放租约 | ddn-hub `POST+GET /api/v1/agent/issues/**`（**设备令牌**） |
| **反馈 › 我的** | 我提交的问题 + 我的贡献（等级 / 完成数 / 评分）+ **等级阶梯说明** | ddn-hub `GET /api/v1/user/issues` + `GET /api/v1/contributors/me`（**用户登录态**） |
| **创意** | 浏览 / **认领**（填实现计划 ⇒ 远端建项目 + 本地自动建项目文件夹） | ddn-hub 公开 CMS `postType=idea` + 既有 `POST /api/v1/cms/posts/:postId/claim`（**用户登录态**） |

> ⭐ **v1.0.34 / plan 121**：「我的问题 / 我的贡献」从**设置页**搬到这里
> （用户 2026-11-14 图3 批注：「mv 到「发现」-「反馈」页面」）；设置页那一页只剩
> **隐私与数据**（体验改进计划 + 本机匿名标识），标签也随之改名。

## ⭐ 「看得见 ≠ 能认领」（plan 121 · 跨仓 plan 021）

用户 2026-11-14 图4 批注：「用户等级阻碍了用户看到所有 反馈 列表吗？当前是系统管理员 admin，
居然也看不到任何错误反馈信息」「等级不够无法认领，但是**不能不让看吧**」。

⇒ 取数有**两条路**（`features/feedback/browseQueue.ts` 编排）：

| 路 | 条件 | 能看 | 能认领 |
|---|---|---|---|
| **设备链路** `/api/v1/agent/issues` | 登录（服务端 plan 021 后**不再要求 L3+**） | **全量队列**（`view=all`） | 需贡献者 L3+（P1 还要 5 单 + 4.5 分；P0 仅 `official` 档） |
| **公开只读** `/api/v1/public/issues` | **任何人** | 公开条目（不含私有） | ❌ 一律禁用 |

- ⭐ 客户端**不复制**判据（plan 113 硬边界 #2）：降级态直接禁用认领，并说明「未连接修复终端，暂时只能浏览」。
- ⭐ 设备链路的**默认口径不变**（= 可认领池 / 抢单候选）：全量队列要显式传 `view=all`。
- ⭐ 管理员：服务端给 `official` 档 ⇒ 可领 P0；`/api/v1/contributors/me` 回 `isAdmin` ⇒ 界面显示管理员徽标。

## ⭐ 三条硬边界

1. **凭据不出渲染进程**：设备令牌 `cld_…` 与租约令牌 `lt_…` 只存在 sidecar
   （`~/.clawdao/issue-agent/credentials.json` + `issue-agent/lease.ts` 内存）。
   前端只有 `leaseTokenMasked`；所有租约内操作只传 `publicNo`。
   ⭐ **用户 JWT 不落盘**：自动连接时它只在内存里过一下，换来一把窄权限设备令牌
   （plan 099 §9.6 / ADR-045）。
2. **判据只有服务端一份**：列表项的 `claimable` / `claimBlockedReason` 由服务端给出，
   客户端**不复制**「status + type」判据；**能不能认领创意也以服务端为准**（422 时原样展示原因）。
3. **界面不出现开发者契约**：接口路径 / 契约表 / 「待新增」徽章 / 流程草图 / 配对码输入框
   **一律不进用户界面**（plan 113；守卫 `__tests__/feedbackGuard.test.tsx` 的 G8）。
4. **错误只说人话**：`{"error":"…"}` / `[tauri/web] Command "…" failed: HTTP 4xx` 这类**原始串**
   **不直接显示**；统一走 `services/gatewayError.ts` 的 `toUserFacingError()`（剥不出来时原样保留）。
   （plan 117；守卫 G16）

## ⭐ 两条身份路径（别混）

| 场景 | 身份 | 端点 | 谁签发 |
|---|---|---|---|
| 修复终端（反馈页） | **设备令牌** `cld_…` | `/api/v1/agent/**` | 登录用户**自助签发**（`pair-by-user`，需贡献者 L3+）/ 后台配对码 |
| 认领创意（创意页） | **用户登录态** JWT | `/api/v1/cms/posts/:id/claim` | 服务端直接建**项目** |

⇒ 创意的认领**不需要**设备令牌：它产出的是**项目**，不是要修的 issue。

## 模块地图

| 文件 | 职责 |
|---|---|
| `types.ts` | sidecar 命令返回形状（与 `packages/clawdao/src/server/issue-agent/client.ts` 一一对应） |
| `constants.ts` | 状态 / 类型 / 优先级元数据（**唯一一份**） |
| `agentApi.ts` | sidecar 命令桥（`invoke('issue_agent_*')`） |
| `useAutoPair.ts` | **登录即自动连接**修复终端（幂等；JWT 不落盘） |
| `ideasApi.ts` | 创意取数 + **认领**（复用 ddn-hub 既有端点，打**源帖 id**） |
| `ideaProject.ts` | 认领后**自动建本地项目**（文件夹 + 绑定远端 uuid + README） |
| `sessionBinding.ts` | 「当前会话正在处理哪条 issue」（客户端本地状态） + `#CL-1234` 引用解析 |
| `format.ts` | 时间 / 时长格式化（纯函数，便于单测）；⭐ 相对时间已提到 `utils/relativeTime.ts`（plan 127，此处再导出） |
| `components/FeedbackSegment.tsx` | 反馈页主区（工具栏 / 列表 / 分诊） |
| `components/FeedbackSidePanel.tsx` | 左列（连接状态 / 任务卡 / 租约心跳 / 回报动作） |
| `components/IssueDrawer.tsx` | 右侧抽屉（**只留认领流**：认领响应里的私有崩溃摘要 / 关联任务） |
| `components/IssueTable.tsx` | 列表表格（标题 / 「详情」⇒ 同一个落点：右栏「内容」） |
| `components/TriagePanel.tsx` | 分诊视图 |
| `components/IdeasSegment.tsx` | 创意页（列表 + 认领抽屉；标题 ⇒ 右栏「内容」） |
| `components/SelectionPanel.tsx` | ⭐ 右栏「内容」页签（创意详情 / issue 详情 + 评论 + 相似 issue） |
| `components/DeviceStatusCard.tsx` | 修复终端**连接状态**（已连接 / 连接中 / 未登录 / 失败） |
| `components/DrawerShell.tsx` | 右侧抽屉外壳（遮罩 / Esc 关闭 / 640px） |
| `components/parts.tsx` | 小块 UI（Tag / 按钮 / 分段 / 提示条 / 空态） |
| `components/MyIssuesSegment.tsx` | 「我的」视角（我提交的问题 + 我的贡献 + 等级阶梯） |
| `browseQueue.ts` | **取数编排**：设备链路 →（不可用时）公开只读降级；判断「设备链路不可用」 |

## 相关计划与契约

- 客户端侧：clawdao `docs/plans/v1/v1.0.34/117-discover-loop-ui-and-side-panel.md`（发现页闭环 + 右侧栏 + 错误人话化）
  / `113-feedback-ideas-ui-simplify.md`（去开发者化）
  / `099-client-issue-loop.md` §22（工作台本体）/ §23（剩余台账）
- 服务端侧：ddn-hub `docs/plans/v1/v1.8.13/020-agent-auto-pair-by-user.md`（自助签发）
  / `019-agent-issue-browse-and-claim-endpoints.md`（浏览与按编号认领）
- 设计稿：ddn-hub `docs/design/demo/feedback-clawdao-client.html`（**其接口对照表与流程草图已被 plan 113 移出界面**）
