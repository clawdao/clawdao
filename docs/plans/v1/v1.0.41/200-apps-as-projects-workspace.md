# 200 — 应用即项目：应用工作区与删除治理

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：📝 草案（2026-12-30）
> 触发：用户 2026-12-30 反馈——客户端「应用就是项目」，不要独立「项目」Tab；「项目详情」从弹窗改为完整项目/任务页面（计划 / 任务 / 资产 / 成员）；应用文件夹与在线状态要在；删除权限：进行中/已完成仅平台管理员可删；新建项目弹窗参考（名称 / 指令 / 连接器 / 员工）。
> 取证：只读代码（`packages/web/src/App.tsx` 侧栏 7 项、`apps/apps-page.tsx`、`apps/project/components/{ProjectsPage,ProjectList,ProjectCard,ProjectCreateModal,DeleteProjectDialog,ProjectDetail,ProjectSettings,useProjectSync}.tsx`、`apps/project/services/{performProjectDelete,projectStore,projectMeta}.ts`、`apps/project/apps/project types.ts`）；取证时间 2026-12-30。
> 前序/相关：ddn-hub v1.8.19 plan 060（项目工作区数据与删除权限，本单消费其接口）；ClawDao `features/feedback/ideaProject.ts`（本地项目目录约定）；[`199`](199-discover-unified-progress.md)、[`201`](201-task-center-restructure.md)。

## §0 现场与取证

### 0.1 已有实现（不另起炉灶）

| 能力 | 现有实现 | 结论 |
|---|---|---|
| 主导航 | `App.tsx` 侧栏 7 项：老板 / 员工 / 任务 / 空间 / 能力 / 应用 / 发现（**无独立「项目」Tab**，已符合用户要求） | 保持，不加项目 Tab |
| 应用页 | `apps/apps-page.tsx`（`AppsPage`）渲染 `ProjectsPage`；`ProjectsPage` 头部注释「项目 Tab 主页面」，只剩「我的项目」子视图 | 将「应用」与「项目」统一命名与入口，减少「应用/项目」两套说法 |
| 项目卡片/列表 | `ProjectList.tsx`、`ProjectCard.tsx`；`ProjectDetail.tsx` 旧会话逻辑已砍，运行/打开走 `AppRunnerModal` | 复用列表与卡片；详情改为完整工作区页面 |
| 创建项目 | `ProjectCreateModal.tsx`（名称/路径等） | 扩展：项目名称（≤15 字）、指令、连接器、员工 |
| 删除项目 | `DeleteProjectDialog.tsx` + `services/performProjectDelete.ts`（本地项目：归档/删除确认） | 复用对话框；按来源与状态加权限门 |
| 应用同步 | `useProjectSync.ts`、`projectStore.ts`、`projectDiscovery.ts` | 复用 |

### 0.2 缺口

1. **项目详情不是完整页面**：当前卡片操作只有打开/运行/设置（弹窗），没有「计划 / 任务 / 资产 / 成员」工作区页。
2. **无项目工作区数据映射**：计划事项、资产、成员、执行配置（instruction/connectors/employees）在客户端无模型与 API 映射（服务端在 ddn-hub 060 W3）。
3. **新建项目弹窗字段不足**：缺指令、连接器、员工。
4. **删除权限未分级**：本地项目（无 `remoteProjectUuid`）与平台项目（`source.json` 记 `remoteProjectUuid`/`applicationId`）混用同一删除确认；未区分「待启动可删 / 进行中或已完成仅平台管理员可删 / 可申请删除」。
5. **应用文件夹与在线状态**：应用目录 slug 为本地文件夹名（含历史 `~/.clawdao/projects/...` 与中文名）；缺语义短目录规范、文件夹分组、在线状态徽章与「同步状态」。
6. **「应用」与「项目」文案分裂**：界面同时出现「项目」「应用」；需统一为「应用（项目）」口径，代码层保留 `project` 命名兼容 IPC。

### 0.3 本轮不做

