---
name: clawdao-development-rules
description: |
  ClawDao 版本化研发规范落地器：把「版本 plan / checklist → 版本控制 → 版本执行 → 版本审计验收」四段闭环装进任何项目。

  使用后项目会得到：
  - docs/plans/<版本线>/vX.Y.Z/ 版本目录 + 版本 README（计划索引 + 验收 checklist）
  - 主计划 NNN-*.md / 修复 fix-NN-*.md / 审计 NNN-*-audit.md / 延期 backlog 等模板
  - AGENTS.md 版本铁律、工作流、质量闸门、文档地图
  - scaffold.mjs（初始化）/ new-plan.mjs（新建计划并刷新索引）/ check-version.mjs（版本一致性校验）

  触发词：建立版本规范、版本化 plan、plan/checklist 规范、版本控制规范、版本执行、版本审计、验收闭环、给新项目落地 AGENTS.md、docs/plans/v*、fix 计划、版本号铁律。
argument-hint: "[init | new-plan | audit | close | 目标项目路径]"
---

# ClawCode 版本化研发规范

本 skill 把一套已经在真实项目中跑通的研发纪律固化成可执行资产：**版本是唯一容器，plan 是唯一承诺，证据是唯一完成标准**。

它不是“写文档的模板合集”，而是一条闭环：

```
版本 plan / checklist  →  版本控制  →  版本执行  →  版本审计验收
        ↑                                                    │
        └──────────── 延期项进入下一版本 backlog ←──────────┘
```

## 安装

- **项目级（推荐）**：把整个 `clawdao-development-rules/` 目录放到目标项目的 `.claude/skills/` 下，随仓库一起版本化。
- **全局**：复制到 `~/.claude/skills/clawdao-development-rules/`，所有项目可用。
- 其他 agent 工具若不读 `.claude/skills/`，把 `assets/AGENTS.md.block.md` 的内容并入项目的 `AGENTS.md` 即可，脚本仍可独立运行（只依赖 Node.js 内置模块）。

## 何时使用

- 新项目要从零建立 `docs/plans/v*`、计划模板、AGENTS.md 约束。
- 已有项目要补齐版本号纪律、计划索引、验收 checklist。
- 要新建一个版本、写主计划 / fix 计划 / 审计计划、做版本收口。
- 要判断“这个工作属于哪个版本”“能不能打 tag”“能不能标完成”。

## 十条不可协商的规则

1. **版本号只有一个来源：`docs/plans/<版本线>/`（如 v1 / v2）下的目录名。** 不按“下一个大版本”“上一版 +0.0.1”“rc 后缀”推断，不造 `v1.0.34+`。
2. **AI 不得自行发明版本号。** 查不到对应 plan 目录就问用户；宁可不开工，不可猜。
3. **先有 plan，再有代码。** 任何非平凡改动先落到 `vX.Y.Z/` 下的计划文档；紧急修复也必须补一份 `fix-NN-*.md`。
4. **一个计划只解决一个可验收的问题。** 多目标拆成多个 plan；跨版本工作拆到各自版本目录。
5. **计划里写了 ≠ 代码里有。** 实施后逐条 grep / 运行 / 读真实数据验收，不接受“应该实现了”。
6. **完成 = 证据。** 单测通过只算一层；行为级守卫、ABAB 变异、全量回归、真机验收缺一不可时，状态只能是 🟡。
7. **单一真相源。** 同一机制/常量/解析规则只能有一处真实实现；两个消费者就抽到共享模块，不复制。
8. **守卫必须先证明抓得住 bug。** 变异后守卫不红 = 量具无效；读源码的守卫必须先剥注释。
9. **版本落版必须整体对齐。** `package.json` / workspace 包 / `tauri.conf.json` / `Cargo.toml` / AGENTS.md / release notes / git tag 全部等于 plan 目录名。
10. **诚实登记未做项。** 环境限制、未跑的真机验收、平台缺口、刻意不做，都要写进计划与发布说明，不静默。

## 工作流

### Phase 0 — 识别项目状态

先读（不要先写）：

```bash
pwd
ls docs/plans 2>/dev/null
ls AGENTS.md package.json 2>/dev/null
```

分三种情况：

| 状态 | 判断 | 动作 |
|---|---|---|
| 空项目 / 无规范 | 没有 `docs/plans/` 或 `AGENTS.md` | 跑 `scaffold.mjs` 初始化 |
| 有规范但缺版本目录 | 有 `docs/plans/`，无当前版本目录 | 跑 `scaffold.mjs --version <v>` 补目录 |
| 已有版本目录 | 已有 `docs/plans/<版本线>/vX.Y.Z/` | 直接进入 Phase 1，用 `new-plan.mjs` |

初始化命令（在目标项目根目录执行）：

```bash
node .claude/skills/clawdao-development-rules/scripts/scaffold.mjs \
  --root . --version v1.0.0 --project-name "<项目名>"
```

可选参数：`--dry-run` 只打印将写哪些文件；`--force` 覆盖模板与版本 README（不覆盖已有计划正文）。

