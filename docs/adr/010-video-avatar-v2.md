---
title: "ADR-010: 视频数字人多模型选择策略（v1.0.15）"
type: adr
status: accepted
date: 2026-09-27
last_updated: 2026-09-27
author: Codex
parent: docs/plans/v1/06-multimodal-pipeline.md
decides: v1.0.15 多模态生产 / 视频数字人 v2
audience: 维护者 / 贡献者
---

# ADR-010: 视频数字人多模型选择策略

## 状态

**已接受** — 2026-09-27，v1.0.15 阶段。

## 决策

### 10.1 4 个模型

| Model | 分辨率 | 帧率 | 延迟 | 实时 | VRAM |
|---|---|---|---|---|---|
| SadTalker | 720/1080 | 24/30 | 4s | ❌ | 4GB |
| MuseTalk | 720/1080/1440 | 24/30/60 | 800ms | ✅ | 6GB |
| ER-NeRF | 720/1080/1440/2160 | 30/60 | 200ms | ✅ | 8GB |
| Hallo2 | 1080/1440/2160 | 24/30 | 3s | ❌ | 10GB |

### 10.2 默认选择

- 默认 = `sadtalker`（兼容性最广）
- 用户设置实时 = 自动切换 `musetalk` / `er-nerf`
- 用户设置 2K + 高质量 = `hallo2`
- 优先级：realtime > resolution > framerate > latency

### 10.3 4 个内置 preset

| ID | 名称 | 模型 | 分辨率 | 帧率 |
|---|---|---|---|---|
| business-female-host | 商务女主持 | sadtalker | 1080 | 30 |
| vtuber | 虚拟主播 | musetalk | 720 | 60 |
| retro-teacher | 复古教师 | hallo2 | 1080 | 24 |
| digital-twin | 数字孪生 | er-nerf | 2160 | 60 |
