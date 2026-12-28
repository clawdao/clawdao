---
title: "亿检智能体 ClawDao 功能清单"
type: reference
status: active
date: 2026-10-23
audience: 产品设计 / 商品文案 / 售前材料
source: 代码实测扫描（packages/、apps/desktop、docs/features、docs/security）
---

# 亿检智能体（ClawDao）功能清单

> **用途**：商品设计、售前材料、文案撰写的事实基线。
> **方法**：从**实际包结构与文档状态**提取，区分「已实现 / 计划中」。
> **⚠️ 使用纪律**：`docs/features/` 下部分文档标题含「计划文档」字样，**计划中的能力不得写进对外文案**。

---

## 一、产品定性

| 项 | 值 |
|---|---|
| 产品名 | 亿检智能体（ClawDao） |
| 产品定位 | **任何人的创意都值得被看见、被实现。Claw 是替你干活的数字员工与工具，Dao 是和你一起把创意做出来的社群 —— 一个面向组织进化的智能体 Harness。**（口径：《战略规划 · 03-商业化纲领》v4，2026-12-28） |
| 当前版本 | **v1.0.41**（`package.json`；版本说明见 `docs/release-notes/`） |
| 发行主体 | **ClawDao Labs** |
| 应用标识 | `net.clawdao` |
| 官网 | https://www.limschain.com |
| 形态 | 一个 npm 包 + 一条命令 + 浏览器即用（macOS / Linux / Windows）；Tauri 2 桌面壳为可选增强 |
| 内嵌运行时 | Bun（gateway / agent-server sidecar） |
| 数据存放 | 本地目录（含 `.clawdao/project.json` 元数据），可备份、可迁移，不锁定专有格式 |

**一句话定性**（引自 `docs/security/product-nature-statement.md`）：

> 本地优先的数字员工运行平台——把大模型接到用户自己机器上的文件、终端和应用上，代替用户执行用户明确下达的任务。

---

## 二、包结构（已实现）

| 包 | 名称 | 职责 |
|---|---|---|
| `packages/clawdao` | `@clawdao/clawdao` | 本地 AI 数字员工运行时（npm 包 + CLI） |
| `packages/agent-sdk` | `@clawdao/agent-sdk` | 自定义智能体 SDK，经 Module Bus 协议接入运行时 |
| `packages/web` | `@clawdao/web` | 客户端前端 |
| `packages/im-gateway-generic` | — | 通用 HTTP 网关侧车（微信 / 飞书 / 钉钉等 IM ↔ Module Bus） |
| `packages/ddn-client-hub` | — | 客户端中枢 |
| `packages/shared-types` / `shared-utils` | — | 共享类型与工具 |
| `apps/desktop` | — | 桌面端打包（Windows） |

---

## 三、核心机制：应用

**应用是围绕一件任务组织起来的员工、知识、对话与产出的工作空间**：你为一件任务配好的员工、放进来的知识、聊过的对话、做出来的产出，都归在这件事下面。本地文件夹只是它的存放形式之一（根目录含 `.clawdao/project.json` 元数据），不是它的定义。

| 应用里组织的内容 | 说明 |
|---|---|
| 员工 | 一个或多个 Agent（Codex / Claude Code / OpenClaw / 自研等），每个有自己的职责说明、技能与记忆 |
| 知识 | 知识库（文档 + Embedding）与工作流配置 |
| 对话 | 按会话分类的对话历史 |
| 产出 | 对话中产出的 HTML / 图表 / 代码 / 视频，以及录播导出的 mp4 + srt + json |
| 运行时 | node / python / rust / go / dart / jvm 等多种应用类型（见 `packages/web/src/apps/project/types.ts`） |

做好的应用可上架到应用市场（发现 / 安装 / 评价 / 版本管理），由社区继续改进。

实现位置：`packages/web/src/apps/project/`（含 components / hooks / services / types）

---

## 四、数字员工类型（已实现，开箱即用）

| 类型 | 创建方式 | 能力 | 场景 |
|---|---|---|---|
| 空白智能体 | 文件夹 → 添加组件 | 从零定制 | 个人助理、数据分析 |
| 编码智能体 | 市场安装 / 自行配置 | 一个或多个编码 Agent + 对话 | 结对编程、代码审查 |
| 直播智能体 | 直播工具箱模板 | 数字人 + TTS + 弹幕 + 录播 | 直播场景 |
| 团队项目 | AI 开发团队模板 | 多员工 + CEO 调度 + 任务 | 虚拟研发团队 |
| 客服项目 | 客服团队套装模板 | 主管 + 技术支持 + 售后 | 企业客服中心 |
| 内容创作项目 | 内容创作助手模板 | 多平台内容管线 + 批量产出 | 内容日更 |
| 代码项目 | 打开代码文件夹 | 代码理解 + 自动开发 + PR | 开发全流程 |
| 语音项目 | 语音克隆工作室模板 | 声音采样 + 训练 + 批量 TTS | 配音制作 |

