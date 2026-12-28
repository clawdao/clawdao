---
title: "ADR-015: 觉知岛深度集成 + 隐私控制（v1.0.20）"
type: adr
status: accepted
date: 2026-11-01
last_updated: 2026-11-01
author: Codex
parent: docs/plans/v1/07-agent-ecosystem.md
decides: v1.0.20 Agent 生态 / 觉知岛深度集成
audience: 维护者 / 贡献者
---

# ADR-015: 觉知岛深度集成

## 状态

**已接受** — 2026-11-01，v1.0.20 阶段。v1.4 Agent 生态 3 子阶段全部完成。

## 决策

### 15.1 DdnHubBridge 统一接口

7 个 sub-API：
- `account` — 账号管理
- `products` — 产品列表
- `feedback` — 反馈提交
- `updates` — 更新检查
- `recommendations` — 个性化推荐
- `push` — 推送订阅
- `sync` — 配置同步
- `privacy` — 隐私控制

### 15.2 隐私控制

默认配置（默认 opt-in）：
- `shareUsage: false` (opt-in)
- `recommendations: true`
- `push: true`
- `telemetry: true`

设置面板提供 4 个独立开关。

## 理由

**为什么用单一 Bridge 而不是 3 个独立 adapter？**
- 3 个 adapter (ddnClientHubAdapter / ddnHubHandoff / ddnHubCompatActions) 职责重叠
- Bridge 统一接口让 UI 调用简单
- 易于 mock（测试）

**为什么默认 `shareUsage: false`？**
- 隐私顾虑
- 用户主动 opt-in 更合规
- 推荐 / 推送 / telemetry 默认开（因为不涉及个人数据）
