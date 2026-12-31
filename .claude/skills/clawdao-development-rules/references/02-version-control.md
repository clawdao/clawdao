# 02 · 版本控制规范

> 版本控制的核心不是“改个号”，而是让 **plan 目录、代码、文档、commit、tag、发布物** 指向同一个事实。

## 1. 版本号铁律

### 1.1 唯一来源

**`docs/plans/<版本线>/` 下的目录名是版本号的唯一来源。**

- 工作属于哪个版本，只看对应 plan 落在哪个 `vX.Y.Z/` 目录。
- commit message、release notes、文档、tag、包版本，都必须等于该目录名。
- 目录不存在 = 该版本不存在；要开新版本，先建目录与版本 README。

### 1.2 禁止的推断

| 禁止 | 例子 | 为什么错 |
|---|---|---|
| 按“下一个大版本”推断 | 当前 1.0.33 → 写 v1.1.0 | 版本边界由计划决定，不由数字习惯决定 |
| 按“上一版 +0.0.1”推断 | 写 v1.0.34 但无目录 | 造出“未来版本” |
| 从 `-rc` 后缀外推 | `1.0.34-rc.1` → 写 `1.0.34` | 候选版不等于正式归属 |
| 用 `+` 造变体 | `v1.0.34+` | 非语义化版本，工具链不认 |
| 把多个版本的工作塞进一个号 | 一个 commit 写 v1.0.34，实际含 v1.0.35 的活 | 历史不可追溯 |
| 用 commit 日期猜版本 | 10 月提交就写 v1.0.33 | 日期不等于归属 |

**查不到就问用户，不要猜。** 问法：“这项工作对应哪个 `docs/plans/<版本线>/vX.Y.Z/`？目录里没有的话，是新建版本还是并入现有版本？”

### 1.3 跨版本工作

- 一个计划只属于一个版本目录。
- 跨版本依赖在计划头部写 `依赖：v1.0.33 plan 070`，但实施与验收仍落在当前版本。
- 从旧版本迁入的计划：在新目录保留正文，头部写迁移史；旧目录留一行“已迁至 …”，不复制两份正文。

## 2. 版本同步矩阵

落版前，下列位置必须全部等于 `vX.Y.Z`（去掉 `v` 的 `X.Y.Z`）：

| # | 位置 | 字段/形式 | 备注 |
|---|---|---|---|
| 1 | `docs/plans/<版本线>/vX.Y.Z/` | 目录名 | **唯一来源** |
| 2 | `AGENTS.md` | `当前代码版本：**\`X.Y.Z\`**` | 顶部，必须与目录一致 |
| 3 | 根 `package.json` | `"version"` | 若根是 private，也建议同步 |
| 4 | `apps/desktop/package.json` | `"version"` | 存在则同步 |
| 5 | `packages/web/package.json` | `"version"` | 存在则同步 |
| 6 | `packages/<产品包>/package.json` | `"version"` | 发布包必须同步（如 `packages/clawdao`） |
| 7 | `apps/desktop/src-tauri/tauri.conf.json` | `"version"` | 桌面端 |
| 8 | `apps/desktop/src-tauri/Cargo.toml` | `[package] version` | Rust |
| 9 | `docs/release-notes/RELEASE-NOTES-vX.Y.Z.md` | 文件名 + 正文 | 发布说明 |
| 10 | `CHANGELOG.md` | 最新条目 | 面向开发者 |
| 11 | git tag | `vX.Y.Z` | 用户授权后 |
| 12 | 发布产物/安装包 | 版本字段 | 构建后抽查 |

> 有 `sync-version.mjs --check` 一类脚本的项目优先用项目脚本；没有就用本 skill 的 `scripts/check-version.mjs`。两者都不通过，不许落版。

### 2.1 同步顺序

1. 先确认 plan 目录与范围已冻结。
2. 改所有包版本与 AGENTS.md。
3. 跑 `check-version.mjs`，修到 0 error。
4. 构建并抽查产物版本。
5. 写 release notes / CHANGELOG。
6. 用户授权后打 tag。
7. 再跑一次 `check-version.mjs` 与发布前 checklist。

### 2.2 常见漂移

- AGENTS.md 写着旧版本，因为它“自己点名”的包已经升级 —— **凡标注“实际值”的字段都要现查**，不照抄上一版。
- 只改了根 `package.json`，忘了 workspace 包与 `tauri.conf.json`。
- release notes 文件名对了，正文写的是上一版。
- tag 打了，但 tag 指向的 commit 里版本还是旧的。
- 桌面端 `Cargo.toml` 与 `tauri.conf.json` 不一致，安装包显示旧版本。

## 3. Commit 规范

### 3.1 格式

```
<type>(<vX.Y.Z>): <一句话价值>（plan <NNN>）
```

- `type`：`feat` / `fix` / `test` / `docs` / `refactor` / `chore` / `merge`。
- 版本号必须等于 plan 目录名；**没有对应 plan 的纯清理不写版本号**。
- plan 号用主序列 `089` 或修复序列 `fix-42`；与文档文件名一致。
- 主题写“用户/系统发生了什么变化”，不写“改了某文件”。

示例：

```
feat(v1.0.34): 被派工的会话显示执行步骤（plan 089）
fix(v1.0.34): 员工会话手动压缩 500 —— SDK usage 缺失（plan 101）
test(v1.0.34): 本地端点守卫改成逐调用点（plan 099）
docs(v1.0.34): plan 089 记录实施结果
refactor(v1.0.34): 拆分 agent-server 总线事件分发（plan 092）
chore: 清理无引用的旧类型
merge: feat/v1.0.34-issue-loop → dev（plan 099 客户端问题闭环）
```

