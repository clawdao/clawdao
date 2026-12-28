---
title: "ADR-016: 性能 + 错误追踪（v1.0.21）"
type: adr
status: accepted
date: 2026-11-08
last_updated: 2026-11-08
author: Codex
parent: docs/plans/v1/08-quality-observability.md
decides: v1.0.21 质量 / 性能 + 错误追踪
audience: 维护者 / 贡献者
---

# ADR-016: 性能 + 错误追踪

## 决策

### 16.1 Telemetry

- counter / gauge / histogram 三种 metric
- 内存 buffer + 60s auto-flush
- 3 个 sink：Console / MemoryBuffer / (future: OpenTelemetry)
- 上限 10,000 samples（环形）

### 16.2 Error Tracking

- `captureException(err, ctx)` — 异常捕获
- `captureMessage(msg, level, ctx)` — 消息捕获
- 4 级 level：info / warn / error
- 聚合（key = message + tags）— 重复只 +1 count
- 3 个 reporter：Console / (local SQLite) / (Sentry-like, opt-in)
- 上限 1000 aggregates

## 理由

**为什么内存 buffer？**
- v1.0.21 是基础，未来可插拔
- 不强制外部依赖
- 测试友好

**为什么聚合？**
- 同一错误 1000 次 → 不应产生 1000 条记录
- 聚合后 UI 只显示"X 发生 Y 次"
