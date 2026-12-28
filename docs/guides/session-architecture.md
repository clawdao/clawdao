# 会话架构文档

> **版本**：v1.0.29-pi（plan 23 stage 5+）  
> **最后更新**：2026-07-20  
> **涵盖**：SessionPanel 会话 / CEO Chat 会话 / 草稿会话 / 项目关联 / 持久化

---

## 一、概述

ClawDao 有两类会话：

| 类别 | 前端组件 | Redux Slice | 用途 |
|------|----------|-------------|------|
| **SessionPanel 会话** | `SessionPanel/index.tsx` + `SessionSidebar.tsx` | `sessionSlice` | 用户与"员工"角色的对话，支持多 Agent、项目绑定 |
| **CEO Chat 会话** | `stage/components/ceo-chat.tsx` | `ceoChat.slice` | CEO 面板中与"老板"角色的管理对话，无项目绑定 |

两类会话共享同一套后端持久化机制（JSONL 文件 via Pi SDK sidecar），但在 Redux 层有独立的状态树。

此外有一个统一的 **`chatSession.slice`**（feature flag `CLAWDAO_CHAT_UNIFIED=1`），旨在未来合并两套 slice，当前处于渐进迁移阶段。

---

## 二、数据模型

### 2.1 Session 状态

```typescript
// store/sessionSlice.ts
interface Session {
  id: string;              // FE 端 crypto.randomUUID()，持久化时 sidecar 加 clawdao: 前缀
  title: string;
  agentIds: string[];
  messages: SessionMessage[];
  characterId: string | null;   // 绑定的角色 ID
  avatarType: 'vrm' | 'live2d' | 'real' | 'none' | null;
  avatarModelUrl: string | null;
  projectId: string | null;     // v1.0.29-pi 新增：项目关联 ID
  createdAt: string;
  updatedAt: string;
  lastExtractedAt?: string;     // 记忆系统提取时间戳
}

interface SessionState {
  sessions: Session[];
  activeSessionId: string | null;
  draftProjectId: string | null;   // v1.0.29-pi 新增：草稿模式的项目 ID
  loading: boolean;
  error: string | null;
}
```

### 2.2 消息模型

```typescript
interface SessionMessage {
  id: string;              // FE 端 crypto.randomUUID()
  role: 'user' | 'agent' | 'system' | 'tool';
  agentId?: string | null;
  agentName?: string | null;
  content: string;
  timestamp: string;
  status?: 'thinking' | 'completed' | 'failed';   // 仅 agent 消息有
  stoppedAt?: string;
  toolCall?: { name: string; parameters?: string; result?: string };
}
```

### 2.3 侧栏派生名

`components/SessionPanel/derive.ts` 提供纯函数 `resolveDisplayName(session, ordinal)`：

1. 取 `session.title`（用户手动设置或首条消息自动派生）
2. 回退到第一条用户消息的 cleaned + truncated 版本
3. 再回退到第一条 assistant 消息
4. 最后显示「未命名会话 #N」

`cleanAndTruncate(text)` 执行 7 步清洗管线：去掉代码块/行内代码/URL → 合并空白 → 切句 → CN 24 字/EN 48 字截断。

---

## 三、会话创建路径（3 种）

### 3.1 创建模态框（"新建会话"弹窗）

- **触发**：无会话时欢迎页"新建会话"按钮、侧栏顶部按钮
- **打开**：`setShowCreateModal(true)`
- **UI 内容**：
  1. 标题输入框
  2. 角色选择（可选）：角色列表，选中后 materialize 时用
  3. 项目选择（可选）："不绑定项目" + 项目列表 + "活跃"徽标
- **操作**：
  - 选项目 `projectId` → 点击"设为草稿" → `setDraftProjectId(projectId)` 进入草稿
  - 不选项目 → 点击"设为草稿" → 直接 `dispatch(createSession(...))` 创建
- **取消**：关闭弹窗 + 清空本地 state（标题/角色/项目）

### 3.2 侧栏项目行 `+` 按钮（草稿快捷入口）

- **触发**：侧栏项目分组行末 `+` 按钮
- **行为**：`store.dispatch(setDraftProjectId(projectForRow.id))`
- **效果**：立即进入草稿模式，编辑区出现，placeholder 显示"发送首条消息以创建会话（将归属到「项目名」项目）"
- **代码**：`SessionSidebar.tsx:211`

### 3.3 欢迎页角色快捷入口

- **触发**：无会话时欢迎页（welcome area）的角色按钮
- **行为**：
  - 有活跃项目 → 存 refs + `setDraftProjectId(activeProjectId)` 进草稿
  - 无活跃项目 → 打开创建模态框（角色已预选中）
