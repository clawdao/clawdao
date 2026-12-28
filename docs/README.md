---
title: "亿检智能体（ClawDao）文档总览"
type: docs-index
status: active
date: 2026-06-24
last_updated: 2026-12-28
---

# 亿检智能体（ClawDao）文档总览

> 亿检智能体（ClawDao）：任何人的创意都值得被看见、被实现。Claw 是替你干活的数字员工与工具，Dao 是和你一起把创意做出来的社群 —— 一个面向组织进化的智能体 Harness。
>
> 本仓库开源的是 **Claw 侧**：本地优先的客户端与运行时（一个 npm 包 + 一条命令 + 浏览器即用），以及各智能体与 Skill 模板。定位与口径以仓库根 [README.md](../README.md) 与 [docs/STRATEGY.md](STRATEGY.md) 为准。

---

## 文档矩阵（按读者分类）

| 读者 | 入口 | 下一步 |
|---|---|---|
| **新用户**（5 分钟上手） | 仓库根 `README.md` | → [getting-started.md](./getting-started.md) |
| **普通用户**（操作帮助） | [helps/README.md](./helps/README.md) | → 01 是什么 → 02 跑起来 → 03 起逐步 |
| **深度用户**（想了解内部） | [architecture/overview.md](./architecture/overview.md) | → [architecture/ground-truth.md](./architecture/ground-truth.md) |
| **应用开发者**（做可被调用的应用） | [developer-guide-for-projects.md](./developer-guide-for-projects.md) | → Project Protocol（HTTP / CLI 模式） |
| **第三方 Agent 开发者** | [extension/agent-sdk.md](./extension/agent-sdk.md) | → `packages/agent-sdk/` |
| **Skill 编写者** | [extension/skills.md](./extension/skills.md) | → `packages/web/src/skills/` |
| **嵌入式服务集成者** | [extension/embedded-services.md](./extension/embedded-services.md) | → `~/.clawdao/services/` |
| **Provider 集成者** | [extension/provider-integration.md](./extension/provider-integration.md) | → `packages/web/src/services/llm/` |
| **AI 编码助手** | [`AGENTS.md`](../AGENTS.md)（仓库根） | → [coding-standards.md](./coding-standards.md) |
| **发版维护者** | [release.md](./release.md) | → [guides/releases/](./guides/releases/) |
| **产品 / 售前 / 文案** | [features.md](./features.md) | → §十 对外表述红线 |

---

## 文档树

```
docs/
├── README.md                      ← 本文件（文档总入口）
├── STRATEGY.md                    ← 项目目标与战略定位（4 层 + 非目标 + 成功指标）
├── CHARTER.md                     ← 根本文档清单
├── coding-standards.md            ← 强制规范（4 个根本文档之一）
├── features.md                    ← 功能清单（已实现 / 计划中，对外文案的事实基线）
├── getting-started.md             ← 5 分钟上手
├── developer-guide-for-projects.md ← 应用开发指南（Project Protocol）
├── release.md                     ← 发版节奏与阶段记录
│
├── agents/                        ← AI 编码助手专项说明（架构 / 构建测试 / 跨平台 / 全局规则）
├── architecture/                  ← 架构总览（8 篇）
│   ├── README.md / overview.md    ← 索引与一图一文
│   ├── module-map.md              ← 每模块一行职责
│   ├── data-flow.md               ← 核心数据流
│   ├── ground-truth.md            ← 事实表
│   ├── protocol.md / mcp-and-skills.md / agent-asset-storage-paradigm.md
│
├── extension/                     ← 扩展指南（7 篇）
│   ├── agent-sdk.md               ← 第三方 Agent 接入
│   ├── skills.md                  ← Skill 编写
│   ├── embedded-services.md       ← 嵌入式服务集成
│   ├── provider-integration.md    ← Provider 集成
│   ├── third-party-adapter.md / liveact-server-deployment.md / recording-workspace.md
│
├── features/                      ← 功能专题（含历史阶段专题文档）
├── guides/                        ← How-to（含 releases/ 发版子目录）
├── helps/                         ← 面向普通用户的操作帮助（01 ~ 12）
├── api/                           ← 接口说明（中英双语）
├── conventions/                   ← 命名字典（4 个根本文档之一）
├── legal/                         ← 服务条款与隐私政策
├── security/                      ← 产品性质与安全声明
├── adr/                           ← 架构决策记录（44 篇，历史记录，只增不改）
└── release-notes/                 ← 版本说明（历史记录）
```

---

## 4 个根本文档

> **修改这 4 份 = 阶段切换。** 详见 [CHARTER.md](./CHARTER.md)。

| 文档 | 作用 |
|---|---|
| [STRATEGY.md](./STRATEGY.md) | 项目目标（4 层战略 + 非目标 + 成功指标）|
| [`AGENTS.md`](../AGENTS.md)（仓库根） | AI 编码助手必读 |
| [coding-standards.md](./coding-standards.md) | 强制规范（含 §10 单一机制、§11 重构前测试）|
| [conventions/entity-naming-dictionary.md](./conventions/entity-naming-dictionary.md) | 命名规范（单一来源）|

其他文档都是派生的。

---

## 文档原则

1. **文档是代码的注脚，注脚不能反过来定义代码**
2. **每条结论必须有 `file:line` 引用**（除非是纯介绍性内容）
3. **新功能 PR 必须同步更新对应文档**
4. **架构变动必须更新 `docs/architecture/`**
5. **命名规范变更必须先更新 `docs/conventions/` 再写代码**
6. **对外表述遵守 [features.md §十](./features.md) 的红线**；定位与口径以《战略规划 · 03-商业化纲领》v4 为准，历史文档（`adr/`、`release-notes/`）保留当时原貌，不作回改

---

## 文档与代码同步

- **每次 PR**：必须更新对应 architecture/ 文档（如有架构变动）
- **每次大版本**：必须更新 README.md + release-notes/
- **每次大重构**：必须先做"代码考古"再写"目标架构"

---

## 快速链接

- [仓库根 README.md](../README.md) — 定位、一句话、快速开始
- [getting-started.md](./getting-started.md) — 5 分钟上手
- [helps/README.md](./helps/README.md) — 普通用户操作帮助索引
- [architecture/overview.md](./architecture/overview.md) — 架构一图一文
- [features.md](./features.md) — 功能清单与对外表述红线
- [release.md](./release.md) — 发版记录
- [STRATEGY.md](./STRATEGY.md) — 项目战略
- [`AGENTS.md`](../AGENTS.md) — AI 编码助手必读