初始化后必须人工确认三件事：

1. `AGENTS.md` 顶部的当前版本是否等于 `docs/plans/<版本线>/<version>/`。
2. `docs/plans/<版本线>/<version>/README.md` 的范围、验收门槛是否符合项目实际。
3. `docs/plans/_templates/` 的模板是否要按团队习惯增删字段。

### Phase 1 — 版本 plan / checklist

**新建版本**：创建 `docs/plans/<版本线>/vX.Y.Z/` 与 `README.md`。版本 README 必须包含：

- 版本主题与范围（一句话）
- 计划索引表（编号 / 文档 / 状态 / 一句话）
- 验收门槛 checklist（可判定、带证据命令）
- 发布前 checklist（版本同步 / 测试 / 真机 / release notes / tag）
- 延期项去向（下一版本 backlog）

**新建计划**：

```bash
# 主计划：自动取下一个三位编号
node .claude/skills/clawdao-development-rules/scripts/new-plan.mjs \
  --type plan --title "会话身份统一" --slug session-identity-unification

# 修复计划：fix-NN 独立序列
node .../new-plan.mjs --type fix --title "派工死循环" --slug dispatch-deadloop

# 审计计划 / 延期 backlog / 基线
node .../new-plan.mjs --type audit   --title "弹窗机制只读审计" --slug dialog-audit
node .../new-plan.mjs --type backlog --title "上一版未做事项" --slug v1.0.3-deferred
node .../new-plan.mjs --type baseline --title "测试基线" --slug baseline
```

编号规则：

- 主序列 `NNN-`（三位，全局递增，跨小版本不重置），用于主计划、审计、backlog、baseline。
- 修复序列 `fix-NN-`（两位起，超过 99 自动三位），修复计划专用。
- **编号只增不减，不复用，不重排。** 删除计划时保留编号空洞并在版本 README 注明。

计划头部必须写清：`归属版本`、`状态`、`触发/来源`、`取证时间`、`前序/相关`。正文按问题自适应，但至少覆盖：

```
§0 现场与取证（用户现象 / 只读证据 / 根因链 / 不做什么）
§1 方案（不变量 / 单一真相源 / 取舍）
§2 工作包（W1..Wn，每个有退出标准）
§3 守卫（ID / 层级 / 断言 / 防的回归）
§4 风险与回滚
§5 验收（自动化 + 真机矩阵）
§6 实施记录（改动 / 守卫 / ABAB / 回归 / 未做）
```

状态只用固定词表：`📝 草案`、`🟡 实施中/部分`、`🟢 已实施`、`🔴 阻塞`、`⏸ 延期`、`⛔ 本轮不做`。不要自造状态。

### Phase 2 — 版本控制

写任何 commit / release note / 文档版本号之前，先确认：

```bash
node .claude/skills/clawdao-development-rules/scripts/check-version.mjs --root .
```

commit message 统一：

```
<type>(<vX.Y.Z>): <一句话价值>（plan <NNN>）
```

- `type`：`feat` / `fix` / `test` / `docs` / `refactor` / `chore` / `merge`。
- 版本号必须等于 plan 目录名；无对应 plan 的纯清理**不写版本号**。
- 文档提交也要带 plan 号：`docs(v1.0.34): plan 089 记录实施结果`。
- 合并提交：`merge: feat/<topic> → dev（plan 099 ...）`。

分支纪律：

- `dev` 是唯一长期分支；功能/修复用短生命周期分支，完成立即合并并删除远端分支。
- 并行版本用独立 worktree，不要在同一工作区切换。
- 一个阶段做完就提交；未跟踪的新文件最容易被并行进程清掉。
- 打 tag 前必须得到用户明确授权（tag 会触发发布流水线）。tag 名 = 版本目录名。

### Phase 3 — 版本执行

按 `取证 → 方案 → 工作包 → 守卫 → ABAB → 回归 → 真机 → 记录 → 提交` 推进。硬要求：

**取证**
- 真机只读优先：日志、JSONL、数据库、截图、真实请求。
- 写清文件路径与行号；区分“事实”与“推断”。
- 不允许“我觉得”“应该是”。

**方案**
- 先列断点（可能不止一个），再定修法；只修第一层 = 假性修复。
- 明确“本轮不做什么”，防止范围膨胀。
- 同一真相源被多处读取时，先收敛实现，再改行为。

**守卫**
- 优先行为级；源码级守卫必须先剥注释（注释里的示例会让守卫恒绿）。
- 常量要对着**字面量**冻结，不能对着常量自身断言。
- 需要“调用点”的守卫不能只查标识符/import。
- 测试要能独立跑、可重复；时间相关用假时钟；不写用户真实数据目录。

**ABAB 变异**
1. A：改动前/改动后基线全绿。
2. B：逐处注入变异，**对应守卫必须转红**；不红就说明守卫抓不住，先补守卫。
3. A：还原变异，复跑必须全绿；脚本要自检文件已还原。
4. 记录“变异编号 → 转红条数”，变异标记不得留在仓库。

