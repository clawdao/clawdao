# Session 与 Avatar（形象）的关系指南

> 版本：v1.0.4  
> 适用范围：ClawDao 前端开发、产品设计与架构决策

---

## 核心原则

**形象（Avatar/Overlay）是 Session 的可视化层，不是独立功能。**

Session 是一个"对话容器"，包含：
- 绑定的 Agents (`agentIds`)
- 消息历史 (`messages`)
- 知识库 (`knowledgeBaseIds`)
- 角色形象 (`characterId` → `avatarType` + `avatarModelUrl`)

Overlay 是这个容器的**可视化渲染器**。就像视频会议中视频窗口是会议的视觉呈现，Overlay 是 Session 的视觉呈现。

---

## 架构关系

```
┌─────────────────────────────────────────────┐
│              Session (对话容器)               │
│  ┌─────────────┐    ┌─────────────────────┐ │
│  │  文本视图    │    │     形象视图         │ │
│  │(SessionPanel)│   │     (Overlay)       │ │
│  │  完整消息    │    │  字幕 + 口型同步     │ │
│  │  产物管理    │    │  最近消息气泡       │ │
│  └─────────────┘    └─────────────────────┘ │
│         ↑ 两者共享同一个 Session State       │
│         └────────── Module Bus ────────────┘ │
└─────────────────────────────────────────────┘
```

### 数据流

1. **创建 Session** 时，从选中的 `CharacterCard` 复制 `characterId`（而非快照 `avatarType`/`avatarModelUrl`）
2. **运行时**，Overlay 根据 `session.characterId` 动态解析形象配置
3. **切换 Session** → Overlay 自动切换形象
4. **语音输入** 在两个视图中都可用：SessionPanel 的 Mic 按钮 或 Overlay 的 Mic 按钮

---

## 数据模型

```typescript
interface Session {
  id: string;
  title: string;
  agentIds: string[];
  messages: SessionMessage[];
  characterId: string | null;        // 绑定到 settings.characters 中的角色
  avatarType: ...;                   // 保留为快照（导出/备份用）
  avatarModelUrl: ...;
  knowledgeBaseIds?: string[];
  createdAt: string;
  updatedAt: string;
}
```

**注意**：`avatarType` 和 `avatarModelUrl` 保留为快照字段，用于 Session 导出/备份时记录当时的形象配置。运行时 Overlay 优先使用 `characterId` 动态查询。

---

## 状态管理

### 当前状态（v1.0.4 之前）—— 问题所在

```
settings.activeCharacterId  →  控制 CharacterPanel / Overlay
session.avatarType          →  创建时的快照，运行时不生效
```

**问题**：Session 与 Overlay 脱节。你在 Session A 对话，Overlay 可能显示 Character B。

### 目标状态（v1.0.4）

```
session.activeSessionId     →  控制当前会话
session.characterId         →  控制 Overlay 形象
settings.characters[]       →  角色配置库（不控制运行时）
```

**规则**：
- `settings.activeCharacterId` 仅用于 CharacterPanel 的"选中态"（编辑/预览）
- Overlay 的形象由 `activeSession.characterId` 决定
- 切换 Session 时，Overlay 自动同步形象

---

## Overlay 按钮职责

| 按钮 | 图标 | 职责 | 行为 |
|------|------|------|------|
| 设置 | ⚙️ | 打开**角色设置弹窗** | 唤起主窗口 → 切换到 CharacterPanel → 打开当前角色编辑 |
| 话筒 | 🎤 | **直接语音输入** | 在 Overlay 内开始 STT → 识别完成后通过 moduleBus 发送 |
| 缩小/放大 | -/+ | 调整 Overlay 大小 | 本地窗口操作 |
| 重置 | ↗️ | 重置窗口大小 | 本地窗口操作 |
| 关闭 | ✕ | 隐藏 Overlay | 本地窗口操作 |
| 调整位置 | 👆 | 拖拽模式开关 | 本地窗口操作 |

**已移除**："会话"按钮（💬）。Overlay 本身就是会话的可视化层，不需要跳转到 SessionPanel。

---

## 语音交互

### 两个视图的语音能力

| 能力 | SessionPanel | Overlay |
|------|-------------|---------|
| 语音输入 (STT) | ✅ Mic 按钮 | ✅ Mic 按钮（直接工作，不唤起主窗口） |
| 语音输出 (TTS) | ✅ 每条消息可朗读 | ✅ 自动朗读（由 `avatar:speak` 事件驱动） |
| 口型同步 | ❌ 无 | ✅ `useAvatarSpeech` + `lipSync` |
| 字幕显示 | ❌ 无 | ✅ `subtitleText` 状态 |

### 语音唤醒（Wake Word）—— 规划中

见 `docs/plans/v1.0.4-voice-wake-word.md`

---

## 产物展示

| 产物类型 | Overlay 展示 | SessionPanel 展示 |
|---------|-------------|------------------|
| 文本回复 | 字幕 + 口型同步 | 完整 Markdown 渲染 |
| Markdown | 纯文本字幕 | ReactMarkdown + remarkGfm |
| 代码块 | 简化提示"生成了一段代码" | 代码高亮 + 复制/下载 |
| 文件下载 | 悬浮提示"文件已生成" | 下载按钮 |
| RAG 引用 | 不显示引用标记 | 可点击展开原文 |
| 历史记录 | 最近 3-5 条消息气泡 | 完整会话历史 |

---

## 开发者注意事项

1. **不要从 `settings.activeCharacterId` 读取 Overlay 形象** — 始终从 `activeSession.characterId` 读取
2. **修改角色配置后** — 已创建的 Session 不会自动更新（快照行为），除非 Session 保存的是 `characterId` 引用
3. **Overlay 中引入 `useSTT`** — 需要确保音频设备不冲突（SessionPanel 和 Overlay 同时只能一个在使用话筒）
4. **TTS 事件广播** — `useTTS.speak()` 会向所有窗口广播 `avatar:speak` 事件，Overlay 和 SessionPanel 都会收到
