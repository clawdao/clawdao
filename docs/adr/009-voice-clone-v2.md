---
title: "ADR-009: 语音克隆 v2 质量评估标准（v1.0.14）"
type: adr
status: accepted
date: 2026-09-20
last_updated: 2026-09-20
author: Codex
parent: docs/plans/v1/06-multimodal-pipeline.md
decides: v1.0.14 多模态生产 / 语音克隆 v2
audience: 维护者 / 贡献者
---

# ADR-009: 语音克隆 v2 质量评估标准

## 状态

**已接受** — 2026-09-20，v1.0.14 阶段。

## 决策

### 9.1 评估指标

```ts
interface QualityScore {
  similarity: number;  // 0~1
  mos: number;         // 1~5
  snr: number;         // dB
  recommendation: 'excellent' | 'good' | 'fair' | 'poor';
}
```

### 9.2 推荐阈值

| similarity | recommendation | 含义 |
|---|---|---|
| ≥ 0.85 | `excellent` | 生产可用 |
| 0.70 ~ 0.85 | `good` | 可用 |
| 0.50 ~ 0.70 | `fair` | 需要重新录制或换 ref audio |
| < 0.50 | `poor` | 不可用 |

### 9.3 多语言

6 种语言：zh / en / ja / ko / fr / mul。每种语言映射到不同的 CosyVoice 模型（CosyVoice-300M-* 系列）。

### 9.4 持久化

`voice_clone_history` SQLite 表，结构：

```sql
CREATE TABLE voice_clone_history (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ref_audio_path TEXT NOT NULL,
    output_path TEXT NOT NULL,
    language TEXT NOT NULL,
    similarity REAL NOT NULL,
    mos REAL NOT NULL,
    snr REAL NOT NULL,
    recommendation TEXT NOT NULL,
    created_at INTEGER NOT NULL
)
```

Tauri commands: `voice_clone_history_list` / `_add` / `_remove`。

## 理由

**为什么 similarity = 0.85 阈值？**
- 经验值：>0.85 主观评测"听不出明显差异"
- 低于 0.85 仍有可闻音色失真

**为什么不用 LLM-based MOS？**
- LLM 评估音频需要专门模型（AudioLM 类）
- heuristic 已经够用（覆盖 80% 场景）
- 后续可升级到 SenseVoice MOS

**为什么 6 种语言而不是 100+？**
- CosyVoice 系列只支持 5 种 + multilingual
- 100+ 语言的模型质量参差不齐
- 用户场景主要在 zh + en

## 影响

- TS: 2 个新文件 + 1 个 slice + 1 个测试文件
- Rust: 1 个 migration + 1 个 VoiceCloneRecord struct + 3 个 Tauri commands
- 测试: +8 个 (TS)
