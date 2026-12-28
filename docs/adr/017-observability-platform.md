---
title: "ADR-017: 可观测性平台（v1.0.22）"
type: adr
status: accepted
date: 2026-11-15
last_updated: 2026-11-15
author: Codex
parent: docs/plans/v1/08-quality-observability.md
decides: v1.0.22 质量 / 可观测性平台
audience: 维护者 / 贡献者
---

# ADR-017: 可观测性平台

## 决策

### 17.1 用户行为遥测

- 7 种 event type：
  - app_open / app_close
  - agent_invoked / tool_called
  - feature_used
  - error_occurred
  - update_available
- 默认 opt-in
- 关闭后立即停所有写入
- 5000 events 上限

### 17.2 健康检查

- 5 个 check：
  - database (Tauri db_ping)
  - airi_process (Tauri airi_status)
  - gateway (HTTP fetch /health)
  - disk_space (TODO)
  - memory (performance.memory)
- 5 分钟间隔
- 3 级：ok / degraded / critical

### 17.3 主 tag

v1.0.22 — v1.0.10~22 全部完成。