- 不改 `~/ClawDao/projects/*` 既有目录的物理位置；不强制迁移老目录（只对新建生成语义 slug）。
- 不重写 `project.slice` / Tauri 文件命令；不新建第二套本地项目存储。
- 不实现平台端页面（在 ddn-hub 060 W6）。

## §1 方案

- **入口**：保留侧栏「应用」为唯一入口；`ProjectsPage` 的「我的应用 / 项目」用统一文案；项目工作区页作为 `AppsPage` 内部路由态（非新 Tab）。
- **项目工作区页**（从应用卡片「项目详情」进入）：面包屑「我的应用 › 项目名」；头部（名称、状态、来源、负责人、创建/更新时间、删除按钮）；统计条 + 完成度；页签 `任务 / 计划 / 资产 / 成员`；右侧 `关联应用 / 执行配置 / 项目资料`；任务行内「交给 ClawDao 执行」「验收通过」「详情」。
- **来源三态**：`idea`（创意认领，复用 `source.json` 的 `remoteProjectUuid/applicationId`）、`feedback`（反馈修复项目）、`manual`（手动 / 本地应用上传）。
- **删除门**：
  - 本地应用（无远端项目）：保持本地归档/删除（现有 `DeleteProjectDialog` 能力），不涉及平台权限；
  - 远端项目（有 `remoteProjectUuid`）：`待启动（平台 status=0）` 可本地删除并调平台删除；`进行中/已完成（status=1/2）` 客户端按钮锁定 → 可「申请删除」调 ddn-hub 060 W2 接口；平台管理员通过后项目归档，本地应用下线（不删本地目录，可给「移除本地记录」二次确认）。
- **执行配置**：表单读写平台 `settings.executionConfig`（instruction/connectors/employees），本地缓存只在离线展示。

## §2 工作包

| # | 工作包 | 内容 | 退出标准 |
|---|---|---|---|
| W1 | 项目工作区页 | 新增 `ProjectWorkspace`（可放 `apps/project/components/`）：头部/统计/四页签/右侧栏；从 `ProjectCard`「项目详情」进入；不改侧栏导航 | 组件测试 + 截图；旧打开/运行不丢 |
| W2 | 计划/资产/成员/执行配置 | 调 ddn-hub 060 W3 接口；无网络/字段缺失降级展示；越权提示走后端 403 文案 | 单测 + 联调记录 |
| W3 | 新建项目弹窗 | 名称（≤15 字）、指令（默认模板）、连接器多选、员工多选；提交创建项目并写入执行配置 | 组件测试；表单校验 |
| W4 | 删除权限与申请删除 | 远端项目按 status 分级；锁定态弹「仅平台管理员可删除」+「申请删除」；本地面板仍走现有归档/删除 | 组件测试 + 与 ddn-hub 联调 |
| W5 | 应用文件夹与在线状态 | 新建文件夹分组；新建应用校验语义 slug（2–29 位小写字母/数字/连字符）；卡片显示在线徽章 / 在线地址 /「同步状态」 | 组件测试；`lead-audit` 类 slug 用例 |
| W6 | 命名与回归 | 界面文案统一「应用（项目）」；`grep` 守卫；vitest 受影响 → 全量；`tsc`；真机 | 证据归档 |

## §3 守卫

| ID | 层级 | 断言 | 防的回归 |
|---|---|---|---|
| G-200-1 | 组件测试 | 侧栏仍为 7 项且无「项目」；应用页可进入项目工作区页 | 误加项目 Tab |
| G-200-2 | 组件测试 | 项目工作区四页签顺序 任务/计划/资产/成员；右侧三卡存在 | 结构回退 |
| G-200-3 | 组件测试 | 远端项目 status=1/2 且非管理员：删除按钮禁用/锁定，显示「仅平台管理员可删除」并能提交申请 | 删除权限回归 |
| G-200-4 | 组件测试 | 新建项目弹窗含指令/连接器/员工，空名称不允许提交 | 表单回归 |
| G-200-5 | 单测 | 语义 slug 校验：非法（大写/空格/过短/过长/重复）拒绝 | 目录规范回归 |