### 3.2 粒度

- **一个阶段一个 commit**：取证/方案落文档、核心实现、守卫、回归修复可分开。
- 不要把整版工作攒成一个巨型 commit；也不要把一个逻辑改动拆成十几个“wip”。
- 计划文档与代码同批提交；只写文档也要单独 `docs(...)`。
- 提交前 `git status` 必须能解释每一个文件；不把临时脚本、日志、数据库带进去。

### 3.3 禁止

- ❌ commit message 里出现目录不存在的版本号。
- ❌ 用 `update`、`fix bug`、`wip`、`changes` 作为主题。
- ❌ 把多个版本的工作混在一个 commit。
- ❌ 未跟踪文件长期堆积（并行会话可能清掉；做完一个阶段就提交）。
- ❌ 未经用户明确授权改写已推送历史 / force-push。

## 4. 分支与工作区

### 4.1 主干策略

- `dev` 是唯一长期分支；所有工作最终回到 `dev`。
- 功能/修复用**短生命周期**分支：一个工作时段内完成、合并、删除。
- 禁止“本地开 N 个 fix 分支，每个都有 stash/WIP，最后 cherry-pick 救火”。
- 禁止把 working tree 改动留到下次会话；stash 只用于临时切换，不作为工作区。

### 4.2 合并

- 合并回 `dev` 后立即删除远端分支。
- 需要保留提交历史时用 `--no-ff`；squash 会丢原始 author/hash，谨慎。
- 合并提交写清来源与 plan：`merge: feat/<topic> → dev（plan 099 ...）`。

### 4.3 并行版本

- 一个版本一个 worktree（如 `../project-v134`），避免在同一工作区来回切。
- 并行会话共享仓库时：新文件最脆弱，阶段完成即提交；测试红先排除“撞上别人半成品”。
- 判据：单跑该文件通过 + 复跑全量仍红，才是真红。

## 5. Tag 与发布

### 5.1 打 tag 的前置

- [ ] 版本目录已冻结，所有计划状态已定
- [ ] `check-version.mjs` 0 error
- [ ] 全量测试与闸门全绿（或基线红已逐条登记）
- [ ] release notes + CHANGELOG 已写
- [ ] 真机验收已完成（或明确记录未做项）
- [ ] **用户明确授权**（tag 会触发发布流水线）
- [ ] 工作区 clean

### 5.2 命令

```bash
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

- tag 名必须等于目录名。
- 打 tag 后抽查：`git show vX.Y.Z:package.json` 的版本、release 产物版本、release notes 文件名。
- 若 tag 打错：不要删远端重打（会破坏已下载产物）；按项目发布流程发补丁版，并记录事故。

### 5.3 Release notes 与 CHANGELOG

- `RELEASE-NOTES-vX.Y.Z.md`：面向用户/客户，**只做正面描述**（用户现在能干什么），不写「以前 / 现在」对比，不写未完成项 / 已知问题 / 未验证项；未做完的事一律留在开发计划与版本看板。细则见唯一真值 `docs/release-notes/README.md`。
- `CHANGELOG.md`：面向开发者，按 Keep a Changelog 风格，写 Added/Changed/Fixed/Removed。
- 内部计划号、事故编号、私有路径不进入对外 release notes。
- 发布说明里的版本号必须等于目录名；文件名与正文都要对。

## 6. 版本收口与滚动

### 6.1 收口清单

- [ ] 每个计划都有终态：🟢 / 🟡 / ⏸ / ⛔
- [ ] 每个 🟡 写清缺哪一半、谁在什么条件下补
- [ ] 每个 ⏸ 移到下一版本 `deferred-backlog` 并写验收建议
- [ ] 版本 README 索引与磁盘一致
- [ ] 验收矩阵有证据
- [ ] 全量测试/闸门/tsc/文档链接结果已记录
- [ ] 版本同步矩阵全绿
- [ ] release notes + CHANGELOG
- [ ] 用户授权 tag
- [ ] 下一版本目录与 README 已建
- [ ] AGENTS.md 顶部已切到新版本

### 6.2 滚动到下一版本

```bash
# 1) 建目录与 checklist
node .claude/skills/clawdao-development-rules/scripts/scaffold.mjs \
  --root . --version v1.0.35

# 2) 把延期项写成 backlog 主计划
node .../new-plan.mjs --type backlog --version v1.0.35 \
  --title "v1.0.34 未做事项" --slug v1.0.34-deferred-backlog

# 3) 更新 AGENTS.md 当前版本（scaffold 会改受管块；手写项目改顶部一行）

# 4) 校验
node .../check-version.mjs --root . --version v1.0.35
```

### 6.3 热修复

- 已发布版本的热修复：开新的 PATCH 版本目录（如 `v1.0.35`），不要往已冻结目录里加范围。
- 同一事故的连续修复：在原 `fix-NN` 文档追加“第 N 轮”，避免编号爆炸。
- 热修复同样要 plan、守卫、回归、release notes；不能因为“急”就跳过验收。

## 7. 版本控制自检表

- [ ] 我知道这项工作属于哪个 `vX.Y.Z` 目录
- [ ] 目录存在且版本 README 有范围
- [ ] commit message 的版本号 = 目录名
- [ ] 没有自造 `+` / rc 外推 / 未来版本
- [ ] 包版本 / AGENTS / tauri / Cargo / release notes 已同步
- [ ] 分支是短的，合并后已删
- [ ] 工作区 clean，未跟踪文件已处理
- [ ] tag 有用户授权，且指向正确 commit
