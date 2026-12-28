# SessionEngine — 会话线程模型 (v1.0.26)

## 架构

```
ThreadManager
  ├── 管理所有 SessionEngine 生命周期
  ├── 控制并行数量上限（默认 4）
  └── 提供全局暂停/恢复

SessionEngine (×N，可并行)
  ├── 独立状态机: idle → sending → streaming → idle / error
  ├── 不依赖 Redux（通过 onEvent 回调通信）
  └── 支持 pause/resume/abort

UI Layer (React)
  └── 订阅 EngineEvent 做渲染
```

## 文件

| 文件 | 职责 |
|------|------|
| `types.ts` | EngineStatus / EngineEvent / SessionEngineConfig |
| `engine.ts` | SessionEngine 类 — 状态机 + 消息处理 |
| `manager.ts` | ThreadManager — 生命周期 + 并发控制 |
| `__tests__/engine.test.ts` | 19 个测试覆盖所有状态转换 |

## 使用

```typescript
const engine = new SessionEngine(
  { sessionId: 's1', agentIds: ['agent-1'], onEvent: (e) => console.log(e) },
  async (sessionId, text, onEvent, signal) => {
    // 调用 Agent SDK...
  }
);

engine.start();
await engine.sendMessage('Hello');
engine.stop();
```

## 集成计划

1. ThreadManager 全局单例 — 在 AppEvents 初始化
2. SessionPanel 通过 onEvent 订阅引擎事件
3. processUserInput.ts 作为引擎的默认 sendMessageFn
