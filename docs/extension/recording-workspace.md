# 录播 workspace 路径文档（指针）

> **2026-08-13（ADR-028）**：C3 录播已抽离为独立应用 **clawdao-live-studio**，ClawDao 消费但不拥有。
> 完整文档已迁移至 live-studio 仓，本文件仅保留指针与路径约定摘要。

## 新位置

- 完整文档：`clawdao-live-studio/docs/recording-workspace.md`
- ClawDao 侧入口：老板页 → 录播 tab（RecordingsTab 薄壳，消费 live-studio API）

## 路径约定（不变）

| 平台 | 默认 workspace |
|---|---|
| macOS | `~/Movies/clawdao/recordings/` |
| Windows | `%USERPROFILE%\Videos\clawdao\recordings\` |
| Linux | `~/Videos/clawdao/recordings/` |

三件套（mp4 / srt / json）布局、手动+自动双触发、失败恢复等细节见 live-studio 仓文档。