- **代码**：`SessionPanel/index.tsx:2108-2117`

---

## 四、草稿会话流程（v1.0.29-pi）

### 4.1 草稿状态

```typescript
// Redux state.session.draftProjectId
// null → 无草稿；非 null → 正在草稿模式，项目 ID = draftProjectId
```

### 4.2 进入草稿

1. `store.dispatch(setDraftProjectId(projectId))`——设置草稿项目
2. UI 立即切换：欢迎页 → 编辑区
3. 侧栏项目分组下出现"新会话草稿"标签
4. 输入框 placeholder 显示"发送首条消息以创建会话..."
5. 角色选择 chip 出现（chip 中可选员工角色）
6. `draftCharacterRef.current` 和 `draftTitleRef.current` 存储用户预设的角色/标题

### 4.3 退出草稿（无操作）

- 关闭弹窗（点击取消）：草稿状态保持不变
- 切换到另一个项目 `+`：`draftProjectId` 被新值覆盖
- 切换到已有会话：`activeSessionId` 被设置，聚焦已有会话

### 4.4 发送首条消息 → Materialize

`handleSendMessage`（L1112-1154）检测草稿模式：

```
if (!sessionId && draftProjectId) {
  1. 确定标题：
     draftTitleRef.current || messageInput 首行(30字) || '新会话'
  2. 确定角色：
     draftCharacterRef.current || boundAgentIds[0]
  3. dispatch(createSession({
       title,
       characterId: primaryEmployeeId,
       projectId: draftProjectId,
       ...
     }))
  4. sessionId = newSession.id
  5. dispatch(updateSessionProjectId(...))  // 持久化项目关联
  6. dispatch(clearDraftProjectId())         // 清除草稿
  7. 清除 refs
}
```

materialize 后：
- 侧栏草稿标签消失 → 显示为正常会话
- 首次消息写入 JSONL，之后可继续对话

---

## 五、消息持久化

### 5.1 存储位置

```
~/.clawdao/sessions/<uuid>.jsonl
```

- key = `crypto.randomUUID()`（FE 裸 UUID）
- 列表时 sidecar 加 `clawdao:` 前缀作为 session id
- JSONL 文件通过 Pi SDK `SessionManager` 读写

### 5.2 消息写入流程

```
用户输入 → dispatch(addMessage)       // Redux state（即时 UI）
         → dispatch(persistMessage)   // POST /api/sessions/:key/messages
                                      // → sidecar → SessionManager.appendMessage()
                                      // → 「~/.clawdao/sessions/<uuid>.jsonl」

AI 回复 → dispatch(updateMessage)      // Redux state（流式内容）
        → dispatch(persistMessage)     // POST 最终内容到 JSONL
```

### 5.3 占位符消息策略（v1.0.29-pi 修复）

- AI 回复期间，先 `dispatch(addMessage)` 创建"角色名 正在思考…"占位符到 Redux state
- **不持久化占位符到 JSONL**（之前错误地写入了，导致 reload 后显示"正在思考…"）
- AI 回复完成后，`dispatch(updateMessage)` 更新 Redux，再 `dispatch(persistMessage)` 写最终内容到 JSONL

### 5.4 消息加载

```
loadSessions thunk:
  GET /api/sessions → 获取 session 列表（包括 key/name/created）
  for each session:
    GET /api/sessions/:key/entries → 获取全部 entries
    hydrateSession() → bucketEntries() 分类：
      - type: 'message' → ChatMessage
      - type: 'compaction' / 'label' / 'model_change' 等 → meta
    session.projectId ← Tauri Store 'sessionProjects' 映射
```

### 5.5 JSONL Entry 格式

```json
{"type": "session", "version": 3, "id": "<uuid>", "timestamp": "…", "cwd": "clawdao-ui:<uuid>"}
{"type": "message", "id": "<sdk-id>", "parentId": null, "timestamp": "…", "message": {"role": "user", "content": "…"}}
{"type": "message", "id": "<sdk-id>", "parentId": null, "timestamp": "…", "message": {"role": "assistant", "content": "…", "details": {"agentId": "…", "agentName": "…"}}}
```

注意：Pi SDK 为每条 entry 生成自己的 `id`，与 FE 侧的消息 ID 不同。FE 的 `message.id` 仅在 Redux state 中有意义。

---

## 六、项目关联

### 6.1 关联持久化路径

```
session.projectId (Redux)
    ↓ resolve to path
sessionProjectStore.persistSessionProject(sessionId, projectPath)
    ↓ Tauri Store 'settings.json' key='sessionProjects'
    store.set('sessionProjects', { [sessionId]: projectPath })
```

