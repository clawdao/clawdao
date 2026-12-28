---
title: "ClawDao 亿检智能体帮助文档"
type: help-index
audience: 所有用户
---

# ClawDao 亿检智能体帮助文档

> 面向普通用户的操作文档，按「上手 → 协作 → 进阶 → 运维 → 排错」5 段组织。

## 阅读路径

```
[01] 亿检智能体是什么
   ↓
[02] 5 分钟跑起来
   ↓
[03] 初始化向导 ──→ [04] 应用市场
   ↓
[05] 第一个员工 ──→ [06] 多员工协作 ──→ [07] A4 持续优化
   ↓
[08] 直播与录播 ──→ [09] Provider 管理 ──→ [10] 安全策略
   ↓
[11] 数据备份与迁移
   ↓
[12] 常见问题 FAQ
```

## 全部文档

| # | 标题 | 用途 |
|---|---|---|
| 01 | [ClawDao 亿检智能体是什么](01-clawdao-island-intro.md) | 开篇 · 一句话 + 三个比喻 |
| 02 | [5 分钟跑起来](02-quickstart-5min.md) | 下载 → 安装 → 第一次启动 |
| 03 | [初始化向导](03-init-wizard.md) | 创建组织 + 配置大模型 |
| 04 | [应用市场](04-app-marketplace.md) | 浏览与一键安装 AI 应用 |
| 05 | [第一个 AI 员工：和 CEO 对话](05-first-employee-ceo.md) | 进入对话 + 产物 + 历史 |
| 06 | [多员工协作](06-multi-employee.md) | CEO 调度 + 任务看板 + 团队模板 |
| 07 | [A4 持续优化](07-a4-self-evolution.md) | 让员工越用越懂你 |
| 08 | [直播舞台与录播](08-live-recording.md) | B2 真实视频 + C3 录播 |
| 09 | [Provider / 模型管理](09-provider-management.md) | 换大脑 + 改 API Key |
| 10 | [安全策略与审计](10-security-policy.md) | PolicyEngine + AuditLog + 沙箱 |
| 11 | [数据备份与迁移](11-backup-migration.md) | 把岛搬走 / 分享应用 |
| 12 | [常见问题 FAQ](12-faq.md) | 装不上 / 不响应 / 慢 |

## 截图说明

每篇文档在对应步骤位置用「📷 *待补截图*：……（`文件名`）」标注需要补的截图，文档末尾另附「**📷 待补截图清单**」。

**统一存放路径**：`docs/helps/assets/help/<doc-slug>/<step>.png`（补图后把对应占位行改回 Markdown 图片语法，路径填 `assets/help/<doc-slug>/<step>.png` 即可）

| Doc slug | 对应文档 |
|---|---|
| `02-quickstart/` | 02 |
| `03-init/` | 03 |
| `04-marketplace/` | 04 |
| `05-ceo/` | 05 |
| `06-multi/` | 06 |
| `07-a4/` | 07 |
| `08-live/` | 08 |
| `09-provider/` | 09 |
| `10-security/` | 10 |
| `11-backup/` | 11 |
| `12-faq/` | 12 |

> ⚠️ 当前所有截图都是**占位**（按描述命名），需运营 / 设计同学按清单补真实截图。

## 维护说明

- 每篇文档 frontmatter 标 `type: help`
- `related` 字段标向上 / 向下关联
- 修改文档请同步更新本 README 的目录
- 新增 help 文档请补一行表格 + 一行 slug
