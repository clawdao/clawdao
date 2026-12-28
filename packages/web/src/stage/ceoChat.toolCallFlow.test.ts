/**
 * ceoChat.toolCallFlow.test.ts — v1.0.27 v7.9.2 排查
 *
 * 用户反馈（16:27 截屏）："扫描项目"等真触发 tool_call 的 prompt 在
 * 当前 v1.0.27 CEO chat 看不到执行步骤。v1.0.26 打包版本能看到。
 *
 * 排查链：
 *   Pi runtime SSE (tool_event) → agent-server onmessage → subscribers
 *   → ceo-chat-service:1004 context.onExecEvent → useCeoChat:151
 *   → dispatch pushToolCall → ceoChat.slice.msg.toolCalls
 *   → ChatBubble 渲染 ExecBlocksPanel
 *
 * v1.0.27 改坏点 (commit v7.6 phase 1)：agent-server.ts 的 onmessage 把
 * `tool_call + bash` 走 safetyInterceptor.checkBash async 路径，
 * subscribers 调只在 .then / .catch 内部。
 *
 * 模拟整个 SSE 事件流，跑 ceoChat.slice 端到端：模拟 agent-server
 * 收到 tool_call event 传给 subscriber → 验证 msg.toolCalls 写入。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import ceoChatReducer, {
  pushToolCall,
  pushToolResult,
  addUserMessage,
  addCeoMessage,
} from '../store/slices/ceoChat.slice';
import { CEO_SESSION_KEY } from '../services/pi/ceoSessionKey';

function makeStore() {
  return configureStore({ reducer: { ceoChat: ceoChatReducer } });
}

function setupPendingMessage(store: ReturnType<typeof makeStore>) {
  // 用 unique content 避免 addUserMessage + addCeoMessage 1s 内 dedupe
  // 先 sleep 1.1s 让 initial state 清空窗口
  // OR 用 unique content
  const uniqueId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  store.dispatch(addUserMessage(`test-${uniqueId}`, []));
  store.dispatch(addCeoMessage(`test-${uniqueId}`, undefined, uniqueId));
  return uniqueId;
}

describe('ceoChat slice — v7.9.2 工具调用 flow 端到端', () => {
  it('pushToolCall 写入 msg.toolCalls（结构化 path）', () => {
    const store = makeStore();
    const id = setupPendingMessage(store);
    store.dispatch(pushToolCall({
      id,
      name: 'bash',
      args: { command: 'ls -la /Users/devuser/Documents' },
      argsPreview: 'ls -la /Users/devuser/Documents',
    }));
    const state = store.getState();
    const msg = state.ceoChat.messages.find((m: any) => m.id === id);
    expect(msg?.toolCalls).toBeDefined();
    expect(msg?.toolCalls?.length).toBe(1);
    expect(msg?.toolCalls?.[0]?.name).toBe('bash');
    expect(msg?.toolCalls?.[0]?.argsPreview).toBe('ls -la /Users/devuser/Documents');
  });

  it('pushToolResult 写入 msg.toolResults 配对最近的 tool_call', () => {
    const store = makeStore();
    const id = setupPendingMessage(store);
    store.dispatch(pushToolCall({ id, name: 'bash', args: { command: 'ls' }, argsPreview: 'ls' }));
    store.dispatch(pushToolResult({ id, name: 'bash', content: 'file1.txt\nfile2.txt', isError: false }));
    const state = store.getState();
    const msg = state.ceoChat.messages.find((m: any) => m.id === id);
    expect(msg?.toolResults?.length).toBe(1);
    expect(msg?.toolResults?.[0]?.content).toBe('file1.txt\nfile2.txt');
    expect(msg?.toolCalls?.[0]?.status).toBe('done');
    expect(msg?.toolCalls?.[0]?.finishedAt).toBeDefined();
  });

  it('agent-server safetyInterceptor path: bash tool_call async 路径——模拟 100% 链路', async () => {
    // 模拟 agent-server.ts 的 onmessage 完整行为
    // 步骤 1: CEO LLM 调 bash → Pi runtime emit tool_event SSE
    // 步骤 2: agent-server onmessage 收到 data.type === 'tool_call', data.payload.toolName === 'bash'
    // 步骤 3: 走 safetyInterceptor.checkBash async 路径
    // 步骤 4: .then 内部 listener(data) → ceo-chat-service onExecEvent
    // 步骤 5: useCeoChat onExecEvent → dispatch pushToolCall

    const store = makeStore();
    const id = setupPendingMessage(store);

    // 模拟 safetyInterceptor（review 模式下 ls 是 allow）
    const safetyInterceptor = {
      checkBash: async (_cmd: string) => {
        return { allowed: true, decision: 'allow' as const, reason: undefined };
      },
    };

    // 模拟 agent-server subscribers
    const subscribers: Array<(data: any) => void> = [];
    function simulateOnmessage(data: any) {
      if (data.type === 'connected') return;
      if (data.type === 'tool_call' && data.payload?.toolName === 'bash') {
        const cmd = data.payload?.input?.command ?? '';
        // 模拟 v1.0.27 safetyInterceptor async path
        void safetyInterceptor.checkBash(cmd, undefined).then((verdict) => {
          (data.payload as any)._safety = {
            decision: verdict.decision,
            allowed: verdict.allowed,
            reason: verdict.reason,
          };
          for (const listener of subscribers) listener(data);
        });
        return;
      }
      for (const listener of subscribers) listener(data);
    }

    // 模拟 ceo-chat-service:1004 + useCeoChat:151 onExecEvent
    subscribers.push((data) => {
      if (data.type === 'tool_call' && data.payload?.toolName === 'bash') {
        const args = data.payload?.input?.args;
        store.dispatch(pushToolCall({
          id,
          name: data.payload.toolName,
          args,
          argsPreview: args ? JSON.stringify(args) : undefined,
        }));
      }
    });

    // 模拟 Pi runtime emit 一个 tool_call bash event
    simulateOnmessage({
      type: 'tool_call',
      payload: {
        toolName: 'bash',
        input: { command: 'ls -la /Users/devuser/Documents', args: { command: 'ls -la /Users/devuser/Documents' } },
      },
    });

    // 等 safetyInterceptor.checkBash resolve
    await new Promise((r) => setTimeout(r, 20));

    // 验证：msg.toolCalls 应该有 1 个 entry
    const msg = store.getState().ceoChat.messages.find((m: any) => m.id === id);
    expect(msg?.toolCalls?.length).toBe(1);
    expect(msg?.toolCalls?.[0]?.name).toBe('bash');
  });

  it('bash 走 prompt path（pending）—— v1.0.27 bug：subscriber 永远不通知（直到审批通过）', async () => {
    // 关键场景：CEO LLM 调 "rm -rf" / "sudo" 等 prompt 级 bash
    // safetyInterceptor.checkBash 永远 pending 等用户审批
    // → .then 永远不调 → subscriber 永远不通知 → pushToolCall 永远不写
    // → ChatBubble 看不到 tool_call 渲染
    const store = makeStore();
    const id = setupPendingMessage(store);

    // safetyInterceptor pending: 模拟 prompt 决策永远不 resolve
    let pendingResolve: ((v: any) => void) | null = null;
    const safetyInterceptor = {
      checkBash: (_cmd: string) =>
        new Promise<any>((resolve) => {
          pendingResolve = resolve;
        }),
    };

    const subscribers: Array<(data: any) => void> = [];
    function simulateOnmessage(data: any) {
      if (data.type === 'tool_call' && data.payload?.toolName === 'bash') {
        const cmd = data.payload?.input?.command ?? '';
        void safetyInterceptor.checkBash(cmd, undefined).then((verdict) => {
          for (const listener of subscribers) listener(data);
        });
        return;
      }
      for (const listener of subscribers) listener(data);
    }

    subscribers.push((data) => {
      if (data.type === 'tool_call') {
        const args = data.payload?.input?.args ?? data.payload?.input;
        store.dispatch(pushToolCall({
          id,
          name: data.payload?.toolName ?? 'bash',
          args,
          argsPreview: args ? JSON.stringify(args) : undefined,
        }));
      }
    });

    // 模拟一个会触发 prompt 的 bash（"rm -rf /tmp/foo" 匹配 rm-rf rule）
    simulateOnmessage({
      type: 'tool_call',
      payload: {
        toolName: 'bash',
        input: { command: 'rm -rf /tmp/foo', args: { command: 'rm -rf /tmp/foo' } },
      },
    });

    // 50ms 后：safetyInterceptor pending → subscriber 永远没调 → pushToolCall 永远没 dispatch
    await new Promise((r) => setTimeout(r, 50));
    const msg = store.getState().ceoChat.messages.find((m: any) => m.id === id);
    // ❌ v1.0.27 bug 真实存在：toolCalls 字段根本没初始化（pushToolCall 没 dispatch）
    // 期望（修法）：v7.9.3 把 listener 同步调（不等 checkBash）→ toolCalls 数组被初始化
    expect(msg?.toolCalls).toBeUndefined(); // ← 当前 bug：永远 undefined

    // 用户点审批 → safetyInterceptor resolve → .then 触发 → listener 调
    pendingResolve?.({ allowed: true, decision: 'allow' });
    await new Promise((r) => setTimeout(r, 10));
    const msg2 = store.getState().ceoChat.messages.find((m: any) => m.id === id);
    expect(msg2?.toolCalls?.length).toBe(1); // 审批通过后 tool_call 终于写入
  });

  it('v7.9.2 修法: listener 同步调, bash tool_call 立即写入', async () => {
    // 修后的 agent-server.ts onmessage path：listener(data) 同步调，safetyInterceptor
    // async 评估后 mutate data.payload._safety。这样 bash tool_call 不管 policy
    // verdict 是 allow / prompt / forbidden 都能立即传 subscribers → ChatBubble 渲染。
    const store = makeStore();
    const id = setupPendingMessage(store);

    // safetyInterceptor pending（模拟 prompt 永远等用户）
    let pendingResolve: ((v: any) => void) | null = null;
    const safetyInterceptor = {
      checkBash: (_cmd: string) =>
        new Promise<any>((resolve) => {
          pendingResolve = resolve;
        }),
    };

    const subscribers: Array<(data: any) => void> = [];
    function simulateOnmessageV792(data: any) {
      if (data.type === 'tool_call' && data.payload?.toolName === 'bash') {
        const cmd = data.payload?.input?.command ?? '';
        const sessionId = data.payload?.sessionId;
        // v7.9.2 修法：listener 同步调
        for (const listener of subscribers) listener(data);
        // safetyInterceptor 仍然 async 跑（不阻塞 listener）
        void safetyInterceptor.checkBash(cmd, sessionId)
          .then((verdict) => {
            (data.payload as any)._safety = {
              decision: verdict.decision,
              allowed: verdict.allowed,
              reason: verdict.reason,
            };
          })
          .catch(() => {});
        return;
      }
      for (const listener of subscribers) listener(data);
    }

    subscribers.push((data) => {
      if (data.type === 'tool_call') {
        const args = data.payload?.input?.args ?? data.payload?.input;
        store.dispatch(pushToolCall({
          id,
          name: data.payload?.toolName ?? 'bash',
          args,
          argsPreview: args ? JSON.stringify(args) : undefined,
        }));
      }
    });

    // 触发一个会走 prompt 的 bash
    simulateOnmessageV792({
      type: 'tool_call',
      payload: {
        toolName: 'bash',
        sessionId: CEO_SESSION_KEY,
        input: { command: 'rm -rf /tmp/foo', args: { command: 'rm -rf /tmp/foo' } },
      },
    });

    // 立即检查（不等 pending）
    const msg = store.getState().ceoChat.messages.find((m: any) => m.id === id);
    expect(msg?.toolCalls?.length).toBe(1);
    expect(msg?.toolCalls?.[0]?.name).toBe('bash');

    // 审批通过后 _safety verdict 被 mutates
    pendingResolve?.({ allowed: true, decision: 'allow' });
    await new Promise((r) => setTimeout(r, 10));
    expect((msg?.toolCalls?.[0] as any)?._safety).toBeUndefined(); // 不挂在 toolCall 上
    expect((msg as any)?._safety).toBeUndefined(); // 也不挂在 msg 上
    // 实际上 _safety 在 data.payload 上 (event payload, 不是 ceoChat state)
  });
});

// DEBUG 块 (开发用，生产前删除)
// describe('DEBUG', () => { ... });
