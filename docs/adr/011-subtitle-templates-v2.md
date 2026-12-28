---
title: "ADR-011: 智能字幕 + 视频模板（v1.0.16）"
type: adr
status: accepted
date: 2026-10-04
last_updated: 2026-10-04
author: Codex
parent: docs/plans/v1/06-multimodal-pipeline.md
decides: v1.0.16 多模态生产 / 字幕 + 一键成片 v2
audience: 维护者 / 贡献者
---

# ADR-011: 智能字幕 + 视频模板

## 状态

**已接受** — 2026-10-04，v1.0.16 阶段。

## 决策

### 11.1 智能字幕

- **自动标点**：基于停顿长度
  - 停顿 ≥ 800ms → 句号（。/ .）
  - 停顿 250~800ms → 逗号（，/ ,）
- **说话人识别**：`speakerId` 字段；`groupBySpeaker()` 工具
- **字体选择**：CJK-heavy → Noto Sans CJK SC；Latin-heavy → Roboto
- **翻译**：NLLB-200（200+ 语言，TS wrapper 在 `subtitle/translator.ts`）

### 11.2 4 个内置模板

| ID | 名称 | 时长 | 步骤数 |
|---|---|---|---|
| knowledge-share | 知识分享 | 10 分钟 | 4 |
| livestream-clip | 直播切片 | 2.5 分钟 | 3 |
| vlog | Vlog | 3 分钟 | 3 |
| tutorial | 教程 | 5 分钟 | 3 |

### 11.3 DSL

```ts
type TemplateStepKind = 'cut' | 'transition' | 'music' | 'subtitle' | 'logo' | 'voiceover';
interface TemplateStep { id; kind; params: Record<string, unknown>; }
```

JSON-based（不引入新依赖；React Flow 原生支持）。
