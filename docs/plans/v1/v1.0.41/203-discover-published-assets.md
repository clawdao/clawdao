# 203 — 发现 › 应用：接入公开市场已发布内容（含员工/技能/MCP/应用）

> 归属：**v1.0.41**（版本号唯一来源 = `docs/plans/v1/v1.0.41/` 目录名）。
> 状态：🟡 实施完成（真机待环境）
> 触发：用户 2026-12-30 截图反馈——发现 › 应用在本地为空（「应用 0」），且空态文案写「项目验收通过后应用会自动上线」与事实不符：应用/员工/技能/MCP 都是用户在「能力」里主动提交发布，再经平台审核上架的。

## §0 现场与取证（2026-12-30）

| 项 | 事实 |
|---|---|
| 截图表现 | 发现 › 应用页签计数 0，空态：「还没有已上架的应用 / 创意识领或反馈修复的项目验收通过后，应用会自动上线并出现在这里。」 |
| 旧取数路径 | plan 202 的 `publicAppsApi.ts` 调 `GET /api/v1/public/apps`（ddn-hub 061 W3），该接口只投影 `app_instance`（`status='active'` 且项目未删） |
| 本地实测 | `curl http://localhost:7001/api/v1/public/apps?limit=200` → `{"items":[],"total":0}`；本地库 `app_instance` 0 行 |
| 本地 mock 数据 | 本地库 `marketplace_asset` 有 12 条 `active` 资产（应用 4 / 技能 2 / 员工 2 / 提示词 1 / 组织模板 2 / MCP 1）；`GET /api/v1/marketplace/asset?pageSize=50` 正常返回 |
| 结论 | 不是链接基址被改，而是**接口选错**：发现 › 应用应展示公开市场的已发布内容（`/api/v1/marketplace/asset`），不是 `app_instance`；同时覆盖员工/技能/MCP/应用等类型（用户批注：「这里不仅仅是应用，还包括员工，技能和MCP等」） |

## §1 方案

- **W1 取数改源**：新增 `apps/project/services/publicMarketplaceApi.ts` → `accountFetch` 调 `GET /api/v1/marketplace/asset?page=&pageSize=50&sort=latest`（公开读，仅 `status='active'`）；`normalizePublicMarketAsset` 归一化（丢弃缺 name/slug 或非 active 行）；分页拉取（`totalPages`，上限 20 页）；失败抛**人话**；删除旧 `publicAppsApi.ts`。
- **W2 卡片泛化**：`DiscoverAppsSegment` 改 props `assets`；卡片展示类型徽章（应用/技能/MCP/员工/提示词/组织模板）、名称、描述、标识/版本、作者、状态「已上架」与「查看」链接（跳 ddn-hub `/marketplace/detail/{uuid}`）；空态改为「还没有已发布的内容 / 在『能力』里提交发布（员工、技能、MCP 或应用），审核通过后会出现在这里。」；失败态显示人话。
- **W3 发现页接线与守卫**：`DiscoverTab` 改用 `fetchPublicMarketplaceAssets`，页签计数 = 列表条数（全部已发布内容），页头说明改「已发布的员工、技能、MCP 与应用会出现在这里；打开可查看详情。」；同步更新 `plan202` G-202-4/G-202-5 与 `plan199` G-199-1 的接口/锚点断言（属设计口径修正，非放宽）。

## §2 工作包

| # | 工作包 | 退出标准 |
|---|---|---|
| W1 | `publicMarketplaceApi` + 删除 `publicAppsApi` | 单测覆盖归一化/分页/错误 |
| W2 | `DiscoverAppsSegment` 泛化 + 空态文案 | 组件测试覆盖全类型卡片/空态/失败态 |
| W3 | `DiscoverTab` 接线 + 旧守卫同步 + 回归 | 受影响测试全绿、tsc 0 错、文件长度合规 |

## §3 守卫

| ID | 层级 | 断言 |
|---|---|---|
| G-203-1 | 组件测试 | 发现 › 应用调 `/api/v1/marketplace/asset`，展示应用/技能/MCP/员工卡片与类型徽章、已上架状态、`/marketplace/detail/{uuid}` 链接；计数 = active 内容数；非 active 不展示 |
| G-203-2 | 组件测试 | 缺名称/标识的行丢弃；无 active 内容时显示「还没有已发布的内容」并引导主动发布，不写「自动上线」；业务错误显示人话失败态不静默为空 |
| G-203-3 | 源码守卫（剥注释） | `DiscoverTab` 用 `fetchPublicMarketplaceAssets`，不含 `fetchPublicApps` / 内嵌市场 iframe；`publicMarketplaceApi` 走 `accountFetch` + `/api/v1/marketplace/asset`，不含 `/api/v1/public/apps` |

## §4 风险与回滚

- 旧守卫（plan 202 G-202-4/5、plan 199 源码断言）按新口径更新，属设计修正，记录在 §6。
- `/api/v1/public/apps`（ddn-hub 061 W3）仍在 ddn-hub 保留，不受影响；本仓只是不再用它渲染发现页。
- 回滚：恢复 `publicAppsApi.ts` / `publicAppsApi` 接线与旧断言即可，无数据迁移。

## §5 验收

- 自动化：`npx vitest run src/features/feedback src/apps/project src/onboarding --globals`；`npx tsc --noEmit`；`node scripts/check-file-length.mjs`。
- 真机：本地启动 ddn-hub（7001）+ ClawDao，发现 › 应用显示 12 条 mock 已发布内容（待环境截图）。

## §6 实施记录

- 2026-12-30：计划建立并实施 W1~W3。
  - W1：新增 `apps/project/services/publicMarketplaceApi.ts`（`accountFetch` → `/api/v1/marketplace/asset`，pageSize 50 / 最多 20 页；`normalizePublicMarketAsset` 过滤非 active 与缺 name/slug；失败抛人话）；删除 `publicAppsApi.ts`。
  - W2：`DiscoverAppsSegment` 改 `assets` props；卡片类型徽章（app/skill/mcp/employee/prompt/template）、`已上架` 状态、`查看` 链接（`/marketplace/detail/{uuid}`）、作者/版本/标识；空态改「还没有已发布的内容」+ 主动发布引导；失败态「已发布内容加载失败：…」。
  - W3：`DiscoverTab` 改 `fetchPublicMarketplaceAssets`；页签计数 = active 内容数；页头说明更新；`plan202` G-202-4/G-202-5、`plan199` G-199-1 同步新接口（并补非 active 丢弃、全类型、失败态用例）。
  - 回归：`npx vitest run src/features/feedback src/apps/project src/onboarding --globals` → 29 文件 / 424 例全绿；`npx tsc --noEmit` → exit 0；`node scripts/check-file-length.mjs` → 无 `packages/web` 硬超阈值。
  - ABAB 变异（三项独立转红、还原后全绿）：
    - M1（G-203-1/3）`publicMarketplaceApi.ts` 取数 URL 改回 `/api/v1/public/apps` → RED。
    - M2（G-203-2）删掉 `normalizePublicMarketAsset` 的非 `active` 过滤 → RED（pending 行被展示）。
    - M3（G-203-2）空态文案「还没有已发布的内容」改回「审核通过后会自动上线」 → RED。
  - 真机：未做（需本地 ddn-hub 7001 + 前端同时起，留待环境可用时截图验收）。
