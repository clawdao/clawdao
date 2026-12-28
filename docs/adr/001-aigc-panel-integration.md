---
date: 2026-05-05
status: accepted
deciders: ClawDao Team
---

# ADR-001: AIGCPanel 本地 AI 模型创作能力集成

## 背景

ClawDao 需要支持本地化 AI 模型创作（语音合成、语音识别、视频数字人），参考 AIGCPanel 的设计。

## 决策

采用 **EasyServer 模型包规范** + **Rust 子进程管理** + **React 功能面板** 三层架构：

1. **模型包规范**：沿用 AIGCPanel 的 `config.json` + `entry` 命令格式
2. **Rust 后端**：`aigc::model_package` 扫描器 + `aigc::easy_server` 子进程生命周期管理
3. **前端 UI**：AIGCPanel 组件，按功能分 Tab（TTS / VoiceClone / ASR / VideoGen）

## 后果

- **优点**：降低第三方模型接入门槛，统一模型管理抽象
- **缺点**：Rust 子进程通信协议需适配不同模型的 HTTP API 格式
- **风险**：本地模型资源占用较高，需限制并发实例数

## 替代方案

- 纯 Node.js 子进程管理（放弃，与 Tauri 架构冲突）
- Docker 容器化（放弃，桌面场景过重）