## §4 风险与回滚

- 与 ddn-hub 060 有接口先后依赖：先服务端 W1/W3，再客户端 W2/W4；服务端未上线时客户端按特性降级（隐藏入口而不是报错）。
- `ProjectsPage.tsx` 已接近 600 行，新增工作区要拆文件，避免 >800 行。
- `ProjectDetail.tsx` 有历史测试/引用，改造前先补行为测试（coding-standards §11）。
- 回滚：单 commit 回退；无数据库迁移。

## §5 验收

- 自动化：`cd packages/web && yarn vitest run src/apps/project src/features/feedback`；`yarn typecheck`；受影响 lint。
- 真机：应用页 → 项目详情（完整页）→ 计划/资产/成员操作 → 任务交给 ClawDao → 验收；删除权限锁定 + 申请；新建项目带配置；新建文件夹/应用。
- 证据归档 `outputs/`。

## §6 实施记录

- 2026-12-30：计划建立（草案）。未改业务代码。
- 2026-12-30 09:50：按用户拍板同步（见 ddn-hub 060 §1/§6）：
  - **「专家」全部改「员工」**：ClawDao 无专家概念，有 `features/agent-manager` 员工（`Employee { id, name, roleTitle, ... }`）；执行配置字段名为 `employees`（`{ id, name }` 快照数组），选项来源为本地员工/组织员工（`features/agent-manager`、`features/org-editor`），不再出现 `experts`。
  - D3 冻结键：`projects.settings.executionConfig = { instruction, connectors, employees }`；`connectors` 为已接入 MCP 服务标识（与 `employee.mcpServers` 同源）。
  - D1/D2/D4 服务端契约在 ddn-hub 060：计划/资产独立子表、成员复用 `project_members`、删除申请独立表 + 站内通知、结案/回退条件更新幂等；客户端按 060 W3/W5 接口消费。
  - 实施顺序不变：060 W1/W3 → 200 W2；060 W2/W5 → 200 W4。
