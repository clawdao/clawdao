---
title: "ClawDao 根本文档清单（Charter）"
type: charter
status: active
date: 2026-06-24
last_updated: 2026-06-24
author: Codex
sibling: docs/STRATEGY.md
audience: 全体贡献者 / AI 编码助手 / 推广 / 生态合作
---

# ClawDao 根本文档清单（Charter）

> **本文件定义了 ClawDao 项目的"根本文档"——这些文档始终统领开发，是所有其他文档的"宪法"。**
> 2026-06-24 创建：v1.0 干净基线阶段明确"什么是稳定的、什么是变化的"。

---

## 0. 为什么需要 Charter

ClawDao 已经积累了几十个文档（plan / guide / spec / API / archive），但**只有少数几份是"始终统领开发"的**——它们：
- 是所有其他文档的上游
- 变化 = 阶段切换
- 变化时强制所有下游文档同步对齐

其他所有文档（plan / guide / spec / implementation / archive）都是**派生文档**——它们可以从根本文档推导出来，错了就该被修正或废弃。

---

## 1. 根本文档（4 份）

> 这 4 份是 ClawDao 的"宪法"。**任何 feature / 架构 / 推广 / 生态决策都应能回答"它服务于哪一条根本文档？"**

### 1.1 [`docs/STRATEGY.md`](STRATEGY.md) — 项目的"为什么"

| 项 | 内容 |
|---|---|
| **核心职责** | 使命 / 核心定位 / 4 层战略目标（产品 / 架构 / 生态 / 推广）/ 非目标 / 成功指标 |
| **回答的问题** | ClawDao 是什么、为什么存在、用户价值、5 年后要成为什么 |
| **不包含** | 具体执行计划（→ `docs/plans/v1/`）、技术细节（→ `docs/coding-standards.md`） |

**变更纪律**：

- 触发条件：**业务方向变化**（如从"本地 Agent"转型到"云端 Agent"、从"Docker 隐喻"转型到"其他隐喻"）
- 阶段切换：**任何变更 = 一次主要版本号 bump**（如 v1.0.0 → v2.0.0）
- 同步要求：所有 `docs/plans/vN/*.md` 必须重新评估；CHANGELOG 必记录；`AGENTS.md` §Project Overview 必须同步
- 提议路径：用户本人决策；任何自动提议（如 AI 总结）必须经用户明确确认

### 1.2 [`docs/AGENTS.md`](../AGENTS.md) — AI 编码助手的"如何"

| 项 | 内容 |
|---|---|
| **核心职责** | 项目概览 / 架构概览 / 模块职责 / 数据流 / 编码 / 测试 / 跨平台规范 / commit 习惯 |
| **回答的问题** | AI 编码助手第一次进入项目应该知道什么 |
| **不包含** | 业务战略（→ STRATEGY.md）、命名细节（→ entity-naming-dictionary.md） |

**变更纪律**：

- 触发条件：**AI 工具变化**（如新版 Claude Code / Cursor）、**项目实践变化**（如 commit message 规范）、**新约束加入**（如新增跨平台陷阱）
- 阶段切换：**结构性质变**（如加新章节、改 Project Overview 顶层结构） = minor bump
- 同步要求：所有 `docs/plans/vN/*.md` 的"AI 必读"引用必须更新；`docs/.claude/skills/` 中的指引如果引用旧章节需要更新
- 提议路径：用户决策 + 主要维护者 review

### 1.3 [`docs/coding-standards.md`](coding-standards.md) — 代码的"如何写"

| 项 | 内容 |
|---|---|
| **核心职责** | 模块化原则 / 函数组件规范 / 架构 / 测试 / 文档 / 命名 / 审查清单 / **§10 单一机制** / **§11 重构前测试** / **§12 审计** |
| **回答的问题** | ClawDao 自研代码必须遵循的工程实践 |
| **不包含** | 命名实体清单（→ entity-naming-dictionary.md）、架构图（→ architecture/） |

**变更纪律**：

- 触发条件：**新增/修改规范章节**（如 v1.1 加入 §10~§12；未来 v1.x 可能加 §13 国际化）
- 阶段切换：**§X 新增** = minor bump（v1.1 → v1.2）；**§X 重大修订** = patch bump
- 同步要求：所有 PR 评审时对照新规范；`docs/plans/vN/*.md` 中的"原则引用"必须更新
- 提议路径：所有维护者；新章节需用户 review

### 1.4 [`docs/conventions/entity-naming-dictionary.md`](conventions/entity-naming-dictionary.md) — 命名的"叫什么"

| 项 | 内容 |
|---|---|
| **核心职责** | 业务实体在前端 → 服务 → Bun → Tauri → DB 全栈的规范名（中英）；变体与废弃别名 |
| **回答的问题** | 命名漂移是 ClawDao 历史最大的问题（同一概念有 5+ 个名字）；本文档锁定"一实体 = 一英文名 = 一中文名" |
| **不包含** | 代码规范（→ coding-standards.md）、架构图（→ architecture/） |

**变更纪律**：

- 触发条件：**新增实体**（常规）或**重命名现有实体**（breaking）
- 阶段切换：
  - 新增实体 = 无 bump（增量）
  - 重命名 = minor bump（破坏性）；旧名保留 1 个版本作为 shim