### 6.2 加载时恢复

```
loadSessions thunk:
  loadSessionProjects() → { [sessionId]: projectPath }
  for each session:
    pathToProjectId.get(projectPath) → projectId
    session.projectId = projectId
```

### 6.3 关键改进（v1.0.29-pi plan 23 stage 0）

- 之前 `session.projectId` 只存在于 Redux，reload 后丢失 → 会话全部掉到"任务"组
- 现在通过 `updateSessionProjectId` thunk 持久化到 Tauri Store
- `loadSessions` 启动时从 Tauri Store 恢复
- 同时兼容 `clawdao:<uuid>` 和裸 UUID 两种 key

### 6.4 侧栏分组

侧栏使用 `useSessionMeta.ts` 中从 Redux sessions 推导的 `projects: Record<sessionId, projectPath>` 映射：

```
for (session of sessions):
  if session.projectId:
    project = allProjects.find(p.id == session.projectId)
    projects[session.id] = project.path
```

侧栏渲染：
- **项目**（带 projectId 且有对应项目存在）
- **任务**（无 projectId）
- **置顶**（用户手动置顶的会话）

---

## 七、CWD 解析（工作目录）

**位置**：`services/project/resolveSessionCwd.ts`

**优先级**（v1.0.29-pi plan 23 stage 5+）：

| 优先级 | 来源 | 说明 |
|--------|------|------|
| ① | `opts.sessionCwd` | useSessionMeta 的 projects 映射 |
| ② | `opts.sessionId` → Redux 直读 session.projectId | 捕获刚 materialize 的会话 |
| ③ | `opts.projectId`（如 draftProjectId） | 草稿模式的显式项目 |
| ④ | `state.project.activeProjectId` | 全局活跃项目 |
| ⑤ | `getDefaultWorkspace()` | workspace fallback |

**调用点**：
- `SessionPanel/index.tsx:907`：`chatWithCharacter` → `resolveSessionCwd({ sessionCwd, sessionId, projectId })`
- `ceo-chat-service.ts:921`：CEO Chat → `resolveSessionCwd()`（无参，走④→⑤）

---

## 八、CEO Chat 会话

### 8.1 不同之处

| 特性 | SessionPanel | CEO Chat |
|------|-------------|----------|
| Redux slice | `sessionSlice` | `ceoChat.slice` |
| 组件 | `SessionPanel/index.tsx` | `stage/components/ceo-chat.tsx` |
| 项目绑定 | 支持 | 不支持（使用全局 activeProjectId） |
| 多 Agent | 支持 | 单 Agent（CEO） |
| 对话管理 | 多会话、侧栏 | 单对话流 |
| 消息持久化 | JSONL via sidecar | 同一套 JSONL |
| CWD 解析 | session-bound | 全局 activeProjectId |

### 8.2 CEO Chat 消息处理

CEO Chat 也使用 Pi gateway `createCeoSessionViaGateway(...)`，但通过 `ceoChat.slice` 管理状态。CWD 通过 `resolveSessionCwd()`（无参）获取全局活跃项目路径。

CEO Chat 的 `ceoChat.slice` 中有自己的消息列表、思考块、工具调用等状态，不与 `sessionSlice` 共享。

---

## 九、关键文件索引

| 文件 | 职责 |
|------|------|
| `store/sessionSlice.ts` | Session Redux slice（所有 actions + thunks + reducers） |
| `components/SessionPanel/index.tsx` | 会话面板主组件（2402 行） |
| `components/SessionPanel/SessionSidebar.tsx` | 侧栏（项目分组 + 草稿标签 + 会话列表） |
| `components/SessionPanel/useSessionMeta.ts` | 会话元数据 hook（projects 映射 + 置顶 + 分配项目） |
| `components/SessionPanel/derive.ts` | 纯函数：会话显示名 + 项目副标题 |
| `components/SessionPanel/ProjectChip.tsx` | 草稿角色选择 chip |
| `services/project/resolveSessionCwd.ts` | CWD 解析（5 级优先级） |
| `services/session/sessionProjectStore.ts` | Tauri Store `sessionProjects` 读写 |
| `services/chat/hydrateFromSidecar.ts` | JSONL entries 分类 → ChatMessage 转换 |
| `services/http/gatewayService.ts` | Sidecar API 调用（listSessions, appendSessionMessage 等） |
| `store/slices/ceoChat.slice.ts` | CEO Chat Redux slice |
| `stage/services/ceo-chat-service.ts` | CEO Chat 服务层 |
| `store/slices/chatSession.slice.ts` | 统一 ChatSession slice（feature flag 阶段） |
| `.../agent-server/src/pi-runtime.ts` | Sidecar 运行时（session CRUD + JSONL 操作） |
| `.../agent-server/src/launcher.ts` | HTTP 路由（Hono，代理到 pi-runtime） |
| `hooks/useSessionShortcuts.ts` | 键盘快捷键（Ctrl+N / Ctrl+R / Ctrl+D） |