---

## 五、持续目标系统（Goal System）✅ 已实现

> 来源：`docs/features/goal-system.md`（v1.0.26 · B1 工作线）

**解决什么**：让智能体为**跨多轮对话的长期目标**持续工作——用户设定目标后，session 空闲时系统自动注入延续提示词发起新一轮，直到目标达成或受阻。

| 概念 | 说明 |
|---|---|
| 持续目标 sessionGoal | 绑定 session 的长期目标，含 objective、状态、token 预算 |
| 状态机 | 6 态：`active`/`paused`/`blocked`/`usage_limited`/`budget_limited`/`complete` |
| 目标延续 | session idle 时自动注入 steering 提示词发起新 turn |
| 目标预算 | token 预算耗尽自动转 `budget_limited` |

**权限分工（硬约束）**：
- Agent 只能标记 `complete` / `blocked`，且须携带乐观锁
- 系统控制 `budget_limited` / `usage_limited`
- 用户控制 `paused` / 恢复 / 编辑 / 取消

> **售前价值**：这是「**不会聊着聊着就跑题**」的技术依据，可作为可靠性论据。

---

## 六、数字员工编排（Orchestration）✅ 已实现

> 实现位置：`packages/web/src/services/orchestration/` + `services/goal/`
> UI：`components/OrchestrationPanel/`、`stage/components/OrgOrchestrationModal.tsx`（含测试）

**解决什么**：把一个需要多名智能体协作的目标，自动拆解为**策略树**，分配子任务、串行或并行执行、跟踪进度，失败按重试策略处理，重要决策点暂停等确认。

| 概念 | 说明 |
|---|---|
| 编排策略 | 绑定在目标上的子任务集合，模式为 serial / parallel / conditional |
| 子策略 | 分配给单个智能体的子任务，含任务描述、重试策略、超时、上下游 |
| 上下文管道 | 前序子任务的产出按 outputKey 汇聚，作为后续子任务的输入 |
| 重试策略 | `none`（失败即终止）/ `retry_once`（退避重试）/ `skip_on_fail`（跳过继续）/ `escalate_to_ceo`（挂起并通知） |

**与持续目标系统的关系**：三体系协作——B1 持续目标（长期目标）+ B2 待办清单（步骤）+ B3 编排（多智能体分工）。

> ⚠️ **文档滞后提示**：`docs/features/employee-orchestration.md` 标题仍写「计划文档」，v1.0.32 发版说明亦列为未跑通项。**但代码已完整实现（含测试）**，文档未同步。

---

## 七、其他能力模块

| 模块 | 文档 | 状态 |
|---|---|---|
| 提供商能力（4 项） | `2026-07-02-provider-4-capabilities.md` | 已实现 |
| 员工自进化 A4 | `2026-07-09-employee-self-evolution-a4.md` | 见下方红线 |
| 图片驱动阶段 | `2026-07-16-photo-driven-stage-b2.md` | 已实现 |
| 录音 | `2026-07-30-recording-c3.md` | 已实现 |
| VRM/Live2D | `2026-08-06-vrm-live2d-removal.md` | **已移除** |
| 安全管控 | `security-control.md` | 已实现 |
| 模型目录/算力 | `docs/plans/v1/v1.0.33/071-platform-scope-model-catalog.md` | 已实现 |

---

## 八、安全与合规（重要差异化）

`docs/security/product-nature-statement.md` 是**面向第三方安全厂商与 IT 管理员的正式说明**，因产品形态（本地执行代码 + 内嵌解释器）易被杀软启发式引擎误报。

该文件的使用纪律值得沿用到商品文案：

> **诚实标注局限反而是提高通过率的最有效手段。夸大一旦被分析师发现，将导致本次及后续全部被拒。**

**可对 B 端客户讲的实话**：

