# Adapter Development Guide

This guide explains how to build a new agent adapter for ClawDao using the `AdapterContract` interface and compliance test framework.

## Table of Contents

1. [Overview](#overview)
2. [Contract Rules (MUST)](#contract-rules-must)
3. [Best Practices (SHOULD)](#best-practices-should)
4. [Anti-Patterns (MUST NOT)](#anti-patterns-must-not)
5. [Two-Path Decision Guide](#two-path-decision-guide)
6. [Testing Guide](#testing-guide)
7. [Step-by-Step: Adding a New Adapter](#step-by-step-adding-a-new-adapter)

---

## Overview

Every agent adapter extends `BaseAgentAdapter` and implements `AdapterContract`. The contract defines:

- **Six required methods:** `detect`, `install`, `start`, `stop`, `execute`, `subscribe`
- **One protected method:** `onInputText` (bus message handler)
- **Bus integration:** Registration and cleanup lifecycle
- **Error contract:** Typed error codes + user-facing messages

### File Structure

```
src/services/adapters/
├── base.ts                    # BaseAgentAdapter (abstract class)
├── adapter-template.ts        # Copy this to start
├── my-adapter.ts              # Your adapter
├── __tests__/
│   ├── adapter-contract-testkit.ts   # Shared test utilities
│   ├── adapter-contract-testkit.test.ts
│   └── my-adapter.test.ts      # Your compliance tests
```

---

## Contract Rules (MUST)

### 1. Method Signatures and Return Types

| Method | Signature | Return |
|--------|-----------|--------|
| `detect` | `(): Promise<boolean>` | `true` if agent is available |
| `install` | `(): Promise<{ success: boolean; output: string }>` | Install result |
| `start` | `(config: Record<string, unknown>): Promise<AgentInstance>` | Running instance |
| `stop` | `(instanceId: string): Promise<void>` | Cleanup complete |
| `execute` | `(instanceId: string, task: Task): Promise<TaskResult>` | Task result |
| `subscribe` | `(instanceId: string, callback: EventCallback): Unsubscribe` | Unsubscribe fn |
| `onInputText` | `protected (instanceId: string, text: string, sessionId?: string, skipBus?: boolean, history?: ...): Promise<string>` | Response text |

### 2. `detect()` — Availability Check

```typescript
async detect(): Promise<boolean> {
  try {
    return await invoke<boolean>('detect_agent', { command: 'my-agent' });
  } catch {
    return false; // NEVER throw
  }
}
```

- **Must never throw.** Return `false` on any error.
- For CLI-based agents: check `detect_agent` or `execute_agent_command --version`.
- For config-based agents (e.g., MCP): check if config is present.

### 3. `install()` — Setup

```typescript
async install(): Promise<{ success: boolean; output: string }> {
  // For auto-install: return { success: true, output: '...' }
  // For manual-install: return { success: false, output: 'instructions' }
}
```

- Return `{ success: true }` on successful install.
- If the agent requires manual download, return `{ success: false, output: "..." }` with instructions.
- Do NOT throw — return error result instead.

### 4. `start()` — Launch

```typescript
async start(config: Record<string, unknown>): Promise<AgentInstance> {
  const id = config.id as string;
  // ... spawn process or connect ...

  const instance: AgentInstance = {
    id,
    agentType: this.type,
    status: 'running',
    port: 1234,
    config: { ...config },
  };
  this.instances.set(id, instance);

  // Register with bus (graceful on failure)
  try {
    await this.registerWithBus(id, `${this.type}-${id}`, [...], 18790);
    this.registerBusConsumer(id, 'input:text', 'consumer');
  } catch (e) {
    console.warn(`[${this.type}] Bus registration failed:`, e);
  }

  return instance;
}
```

- **Must** store instance in `this.instances` map.
- **Should** register with Module Bus (graceful degradation on failure — adapter still works without bus).
- **Must not** throw for bus registration failure.
- **Should** be idempotent: if already running, return existing instance.
- On error: throw `Error` with user-facing message.

### 5. `stop()` — Cleanup

```typescript
async stop(instanceId: string): Promise<void> {
  // 1. Unregister from bus (sends de-announce, closes WS, stops heartbeat)
  this.unregisterFromBus(instanceId);

  // 2. Kill process / close connections
  await invoke('kill_agent', { id: instanceId });

  // 3. Clean up adapter-specific resources
  const instance = this.instances.get(instanceId);
  if (instance) instance.status = 'stopped';
}
```

- **Must** call `unregisterFromBus()` to properly de-announce from Module Bus.
- **Must** close all resources: WebSocket, EventSource, child processes, timers.
- **Must** be idempotent — safe to call on non-existent instance IDs.
- **Must not** throw.

### 6. `execute()` — Task Execution

```typescript
async execute(instanceId: string, task: Task): Promise<TaskResult> {
  const message = extractTaskMessage(task);
  if (!message) {
    return {
      taskId: task.id,
      success: false,
      error: 'Task message is empty',
    };
  }

  try {
    const result = await this.callAgent(message);
    return { taskId: task.id, success: true, data: { text: result } };
  } catch (e) {
    return {
      taskId: task.id,
      success: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
```

- **Must never throw** — return `TaskResult` with `error` string instead.
- **Should** use `extractTaskMessage(task)` to get the text from the task payload.
- **Should** include `AppError.code` in `data.code` for programmatic consumers.

### 7. Error Format

```typescript
import { ERRORS } from '@clawdao/shared-types';
// ERRORS contains: ADAPTER_NOT_DETECTED, ADAPTER_INSTALL_FAILED,
// ADAPTER_CONFIG_ERROR, ADAPTER_START_FAILED, ADAPTER_EXECUTION_ERROR,
// ADAPTER_BUS_REGISTRATION_FAILED, ADAPTER_TIMEOUT, ADAPTER_INSTANCE_NOT_FOUND
```

- User-facing errors: use Chinese with `❌` prefix (e.g., `❌ OpenCode 未安装。`).
- Programmatic errors: include `AppError.code` in `TaskResult.data.code`.
- `execute()` returns errors in `TaskResult.error` (string), codes in `TaskResult.data`.

---

## Best Practices (SHOULD)

### History Injection Pattern

When the agent supports conversation context, inject history into the message:

```typescript
let message = text;
if (history && history.length > 0) {
  const contextLines = history
    .map((h) => {
      const name = h.agentName || (h.role === 'user' ? 'User' : 'Assistant');
      return `${name}: ${h.content}`;
    })
    .join('\n');
  message = `[Conversation Context]\n${contextLines}\n\n[Current Task]\n${text}`;
}
```

### Error Message Format

| Audience | Format | Example |
|----------|--------|---------|
| User (UI) | Chinese with `❌` prefix | `❌ OpenCode 未安装。请运行 brew install opencode` |
| Programmatic | `AppError.code` in `data.code` | `{ code: 'ADAPTER_NOT_DETECTED', retryable: false }` |
| Console debug | English `[AdapterName]` prefix | `[MyAdapter] Starting with config: ...` |

### Bus Registration as Graceful Degradation

```typescript
try {
  await this.registerWithBus(id, `${this.type}-${id}`, [...], 18790);
  this.registerBusConsumer(id, 'input:text', 'consumer');
} catch (e) {
  console.warn(`[${this.type}] Bus registration failed — agent still works via direct execution:`, e);
  // Optionally: instance.status = 'error';
}
```

Bus registration is additive — the adapter functions without it.

### Idempotent start()

Check if already running before spawning:

```typescript
const existing = this.instances.get(id);
if (existing && existing.status === 'running') return existing;
```

---

## Anti-Patterns (MUST NOT)

### 1. Leaving Bus Connections Open on Stop

```typescript
// ❌ WRONG: bus connection leaks
async stop(instanceId: string): Promise<void> {
  // forgot to call unregisterFromBus!
}

// ✅ CORRECT: always unregister first
async stop(instanceId: string): Promise<void> {
  this.unregisterFromBus(instanceId); // sends de-announce + closes WS + stops heartbeat
  // ... other cleanup ...
}
```

### 2. Throwing Instead of Returning Error TaskResult

```typescript
// ❌ WRONG: execute throws
async execute(id: string, task: Task): Promise<TaskResult> {
  const result = await this.riskyCall(); // may throw
  return { taskId: task.id, success: true, data: result };
}

// ✅ CORRECT: execute catches and returns error
async execute(id: string, task: Task): Promise<TaskResult> {
  try {
    const result = await this.riskyCall();
    return { taskId: task.id, success: true, data: result };
  } catch (e) {
    return { taskId: task.id, success: false, error: String(e) };
  }
}
```

### 3. String-Matching Error Detection in `execute()`

```typescript
// ❌ WRONG: fragile string matching
const isError = responseText.startsWith('Error:') || responseText.startsWith('❌ ');

// ✅ CORRECT: use typed error codes
return {
  taskId: task.id,
  success: false,
  error: responseText,
  data: { code: ERRORS.ADAPTER_EXECUTION_ERROR.code },
};
```

### 4. Blocking Startup on Bus Registration Failure

```typescript
// ❌ WRONG: bus failure prevents adapter from starting
await this.registerWithBus(id, `${this.type}-${id}`, [...]);
// If registerWithBus throws, start() fails entirely

// ✅ CORRECT: bus failure is logged, adapter still starts
try {
  await this.registerWithBus(id, `${this.type}-${id}`, [...]);
} catch (e) {
  console.warn(`[${this.type}] Bus registration failed:`, e);
}
```

---

## Two-Path Decision Guide

ClawDao agents have two execution paths. Choose based on how your agent receives messages.

| | `execute()` | `onInputText()` |
|---|---|---|
| **When used** | CEO task queue (scheduled tasks) | Module Bus (real-time chat) |
| **Input** | `Task` object with `id`, `type`, `payload` | Raw `string` text |
| **Output** | `TaskResult` with `taskId`, `success`, `error`, `data` | Response `string` |
| **Error handling** | Return error in `TaskResult` | Return error string (bus gets error event) |
| **History** | Access via `task.payload.history` | 5th parameter |

### Decision Flow

```
Is the message from the CEO Scheduler?
  → YES → Use execute() path
  → NO → Is the message from Module Bus?
    → YES → Use onInputText() path (handleBusMessage routes it)
    → NO → Use onInputText() with skipBus=true
```

### Simple Approach: Delegate

Most adapters can delegate `execute()` to `onInputText()`:

```typescript
async execute(instanceId: string, task: Task): Promise<TaskResult> {
  const message = extractTaskMessage(task);
  if (!message) return { taskId: task.id, success: false, error: '...' };

  const payload = task.payload as Record<string, unknown>;
  const history = payload.history as Array<...> | undefined;
  const responseText = await this.onInputText(instanceId, message, task.id, true, history);

  return {
    taskId: task.id,
    success: true,
    data: { text: responseText },
  };
}
```

---

## Testing Guide

### 1. Compliance Tests

Use the compliance test kit to verify your adapter meets the contract:

```typescript
// src/services/adapters/__tests__/my-adapter.test.ts
import { describe, vi } from 'vitest';
import { createAdapterContractSuite, mockInvokeResponses } from './adapter-contract-testkit';
import { MyAdapter } from '../my-adapter';

// Mock Tauri invoke
vi.mock('../../tauri', () => ({
  invoke: vi.fn((cmd: string) => {
    const responses = mockInvokeResponses({ detect_agent: true });
    return Promise.resolve(responses[cmd as keyof typeof responses]);
  }),
}));

describe('MyAdapter', () => {
  createAdapterContractSuite('my-adapter', () => ({
    adapter: new MyAdapter(),
  }));

  // Add adapter-specific tests below
});
```

### 2. Mock Helpers

| Helper | Purpose |
|--------|---------|
| `mockInvokeResponses(overrides?)` | Creates mock Tauri invoke response map |
| `mockWebSocket()` | Stubs `globalThis.WebSocket` with mock |
| `mockEventSource()` | Stubs `globalThis.EventSource` with mock |
| `restoreMocks()` | Restores all stubbed globals |

### 3. Adapter-Specific Tests

Add tests for unique behavior beyond the compliance suite:

```typescript
describe('MyAdapter - specific behavior', () => {
  it('handles custom config format', async () => {
    const adapter = new MyAdapter();
    const instance = await adapter.start({ id: 'test', customField: 'value' });
    expect(instance.config).toHaveProperty('customField');
  });
});
```

### 4. Running Tests

```bash
# Run all adapter tests
cd apps/desktop && npx vitest run src/services/adapters/

# Run a specific test file
cd apps/desktop && npx vitest run src/services/adapters/__tests__/my-adapter.test.ts
```

---

## Step-by-Step: Adding a New Adapter

1. **Copy the template:**
   ```bash
   cp packages/web/src/services/adapters/adapter-template.ts packages/web/src/services/adapters/my-adapter.ts
   ```

2. **Fill in the identity:** Set `type`, `config.id`, `config.name`, `config.displayName`.

3. **Implement `detect()`:** Check if the agent is available on the system.

4. **Implement `install()`:** Install the agent (or return instructions for manual install).

5. **Implement `start()`:** Spawn the process, register with bus.

6. **Implement `stop()`:** Clean up all resources, unregister from bus.

7. **Implement `onInputText()`:** Handle incoming messages.

8. **Implement `execute()`:** Handle CEO task queue messages (can delegate to `onInputText()`).

9. **Register in AgentRuntime:**
   ```typescript
   // In agentRuntime.ts
   import { myAdapter } from './adapters/my-adapter';
   const adapters = [opencodeAdapter, openclawAdapter, mcpAdapter, myAdapter];
   ```

10. **Write compliance tests:**
    ```typescript
    // __tests__/my-adapter.test.ts
    createAdapterContractSuite('my-adapter', () => ({ adapter: new MyAdapter() }));
    ```

11. **Run the tests:**
    ```bash
    npx vitest run src/services/adapters/__tests__/my-adapter.test.ts
    ```