- 2026-12-30 11:12：**W1~W5 实施完成**（W6 真机待环境）：
  - W1 项目工作区页：新增 `components/ProjectWorkspace.tsx`（面包屑「我的应用 › 项目名」+ 头部名称/状态/来源/路径/删除门 + 统计条 + 四页签 + 右侧三卡；从 `ProjectCard`「详情」进入，`ProjectsPage` 内部 `workspaceTarget` 路由态，**侧栏仍 7 项无「项目」**）；`ProjectCard` 保留旧「运行 / 主页 / 终端 / 详情(打开)」，`h3` 点击仍走旧 `onOpen`（`AppRunnerModal`），卡片「详情」按钮接 `onOpenWorkspace`；任务行「交给 ClawDao 执行」「验收通过」「详情」。
  - W2 计划/资产/成员/执行配置：新增 `services/projectWorkspaceApi.ts`（`accountFetch` 唯一出口 + `getDdnHubAuthHeaders` 唯一凭证入口；消费 060 的 workspace / plans CRUD+complete / assets CRUD / members add+duty / execution-config GET/PUT / delete-requests POST+GET / projects POST+DELETE）；归一化层脏数据安全（`normalizeWorkspace` / `normalizeExecutionConfig`）；无绑定/无网络降级展示（本地提示 + 重试）；403 文案透传（`ProjectApiError` 带 status/code；`isAdminOnlyDeleteError` 识别 `PROJECT_DELETE_ADMIN_ONLY` 与原文）。
  - W3 新建项目弹窗：`ProjectCreateModal` 增 `slug`（可选，填了必须合法）、执行指令（默认 `DEFAULT_EXECUTION_INSTRUCTION`）、连接器多选、员工多选（字段名 `employees`，**无 `experts`**）；名称空/超 15 字/非法 slug 均不提交；`ProjectsPage.handleCreate` 先本地 `createProject`，已登录时再 `POST /api/v1/project/projects` → `PUT execution-config` → 写 `.clawdao/source.json` 绑定；平台创建失败仅提示不改本地结果；员工选项来自 `loadEmployeeOptions(session.daoId)`，连接器选项来自 `mcpRegistry.getEnabledServers()`。
  - W4 删除权限与申请删除：新增 `components/ProjectDeleteGate.tsx` —— 本地应用（无绑定）仍走 `DeleteProjectDialog` + `performProjectDelete`；远端项目 `status=0` 先调 `DELETE /api/v1/project/projects/:uuid` 成功后再走本地移除；`status=1/2` 锁定（工作区删除按钮 disabled +「仅平台管理员可删除」+「申请删除」→ `POST delete-requests`，已 pending 时展示「已提交删除申请，等待平台管理员处理」）；服务端 403 `PROJECT_DELETE_ADMIN_ONLY` 时切换到锁定态并展示服务端原文；远端状态读取失败 fail-closed（不本地删）。
  - W5 文件夹与在线状态：新增 `services/projectSlug.ts`（`validateAppSlug` 2–29 位小写字母/数字/连字符，大写/空格/过短/过长/重复/非法字符拒绝；`deriveAppFolderName` 英文转 slug、中文保持既有目录命名，兼容既有路径分隔符守卫）；新增 `services/projectBinding.ts`（读/写 `.clawdao/source.json`，缺失/脏数据回落本地应用）；`onlineInfoFromWorkspace` 从工作区 `app`（AppInstance `status` + `pages[{slug,url}]`）推导在线状态/地址；`ProjectCard` 显示 `已上线/未上线` 徽章、在线地址与「同步状态」按钮（`ProjectsPage` 加载后为绑定项目拉取并支持单卡同步）。
  - 守卫：新增 `components/__tests__/plan200Workspace.guard.test.tsx`（20 例：G-200-1 侧栏 7 项无「项目」+ 卡片进工作区往返；G-200-2 四页签 testid/文案顺序、右侧三卡、统计、任务操作、计划新增、资产/成员、执行配置保存（body 键 `employees` 无 `experts`）、空/脏数据降级；G-200-3 工作区 status=1/2 锁定 + 申请删除、删除门锁定 + 申请、status=0 删除 403 透传、本地应用走旧弹窗；G-200-4 指令默认模板/连接器/员工渲染、空名/超长/非法 slug 不提交、合法提交带执行配置、显式 slug 作目录名、无 `experts` 口径；G-200-5 slug 合法/非法矩阵 + 目录推导 + 卡片在线徽章/同步 + 未绑定不显示徽章）。
  - ABAB 变异（均转红后还原全绿）：M1 `WORKSPACE_TABS` 顺序交换（G-200-2 红 1）；M2 `deleteLocked` 只判 status=1（status=2 红 1）；M3 `ProjectDeleteGate` 把 status=1 当可删（G-200-3 红 1）；M4 名称长度上限改 100（G-200-4 红 1）；M5 slug 允许大写（G-200-5 红 1）。
  - 回归：`npx vitest run src/apps/project src/features/feedback --globals` 20 文件 285 例全绿（含 plan199 13、plan200 20、feedbackGuard 32、ProjectCard 9、路径分隔符守卫）；`npx tsc --noEmit` 0 错；`node scripts/check-file-length.mjs` 新增/修改文件均未超硬阈值（`ProjectWorkspace.tsx` 694、`ProjectCreateModal.tsx` 525、`ProjectsPage.tsx` 670，均 < 800；既有 4 个超硬阈值文件为基线未动）；`check-pi-types-imports` / `check-no-mojibake` 通过。
  - 已知 / 待办：任务行「交给 ClawDao 执行 / 验收通过」当前仅给操作提示，未接平台任务状态回写（060 未提供任务验收接口，任务执行与状态由 201 任务中心 / 既有任务链路负责）；执行配置的「连接器」选项默认为本机已启用 MCP 服务，未启用时仅显示已配置项；W6 真机走查（应用 → 项目详情 → 计划/资产/成员操作 → 删除锁定 + 申请 → 新建带配置 → 在线徽章/同步）待环境。
