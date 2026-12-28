---
title: "ADR-014: 插件市场评分 / 评论 / 多 registry（v1.0.19）"
type: adr
status: accepted
date: 2026-10-25
last_updated: 2026-10-25
author: Codex
parent: docs/plans/v1/07-agent-ecosystem.md
decides: v1.0.19 Agent 生态 / 插件市场 v2.0
audience: 维护者 / 贡献者
---

# ADR-014: 插件市场 v2.0

## 状态

**已接受** — 2026-10-25，v1.0.19 阶段。

## 决策

### 14.1 评分系统

- 评分：1~5 星
- 一个 user 对一个 agent 只能评 1 次（防刷分）
- 平均分 = sum(rating) / count
- 分布：1/2/3/4/5 各档计数

### 14.2 评论系统

- 评论长度 5~2000 字符
- helpful 计数（其他用户点"有用"）
- 评论者匿名 / 实名可选

### 14.3 多 registry

- 最多同时 3 个 registry URL
- 自动同步：每 6h
- 冲突解决：版本号优先 + 用户选择
- 离线：30 天本地缓存

## 理由

**为什么限 3 个 registry？**
- 太多 registry 性能差（每次查询 N 个源）
- 3 个覆盖：官方 / 私有 / 镜像
- 与 npm registry 模型对齐

**为什么 6h 同步？**
- 太频繁：浪费带宽
- 太慢：用户看不到新版本
- 6h 是社区经验值

## 影响

- `packages/web/src/services/marketplace/reviews.ts` — 评分 / 评论
- TS 测试: 8 个