| 事项 | 事实 |
|---|---|
| 误报原因 | 本地执行代码的产品形态，非恶意软件 |
| 已知局限 | 文档 §6 明确列出，**不得删除、不得夸大** |
| 代码签名 | **计划中**（见 `windows-code-signing.md`）——不可宣称已签名 |
| 数据 | 本地文件夹，可自行备份、可迁移 |

> **⚠️ 企业采购必读**：当前**代码签名仍在计划中**。若客户安全部门要求已签名安装包，需如实告知进度。

---

## 九、面向 20–500 人中小企业的价值定位

> 目标客户：20–500 人中小企业（非 C 端个人）

| 企业痛点 | 本产品对应 | 依据 |
|---|---|---|
| AI 用几次就聊跑题 | 持续目标系统 + token 预算 | goal-system ✅ |
| 数据在别人服务器里 | 本地优先，数据自持 | 应用机制 ✅ |
| 换工具就被锁定 | 本地目录 + 开源，不锁定专有格式 | 应用机制 ✅ |
| 想要的能力没有 | 员工 / 技能 / 服务 / 模型四个扩展点，社区可建 | 4 层扩展 ✅ |
| 内容/客服/代码重复劳动 | 8 类数字员工开箱可用 | 数字员工类型 ✅ |
| 安全部门不放心 | 有正式安全说明文件 | 安全模块 ✅ |

**⚠️ 表述边界**：以上是**能力描述**，不得写成「替代 X 名员工」「节省 Y 人力」「提效 Z%」。B 端客户对「替代人力」高度敏感，且属效果承诺。

---

## 十、对外表述红线

| 禁止 | 原因 |
|---|---|
| `自我进化` / `自进化` | v8 机审已验证驳回词根。文档 `employee-self-evolution` **仅限内部指代功能**，对外改用「持续优化」 |
| `数智化` | 同上 |
| `系统`（指商业自动运转） | 同上；产品名「智能体平台」可用 |
| ~~多员工编排 / 并行调度 / CEO 调度~~ | **已于 v1.0.26 落地**（代码与测试均在，见 §六）；对外仍按「能力描述」写，不写效果承诺 |
| 代码已签名 | **仍在计划中** |
| 提效百分比 / 替代人力 / 降本数字 | 效果承诺 |
| 具体平台名绑定 | 平台合规要求 |

---

## 十一、发行主体说明

| 项 | 值 |
|---|---|
| **发行主体** | **ClawDao Labs**（开源社区名义） |
| 产品性质 | 社区开源项目（AGPL-3.0-only），不以公司实体署名 |
| 发行主体（对外一律用这个） | **ClawDao Labs** |

> ✅ **已修正（2026-10-24）**：此前 `docs/security/product-nature-statement.md` 第 47 行写的是
> 「发行主体：DDN Team（上海德万网络科技）」，而**上海德万网络科技是另一家公司**（DDN 区块链团队），
> 与本商品的开发/销售主体**不是同一家** ⇒ 主体不一致。
> 该文件用于**杀软误报申诉**与**企业白名单申请**，目标客户为 20–500 人企业（不少有安全部门会核阅）——
> **发行主体写错直接影响申诉通过率**。
> ⇒ 现已统一为**ClawDao Labs**，且与安装器 / MSI 里显示的 `bundle.publisher` 一致
> （守卫：`apps/desktop/scripts/__tests__/tauri-config-schema.test.mjs` 断言
> `bundle.publisher` === `docs/features.md` 的「发行主体」⇒ 主体改名时不会再静默漂移）。
>
> ⚠️ **2026-12-28 口径**：对外**不再写任何公司实体名**，发行主体一律写作「**ClawDao Labs**」
> （开源社区名义）；安装器 / MSI 的 `bundle.publisher`、`copyright`、NSIS `LegalCopyright`
> 与 `Cargo.toml` authors 同步为 `ClawDao Labs`。
>
> ⚠️ 仍需注意：官网 `https://www.limschain.com` 是**管理台 / 应用市场**地址，与产品官网
> （`https://limschain.com`）不是一回事 —— 对外材料写哪个，按材料性质选。

---

## 十二、相关文档索引

| 文档 | 内容 |
|---|---|
| `docs/features.md` | 本文件 |
| `docs/security/product-nature-statement.md` | 产品性质与安全声明（含已知局限） |
| `docs/guides/av-false-positive-appeal.md` | 杀软误报申诉流程 |
| `docs/helps/02-quickstart-5min.md` | 5 分钟快速开始 |
| 亿检链平台侧功能清单 | 平台（Dao 侧）文档，不在本仓库 |