---

## 十、数据流全景

```
用户输入
  │
  ├─→ handleSendMessage()
  │     ├─→ dispatch(createSession(...))  [草稿 materialize 时]
  │     ├─→ dispatch(updateSessionProjectId(...))  [持久化项目关联]
  │     ├─→ dispatch(clearDraftProjectId())  [清除草稿]
  │     │
  │     ├─→ chatWithCharacter()               [Pi gateway 路径]
  │     │     ├─→ resolveSessionCwd({...})    [解析 CWD]
  │     │     ├─→ createEmployeeSessionViaGateway()
  │     │     ├─→ dispatch(addMessage) + dispatch(persistMessage)  [占位符]
  │     │     ├─→ piSession.prompt(message)   [LLM 调用]
  │     │     ├─→ dispatch(updateMessage) + dispatch(persistMessage)  [最终内容]
  │     │     └─→ releaseChatHandle()
  │     │
  │     └─→ sendMessagesViaBus()              [Module Bus 路径]
  │           ├─→ dispatch(addMessage) + dispatch(persistMessage)  [占位符]
  │           ├─→ agentRouter events → updateMessage + persistMessage
  │           └─→ 错误时 updateMessage + persistMessage
  │
  └─→ persistMessage → POST /api/sessions/:key/messages
        → sidecar appendSessionMessage()
        → SessionManager.appendMessage() → ~/.clawdao/sessions/<uuid>.jsonl

启动/Reload
  │
  └─→ dispatch(loadSessions)
        ├─→ GET /api/sessions → session 列表
        ├─→ loadSessionProjects() → Tauri Store 项目映射
        ├─→ for each: GET /api/sessions/:key/entries
        ├─→ bucketEntries() → messages + meta
        └─→ 恢复 session.projectId → 推入 Redux
```

---

## 十一、常见问题排查

### Q1: Reload 后会话不见了？
- 检查 `~/.clawdao/sessions/` 下 JSONL 文件是否存在、有内容
- 检查 DevTools Network → `GET /api/sessions` 返回含 `clawdao:<uuid>` key
- 检查 `listAllSessionsFromDisk` 是否正确调用了 `SessionManager.list(cwd, sessionDir)`

### Q2: 回复内容显示"正在思考…"？
- 原因：占位符被持久化到 JSONL，但最终内容未持久化（v1.0.29-pi 前 bug）
- 验证：`cat ~/.clawdao/sessions/<uuid>.jsonl` 看是否有两条 message entry
- 修复确认：`SessionPanel/index.tsx` 中占位符不写 JSONL，AI 完成时 `persistMessage`

### Q3: 会话掉到"任务"组？
- 原因：`session.projectId` 未持久化到 Tauri Store
- 检查 Tauri Store `settings.json` key=`sessionProjects`
- 检查 `updateSessionProjectId` thunk 是否被调用
- 检查 `loadSessions` 中 Tauri Store 映射读取逻辑

### Q4: 工具返回了错误的目录？
- 原因：`resolveSessionCwd` 落到了 workspace fallback
- 检查 CWD 优先级：检查 `sessionMeta.projects[sessionId]` → `session.projectId` → `draftProjectId` → `activeProjectId`
- 草稿首条消息最常见：`sessionMeta.projects[sessionId]` 在 materialize 后尚未被 React hook 重算

---

## 十二、开发注意事项

1. **不要直接改 `vendors/` 下的 dist 文件**——改 `src/` 后用 `bun build` 重新生成
2. **不要绕过 `updateSessionProjectId` thunk 直接设 `session.projectId`**——thunk 负责双写 Redux + Tauri Store
3. **占位符消息不要 `persistMessage`**——只写到 Redux state，AI 完成后再持久化最终内容
4. **草稿模式下 `if (!activeSessionId && !draftProjectId) return;`** 会阻止发送——需要同时允许 `draftCharacterRef.current`
5. **Sidecar 不需要 rebuild** 如果只改 FE（`SessionPanel/index.tsx`），需要 rebuild 当改 `pi-runtime.ts` 或 `launcher.ts`
6. **CEO Chat 和 SessionPanel 的 CWD 解析不同**——CEO 用无参 `resolveSessionCwd()`，SessionPanel 传 `sessionId + projectId`
