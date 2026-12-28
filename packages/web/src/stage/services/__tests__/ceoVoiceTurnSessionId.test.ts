/**
 * stage/services/__tests__/ceoVoiceTurnSessionId.test.ts — v1.0.37
 *
 * **回归测试**：语音入口（`HandlerContext` 里没有 `sessionId`）的 CEO 回合
 * 必须能正常走完，不得再抛
 * `[createCeoSessionViaAgentServer] sessionId is required (v1.0.30+ per-session CEO storage)`。
 *
 * 复现的正是用户报的那条（2026-11-25，用本地语音模型时说一句话）：
 *
 *   `useStageVoiceChat`（舞台/浮层语音）与 `App.tsx` 的
 *   `overlay:voice-to-ceo` 构造 `HandlerContext` 时**没有** `sessionId`
 *   （它们是 v1.0.30 per-session CEO 改造里被漏掉的两类入口）⇒
 *   `processUserInput` 把空串传给 `createCeoSessionViaAgentServer`
 *   ⇒ 适配器守卫硬抛 ⇒ 界面上是「处理失败: …」。
 *
 * 修法是在 `processUserInput` 入口统一归一（显式 id → 当前激活会话 →
 * 自愈创建，见 `services/chat/ceoSessionId.ts`），所以本文件从**服务层**
 * 断言：适配器拿到的一定是非空 sessionId，且等于「当前激活的会话」。
 *
 * ⚠️ 断言口径刻意选「等于 store 的 activeSessionId」而不是「随便非空」：
 *   语音回合的消息（`addUserMessage` / `addCeoMessage`）就写在这个会话里
 *   ⇒ 只有两者一致，「这一轮的执行历史」才会落在用户看的那个对话下。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — 只把「离开进程」的依赖挡掉，其余全部跑真代码
// ---------------------------------------------------------------------------

const mockCreateCeoSession = vi.hoisted(() =>
  vi.fn(async (options: { sessionId: string }) => {
    // 镜像适配器自己的守卫（`agent-server-ceo.ts:74`）——当空串真的传进来时，
    // 让回归测试直接炸出用户看到的那句原文，而不是一条含义模糊的断言。
    if (!options.sessionId) {
      throw new Error(
        '[createCeoSessionViaAgentServer] sessionId is required (v1.0.30+ per-session CEO storage)',
      );
    }
    return {
      subscribe: () => () => {},
      prompt: async () => ({ reply: '语音输入已收到' }),
      abort: () => {},
    };
  }),
);

vi.mock('../../../services/adapters/agent-server-ceo', () => ({
  createCeoSessionViaAgentServer: mockCreateCeoSession,
}));

vi.mock('../../../services/project/resolveSessionCwd', () => ({
  resolveSessionCwd: async () => '/mock/project',
}));

vi.mock('../../../services/memory/contextInjection', () => ({
  appendMemoryContext: async (prompt: string) => prompt,
}));

vi.mock('../../../services/plan/planGuard', () => ({
  takeTurnSteering: () => null,
  recordToolCall: () => {},
}));

vi.mock('../../../services/plan/planBridge', () => ({
  getPlanSnapshot: () => null,
  consumeUpdatePlanToolResult: () => {},
}));

vi.mock('../../../features/mcp/buildToolCatalog', () => ({
  buildToolCatalog: async () => ({ prompt: '', failed: [] }),
}));

vi.mock('../../../services/skills/skillCatalogInjection', () => ({
  ensureSkillPoolReady: async () => {},
  buildConstantSkillCatalog: () => '',
}));

// ---------------------------------------------------------------------------
// Subject under test（mock 之后再 import）
// ---------------------------------------------------------------------------

import { processUserInput } from '../ceo-chat-service';
import type { ChatContext } from '../ceo-chat-service';
import { store } from '../../../store';
import { createSession, deleteSession } from '../../../store/slices/ceoChat.slice';

/** 语音入口构造出来的 context —— **没有 sessionId**，其余字段最小化。 */
function voiceTurnContext(): ChatContext {
  return {
    messages: [{ role: 'user', content: '你好' }],
    employees: [],
    provider: { id: 'test-provider', name: 'TestProvider', models: [], defaultModel: 'test-model', enabled: true } as any,
    model: 'test-model',
    // ⚠️ 关键：语音入口就是这样 —— 一个字段都不给
    sessionId: undefined,
  } as ChatContext;
}

describe('语音入口的 CEO 回合 —— sessionId 自愈（per-session CEO 存储）', () => {
  beforeEach(() => {
    mockCreateCeoSession.mockClear();
    store.dispatch(createSession(undefined));
  });

  it('context 没有 sessionId 时不再抛「sessionId is required」，且落到当前激活会话', async () => {
    const activeBefore = store.getState().ceoChat.activeSessionId as string | null;
    expect(activeBefore).toBeTruthy();

    const result = await processUserInput('你好', voiceTurnContext());

    expect(result.reply).toBe('语音输入已收到');
    expect(mockCreateCeoSession).toHaveBeenCalledTimes(1);
    const options = mockCreateCeoSession.mock.calls[0]![0] as { sessionId: string };
    expect(options.sessionId).toBe(activeBefore);
  });

  it('一个会话都没有时自愈新建一个，绝不把空串交给 per-session 存储', async () => {
    for (let guard = 0; guard < 20; guard += 1) {
      const id = store.getState().ceoChat.activeSessionId as string | null;
      if (!id) break;
      store.dispatch(deleteSession(id));
    }
    expect(store.getState().ceoChat.activeSessionId).toBeNull();

    await processUserInput('你好', voiceTurnContext());

    const options = mockCreateCeoSession.mock.calls[0]![0] as { sessionId: string };
    expect(typeof options.sessionId).toBe('string');
    expect(options.sessionId.length).toBeGreaterThan(0);
    // 自愈会话成为激活会话 ⇒ 后续同会话的回合、消息落点都一致
    expect(store.getState().ceoChat.activeSessionId).toBe(options.sessionId);
  });

  it('显式给了 sessionId（后台唤醒发往别的会话）时不覆盖它', async () => {
    const context = { ...voiceTurnContext(), sessionId: 'wake-target-session' } as ChatContext;

    await processUserInput('继续', context);

    const options = mockCreateCeoSession.mock.calls[0]![0] as { sessionId: string };
    expect(options.sessionId).toBe('wake-target-session');
  });
});