**回归**
- 全量测试至少一次；关键版本跑两次。
- 失败先分辨：本次引入 / 基线既有 / 并行会话半成品 / 环境限制。用 `git stash` 对照基线。
- `tsc` 只允许“零新增错误”；文件长度超硬门槛必须拆分，不许加豁免。
- 文档链接、lint、schema/命令对账等闸门全部要绿。

### Phase 4 — 版本审计验收

审计不是“再看看”，而是逐条判真伪：

1. **计划兑现审计**：把 plan 里每个“已实现/已修复”当断言，逐条 grep / 跑命令 / 读数据。计划里写了但代码没有 = 未完成。
2. **五维审计**（版本收口或大版本前）：内核与插件机制 / 重复功能 / 重复代码 / 超长文件 / 测试覆盖。每条带 `file:line` 证据与严重度。
3. **验收矩阵**：`ID | 要求 | 验证方式 | 证据 | 状态`。状态只允许 ✅ / 🟡 / ❌ / ⏸，🟡 必须写清缺哪一半。
4. **真机验收**：单测通过不等于产品可用。必须重建、重启、按用户路径操作，并记录截图/日志/命令输出。
5. **落版闸门**：版本同步、全量测试、闸门全绿、release notes、CHANGELOG、已知问题、回滚方案、tag 授权，逐项打勾。
6. **收口记录**：审计发现 → 修复 plan → 复核结论，形成 `§7 复核表`；未修项进入下一版本 backlog，不留在口头。

详细判据见 `references/04-version-audit-and-acceptance.md`。

### Phase 5 — 版本收口与滚动

```bash
# 1) 版本一致性
node .../check-version.mjs --root . --version vX.Y.Z

# 2) 版本 README 的发布 checklist 逐项打勾

# 3) 写 release notes 与 CHANGELOG

# 4) 用户授权后打 tag
git tag -a vX.Y.Z -m "vX.Y.Z"

# 5) 建下一版本目录
node .../scaffold.mjs --root . --version vX.Y.(Z+1)
```

收口时必须回答：哪些计划 🟢、哪些 🟡、哪些 ⏸；🟡/⏸ 的去向是哪个版本；下一版本的输入清单是什么。

## 交付物地图

| 路径 | 作用 |
|---|---|
| `references/01-version-plan-and-checklist.md` | 目录、编号、文档类型、计划结构、checklist 规范 |
| `references/02-version-control.md` | 版本号铁律、同步矩阵、commit/分支/tag/release |
| `references/03-version-execution.md` | 取证、工作包、守卫、ABAB、回归、诚实登记 |
| `references/04-version-audit-and-acceptance.md` | 五维审计、验收矩阵、落版闸门、收口 |
| `references/05-agents-md-contract.md` | AGENTS.md 必备条款与防漂移写法 |
| `assets/*.md` | 可直接复制的计划/审计/checklist/release/AGENTS 模板 |
| `scripts/scaffold.mjs` | 初始化目录、模板、AGENTS.md 受管块、索引 |
| `scripts/new-plan.mjs` | 分配编号、生成计划、刷新版本索引 |
| `scripts/check-version.mjs` | 校验版本目录 / AGENTS / 包版本 / plan 归属一致性 |

## 反模式（见到就停）

| 反模式 | 后果 | 正确做法 |
|---|---|---|
| 自己造 `v1.0.34+` / `v1.0.35` | 版本历史不可追溯 | 先查 plan 目录，查不到问用户 |
| 先写代码后补 plan | 范围失控、无法验收 | 先落计划，至少先落 §0/§1 |
| 一个 plan 塞五个目标 | 永远收不了口 | 拆 plan，按版本归档 |
| 用单测通过标 🟢 | 用户路径仍然坏 | 补真机验收，标 🟡 |
| 守卫读源码但没剥注释 | 变异永远抓不住 | 先剥注释，再匹配调用点 |
| 失败测试混在“已知问题”里 | 版本红着发布 | 区分基线/本次/环境，逐条登记 |
| 文件超长加豁免 | 债务固化 | 拆分模块 |
| AGENTS.md 无限追加历史 | 被截断、规则失效 | 保持精简，历史放 plan，链接过去 |
| 未授权就打 tag | 触发真实发布 | 先问用户 |

## 完成前自检

- [ ] 版本目录名是唯一版本来源，AGENTS.md 与之一致
- [ ] 每个非平凡改动都有对应 plan / fix 文档
- [ ] 计划头部有归属、状态、来源、取证
- [ ] 验收矩阵每项有证据，🟡 写清缺口
- [ ] 守卫经过 ABAB，变异全部被抓且已还原
- [ ] 全量回归与闸门结果已记录
- [ ] 版本 README 索引与 checklist 已更新
- [ ] commit message 的版本号等于目录名
- [ ] 未做项已诚实登记并指定去向
- [ ] tag 已获得用户明确授权