- 同步要求：新增实体时，所有引用该实体的代码 / 文档同步添加；重命名时，Rust `#[command]` shim 保留 1 个版本，TS 类型重命名 + `git grep` 全仓替换，i18n key 双语同步
- 提议路径：所有贡献者；重命名必须经用户确认

---

## 2. 派生文档（不进入 Charter）

以下文档**派生自根本文档**，可独立修订，不构成阶段切换：

| 类别 | 示例 | 修订频率 |
|---|---|---|
| 活跃开发计划 | `docs/plans/v1/*.md` | 每 sprint / 每子阶段 |
| 架构总览 | `docs/architecture/*.md` | v1.0.8 代码考古后定稿；之后随代码变动 |
| 推广/生态文档 | `docs/extension/*.md` | 接口变动时 |
| How-to 指南 | `docs/guides/*.md` | 持续 |
| ADR | `docs/adr/*.md` | 关键决策时新增 |
| API 参考 | `docs/api/*.md` | 接口变动时 |
| 编码示例 | `scripts/`, `*.test.ts` | 持续 |
| 历史归档 | `docs/archive/*` | 只读 |
| 单一功能/项目 README | `apps/*/README.md`, `packages/*/README.md` | 随包变动 |

---

## 3. 阶段切换判定（关键问题）

> **"这次修改根本文档吗？"** 用以下问题自检：

1. **修改的是哪份根本文档？** → 1.1 ~ 1.4
2. **触发了 §1.X 列出的变更纪律条件吗？**
   - 是 → **进入阶段切换流程**（CHANGELOG + bump + 同步）
   - 否 → 这是**派生文档的正常修订**，不需要进 Charter
3. **如果是 STRATEGY.md / AGENTS.md 的结构变化** → 走版本号 bump + 通知
4. **如果是 coding-standards.md 加新章节** → 走 minor bump
5. **如果是 entity-naming-dictionary.md 重命名** → 走 minor bump + 1 版本 shim

---

## 4. 同步要求（变更触发器）

### 4.1 STRATEGY.md 变更后必须同步的

- [ ] 所有 `docs/plans/vN/*.md` 重新评估（是否符合新战略）
- [ ] `CHANGELOG.md` 记录变更
- [ ] `AGENTS.md` §Project Overview 同步
- [ ] `README.md`（仓库根）§ Tagline 同步
- [ ] `release.md` 记录新版本号
- [ ] 通知所有协作者

### 4.2 AGENTS.md 变更后必须同步的

- [ ] 所有 `docs/plans/vN/*.md` 的"AI 必读"引用更新
- [ ] `docs/.claude/skills/` 中的指引如果引用旧章节需要更新
- [ ] `docs/CHARTER.md` 同步（如果 Charter 自身引用了 AGENTS.md 的章节）

### 4.3 coding-standards.md 变更后必须同步的

- [ ] 所有 PR 评审对照新规范
- [ ] `docs/plans/vN/*.md` 中的"原则引用"更新
- [ ] `AGENTS.md` §Architecture（如果引用了具体章节）

### 4.4 entity-naming-dictionary.md 变更后必须同步的

- [ ] **重命名**：Rust `#[command]` shim 保留 1 版本；TS 类型全替换；i18n 双语同步
- [ ] **新增**：所有引用该实体的代码 / 文档同步添加
- [ ] `git grep "<旧名>"` 应为 0（除 shim 声明）
- [ ] `git grep "<新名>"` 应有合理覆盖

---

## 5. Charter 的反模式

❌ **不要**：

- 把 Charter 当作"可以任意编辑的 wiki"——它是宪法
- 绕过 Charter 的同步要求偷偷改——一次违反就破坏信任
- 把 STRATEGY.md 当作"工作计划"——它是工作方向
- 在 coding-standards.md 加"项目特例"——特例应在新文档说明
- 在 naming dictionary 加"暂用别名"——别名应立即废弃或不用

✅ **应该**：

- 任何修改根本文档前先在 PR 标题中标注 `[charter-change]`
- 同步要求是 hard gate，不是 nice-to-have
- 阶段切换需要在 commit message 和 CHANGELOG 中显著说明
- 跨根本文档的修改尤其需要 review（影响面最大）

---

## 6. 与 STRATEGY.md 的关系

| 维度 | STRATEGY.md | CHARTER.md |
|---|---|---|
| 回答 | 为什么做 / 做什么 / 不做什么 | 哪些文档始终统领 / 它们怎么变化 |
| 读者 | 所有人（推广 / 用户 / 合作方） | 维护者 / 贡献者 / AI 助手 |
| 内容 | 使命 / 目标 / 指标 / 阶段 | 文档清单 / 变更纪律 / 同步要求 |
| 稳定性 | 极稳定（业务方向变化才改） | 极稳定（治理结构变化才改） |
| 变化触发 | 业务转型 | Charter 自身需要新增/移除根本文档 |

**两者互为补充**：STRATEGY.md 是"做什么"，CHARTER.md 是"怎么管"。

---

## 7. 维护

- **创建**：2026-06-24
- **维护者**：项目所有者（ClawDao Labs）+ 主要维护者
- **下次审视**：v1.0.0 标签发布时
- **提议修改**：通过 PR 提交；标题前缀 `[charter-change]`；需用户明确批准

> **本 Charter 是项目"文档治理"的源头。** 修改它 = 重新定义项目如何自我管理。
