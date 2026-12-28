---
date: 2026-05-05
status: accepted
deciders: ClawDao Team
---

# ADR-002: 截图区域选择 + Vision 分析流程

## 背景

ClawDao 需要支持截图并发送给 LLM Vision API 进行分析，对标 AIRI 的 Desktop Overlay Vision 能力。

## 决策

采用 **前端区域选择遮罩** + **Rust `capture_area`** + **VisionAnalysisModal** 三层流程：

1. **触发**：托盘菜单 / 全局快捷键 / 聊天按钮 → 进入 `screenshotMode: 'selecting'`
2. **选择**：`ScreenshotOverlay` 组件提供全屏半透明遮罩 + 鼠标拖拽选择区域
3. **捕获**：`capture_area` IPC 命令截取选定区域，返回 base64 PNG
4. **分析**：`VisionAnalysisModal` 调用当前激活的 Provider 的 `/v1/chat/completions` Vision API

## 后果

- **优点**：用户体验流畅，无需离开应用即可完成截图→分析全流程
- **缺点**：Vision API 依赖外部 LLM Provider，本地无 Vision 模型时不可用
- **风险**：区域选择 UI 在高分屏/多显示器环境下可能有坐标偏差

## 替代方案

- 全屏截图后直接分析（放弃，缺少区域精准度）
- Rust 侧实现区域选择 UI（放弃，跨平台 UI 复杂度太高）
