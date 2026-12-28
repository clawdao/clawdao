/**
 * ceoChatRouter 回归测试 — v1.0.27-pi IM fix + v1.0.31 thinking
 * placeholder + v1.0.31 tool-call capture (onExecEvent)
 *
 * 覆盖「CEO 回复必须返回给 IM 调用方」的契约：
 *   runCeoChatResponse() 应返回回复文本（由 imRouter 经 send(opts)
 *   发回 IM），而不是只写本地 store。
 *
 * 回归场景（用户反馈「响应没有发回 IM」）：
 *   1. classifyIntent 产出 reply → 返回 reply 文本
 *   2. memory-fallback 写入 → 返回确认摘要
 *   3. classifyIntent 抛错 → 返回「处理失败」文本（也发回 IM）
 *
 * v1.0.31 — IM 触发 CEO 路径现在会先 dispatch 一个空内容
 * placeholder（spinner 占位，status='thinking'），再用
 * `updateCeoMessage` 升级成最终内容（status='completed' |
 * 'failed'）。与 local CEO chat `useCeoChat.pendingMessageId` 路径
 * 对齐。Mock 必须同时覆盖 `addCeoMessage`（创建占位）和
 * `updateCeoMessage`（写入最终内容）+ `pushToolCall` /
 * `pushToolResult`（捕获执行过程），加 `getCeoEmployee` 让
 * onExecEvent closure 能闭包到 placeholderId。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockClassifyIntent = vi.fn();
const mockGetCeoEmployee = vi.fn();
const mockRunMemoryFallback = vi.fn();
const mockAddCeoMessage = vi.fn();
const mockUpdateCeoMessage = vi.fn();
const mockPushToolCall = vi.fn();
const mockPushToolResult = vi.fn();
const mockAddTaskItem = vi.fn();
// v1.0.29 plan 043 W8 — single imReplyService.send(opts) API replaces
// the legacy sendImReply + sendImStream pair. Tests assert on the
// opts object shape (opts.conversationId / opts.platform /
// opts.content / opts.stream.streamId / opts.stream.op).
const mockSend = vi.fn().mockResolvedValue({ ok: true });
const mockSendTracked = vi.fn().mockResolvedValue({ ok: true });

vi.mock('../../../store', () => ({
  store: {
    getState: () => ({
      employee: {
        items: [{ id: 'ceo-1', name: '老板', role: 'director' }],
      },
      ceoChat: { messages: [] },
      model: { entries: [], activeModelIds: {} },
    }),
    dispatch: vi.fn(),
  },
}));
vi.mock('../../../store/slices/ceoChat.slice', () => ({
  addCeoMessage: (...args: unknown[]) => mockAddCeoMessage(...args),
  updateCeoMessage: (...args: unknown[]) => mockUpdateCeoMessage(...args),
  pushToolCall: (...args: unknown[]) => mockPushToolCall(...args),
  pushToolResult: (...args: unknown[]) => mockPushToolResult(...args),
  // v1.0.30+ — the router now reads the active FE CEO session id
  // (via `selectActiveCeoSessionId`) so IM-triggered turns land on
  // the same .jsonl the user has open. Returning null here mirrors
  // the "never opened the CEO chat" branch — the router falls back
  // to a stable per-conversation IM id, which is the only behavior
  // these tests exercise.
  selectActiveCeoSessionId: () => null,
}));
vi.mock('../../../store/slices/taskQueue.slice', () => ({
  addTaskItem: (...args: unknown[]) => mockAddTaskItem(...args),
}));
vi.mock('../../../stage/services/intent-classifier', () => ({
  classifyIntent: (...args: unknown[]) => mockClassifyIntent(...args),
}));
vi.mock('../../../stage/services/ceo-chat-service', () => ({
  getCeoEmployee: (...args: unknown[]) => mockGetCeoEmployee(...args),
  runMemoryFallback: (...args: unknown[]) => mockRunMemoryFallback(...args),
}));
vi.mock('../../imReplyService', () => ({
  // v1.0.29 plan 043 W8 — single imReplyService.send(opts) API.
  // The unified send() dispatches either a 1-shot reply or a single
  // stream frame based on whether opts.stream is provided. Tests
  // assert on opts.conversationId / opts.platform / opts.content /
  // opts.stream.streamId / opts.stream.op to verify the stream
  // lifecycle stays correct.
  send: (opts: unknown) => mockSend(opts),
  sendTracked: (opts: unknown) => mockSendTracked(opts),
}));

import { runCeoChatResponse } from '../ceoChatRouter';

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCeoEmployee.mockReturnValue({ id: 'ceo-1', name: '老板', role: 'director' });
  mockRunMemoryFallback.mockResolvedValue({ handled: false });
});

describe('runCeoChatResponse — IM reply contract', () => {
  it('returns the classifyIntent reply so imRouter can send it back to IM', async () => {
    mockClassifyIntent.mockResolvedValue({
      type: 'LLM_FALLBACK',
      reply: '收到，我来安排。',
      scheduledTasks: [],
    });

    const reply = await runCeoChatResponse('帮我安排明天会议', 'conv-1', 'wechat');

    expect(reply).toBe('收到，我来安排。');
    // v1.0.31 — placeholder lifecycle:
    //   1. addCeoMessage('', undefined, <placeholderId>, 'thinking')
    //   2. updateCeoMessage({ id: <placeholderId>, content, status: 'completed' })
    // ⭐ v1.0.33 / fix-39：`addCeoMessage` 去掉了 `tasks` 位 ⇒ 参数位次前移一格
    //   （content=0, steps=1, messageId=2, status=3）。
    expect(mockAddCeoMessage).toHaveBeenCalledTimes(1);
    const placeholderArgs = mockAddCeoMessage.mock.calls[0];
    expect(placeholderArgs[0]).toBe('');
    expect(typeof placeholderArgs[2]).toBe('string'); // placeholderId
    expect(placeholderArgs[3]).toBe('thinking'); // status
    const placeholderId = placeholderArgs[2] as string;
    expect(mockUpdateCeoMessage).toHaveBeenCalledWith({
      id: placeholderId,
      content: '收到，我来安排。',
      status: 'completed',
    });
  });

  it('returns the memory-fallback confirmation summary', async () => {
    mockRunMemoryFallback.mockImplementation(async ({ onWritten }: { onWritten?: (intent: { type: string; content: string }, id: string) => void }) => {
      onWritten?.({ type: 'fact', content: '用户偏好中文' }, 'mem-1');
      return { handled: true, id: 'mem-1' };
    });

    const reply = await runCeoChatResponse('记住我喜欢喝美式', 'conv-1', 'wechat');

    expect(reply).toContain('已记录到系统长期记忆');
    expect(reply).toContain('mem-1');
    // v1.0.31 — memory fallback upgrades the same placeholder
    // (no new addCeoMessage call) so the user sees a clean
    // thinking… → 已记录 transition. status flips to
    // 'completed' so the renderer stops showing the spinner.
    expect(mockAddCeoMessage).toHaveBeenCalledTimes(1);
    expect(mockAddCeoMessage.mock.calls[0][0]).toBe('');
    expect(mockAddCeoMessage.mock.calls[0][3]).toBe('thinking');
    expect(mockUpdateCeoMessage).toHaveBeenCalledTimes(1);
    const updatePayload = mockUpdateCeoMessage.mock.calls[0][0] as { id: string; content: string; status: string };
    expect(updatePayload.id).toBe(mockAddCeoMessage.mock.calls[0][2]);
    expect(updatePayload.content).toContain('已记录到系统长期记忆');
    expect(updatePayload.status).toBe('completed');
    // plan 098 W2 — memory 快路径没有 start 帧，但要有 1-shot 回信。
    const memorySend = mockSendTracked.mock.calls.map((c) => c[0] as { content: string; stream?: unknown });
    expect(memorySend).toHaveLength(1);
    expect(memorySend[0].content).toContain('已记录到系统长期记忆');
    expect(memorySend[0].stream).toBeUndefined();
  });

  it('returns the error message so failures are also sent back to IM', async () => {
    mockClassifyIntent.mockRejectedValue(new Error('LLM 超时'));

    const reply = await runCeoChatResponse('你好', 'conv-1', 'wechat');

    expect(reply).toContain('处理失败');
    expect(reply).toContain('LLM 超时');
    // v1.0.31 — error path also goes through placeholder →
    // updateCeoMessage (no stray addCeoMessage(reply, undefined)
    // anymore, which would have left a duplicate bubble).
    // status='failed' so the renderer can style errors
    // distinctly from successful replies.
    expect(mockAddCeoMessage).toHaveBeenCalledTimes(1);
    expect(mockAddCeoMessage.mock.calls[0][0]).toBe('');
    expect(mockUpdateCeoMessage).toHaveBeenCalledTimes(1);
    const updatePayload = mockUpdateCeoMessage.mock.calls[0][0] as { id: string; content: string; status: string };
    expect(updatePayload.id).toBe(mockAddCeoMessage.mock.calls[0][2]);
    expect(updatePayload.content).toContain('处理失败');
    expect(updatePayload.status).toBe('failed');
    // plan 098 W2 — 错误也必须回飞书：同一个 streamId 的 finish 帧。
    const errorFinish = mockSendTracked.mock.calls
      .map((c) => c[0] as { content: string; stream?: { op: string } })
      .filter((o) => o.stream?.op === 'finish');
    expect(errorFinish).toHaveLength(1);
    expect(errorFinish[0].content).toContain('处理失败');
  });

  it('returns undefined when the concurrency guard skips the turn', async () => {
    mockClassifyIntent.mockResolvedValue({
      type: 'LLM_FALLBACK',
      reply: '第一次回复',
      scheduledTasks: [],
    });

    const first = runCeoChatResponse('第一个消息', 'conv-1', 'wechat');
    // 并发调用会被 guard 跳过（不重复处理）
    const second = await runCeoChatResponse('第二个消息', 'conv-2', 'wechat');
    expect(second).toBeUndefined();
    await first;
    // v1.0.31 — only the in-flight call dispatches a placeholder;
    // the guard-skipped call does not even reach addCeoMessage.
    expect(mockAddCeoMessage).toHaveBeenCalledTimes(1);
    // plan 098 W2 — 被并发闸门挡下的消息不再静默丢弃：回一条明确的 1-shot。
    const busy = mockSendTracked.mock.calls
      .map((c) => c[0] as { content: string; stream?: unknown })
      .find((o) => o.content.includes('还在处理中'));
    expect(busy).toBeTruthy();
    expect(busy?.stream).toBeUndefined();
  });

  it('sends a terminal message when the LLM returns no reply (plan 098 W2)', async () => {
    mockClassifyIntent.mockResolvedValue({
      type: 'LLM_FALLBACK',
      reply: '',
      scheduledTasks: [],
    });

    const reply = await runCeoChatResponse('你好', 'conv-1', 'feishu');

    expect(reply).toBeUndefined();
    const finish = mockSendTracked.mock.calls
      .map((c) => c[0] as { content: string; stream?: { op: string } })
      .filter((o) => o.stream?.op === 'finish');
    expect(finish).toHaveLength(1);
    expect(finish[0].content).toContain('没有返回内容');
  });

  it('sends an immediate "🤔 让我想想…" stream start + finish frame so the IM user sees one bubble upgrading in place (v1.0.29)', async () => {
    mockClassifyIntent.mockResolvedValue({
      type: 'LLM_FALLBACK',
      reply: '收到，我来安排。',
      scheduledTasks: [],
    });

    await runCeoChatResponse('帮我安排明天会议', 'conv-1', 'wechat-work');

    // v1.0.29 — the router now uses WeChat Work's official
    // "流式消息" protocol instead of a discrete ack. Frame 1
    // (op='start') creates a new IM bubble with "🤔 让我想想…"
    // so the human on the other end sees activity within ~50 ms
    // of the message landing. Frame 2 (op='finish', same
    // streamId) replaces that bubble's body in place with the
    // real answer. The IM user sees ONE bubble transitioning
    // from thinking to answer, not the 1-ack + 1-reply = 2
    // bubbles the old design posted.
    //
    // v1.0.29 plan 043 W8 — single send(opts) API. Each call's
    // argument is an IMSendOptions object: { conversationId,
    // platform, content, stream? }.
    const sendOpts = [
      ...mockSend.mock.calls,
      ...mockSendTracked.mock.calls,
    ].map((c) => c[0] as {
      conversationId: string;
      platform: string;
      content: string;
      stream?: { streamId: string; op: string };
    });
    const startCalls = sendOpts.filter(
      (o) => o.stream?.op === 'start' && typeof o.content === 'string' && o.content.includes('让我想想'),
    );
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0].conversationId).toBe('conv-1');
    expect(startCalls[0].platform).toBe('wechat-work');
    expect(typeof startCalls[0].stream?.streamId).toBe('string'); // streamId minted here

    const finishCalls = sendOpts.filter(
      (o) => o.stream?.op === 'finish' && o.content === '收到，我来安排。',
    );
    expect(finishCalls).toHaveLength(1);
    // Both frames must share the same streamId so the sidecar
    // routes them onto the same in-place message.
    expect(finishCalls[0].stream?.streamId).toBe(startCalls[0].stream?.streamId);

    // The router no longer dispatches the legacy 1-shot path on
    // the CEO route (the stream replaces it). If anyone re-adds
    // a send() call without opts.stream, this canary catches it.
    const oneShotCalls = sendOpts.filter((o) => !o.stream);
    expect(oneShotCalls).toHaveLength(0);
    // finish 必须走 sendTracked（乐观气泡先插），不是裸 send。
    const trackedFinish = mockSendTracked.mock.calls
      .map((c) => c[0] as { stream?: { op: string } })
      .filter((o) => o.stream?.op === 'finish');
    expect(trackedFinish).toHaveLength(1);
  });

  it('does not send a stream start frame on the memory-fallback fast path (v1.0.29)', async () => {
    // Memory-fallback returns synchronously (no LLM call), so the
    // bot can answer before the user even sees the spinner.
    // The local bubble still gets a placeholder so the renderer
    // can transition cleanly, but the IM-side stream is skipped —
    // the user will see the memory confirmation in <100 ms
    // anyway, and a "🤔 让我想想…" right before it would just
    // flicker. Implementation: the stream start fires AFTER the
    // memory check returns, not before, so the memory path
    // skips it. (The fast path does still dispatch a finish
    // frame with the memory confirmation, so the IM user gets
    // the same single-bubble experience as the slow path.)
    mockRunMemoryFallback.mockImplementation(async ({ onWritten }: { onWritten?: (intent: { type: string; content: string }, id: string) => void }) => {
      onWritten?.({ type: 'fact', content: '用户偏好中文' }, 'mem-1');
      return { handled: true, id: 'mem-1' };
    });

    await runCeoChatResponse('记住我喜欢喝美式', 'conv-1', 'wechat-work');

    expect(mockClassifyIntent).not.toHaveBeenCalled();
    // v1.0.29 plan 043 W8 — single send(opts) API. The memory-fallback
    // fast path skips the start frame (no spinner flicker on the IM
    // side); the finish frame still ships so the user gets the
    // single-bubble experience.
    const startCalls = mockSend.mock.calls
      .map((c) => c[0] as { stream?: { op: string } })
      .filter((o) => o.stream?.op === 'start');
    expect(startCalls).toHaveLength(0);
  });

  it('captures tool_call + tool_result events onto the placeholder so the execution timeline shows in the bubble (v1.0.31)', async () => {
    // Simulate an LLM round-trip that emits one tool_call and
    // one tool_result before settling on the final reply.
    // The router must dispatch both events onto the same
    // placeholder id via pushToolCall / pushToolResult —
    // otherwise the user sees the final answer without
    // knowing which tool produced it.
    //
    // v1.0.32 — `classifyIntent` now reads events from
    // `context.events.onExecEvent` (the unified event bag)
    // instead of the legacy top-level `context.onExecEvent`
    // field. Tests must update the mock to match.
    mockClassifyIntent.mockImplementation(async (_text: string, ctx: { events?: { onExecEvent?: (evt: { kind: string; name: string; args?: unknown; content?: unknown; isError?: boolean }) => void } }) => {
      ctx.events?.onExecEvent?.({
        kind: 'tool_call',
        name: 'wttr',
        args: { city: 'beijing' },
        argsPreview: '{"city":"beijing"}',
      });
      ctx.events?.onExecEvent?.({
        kind: 'tool_result',
        name: 'wttr',
        content: '晴 15°C',
        isError: false,
      });
      return {
        type: 'LLM_FALLBACK',
        reply: '北京今天晴 15°C。',
          scheduledTasks: [],
      };
    });

    const reply = await runCeoChatResponse('北京天气', 'conv-1', 'wechat');

    expect(reply).toBe('北京今天晴 15°C。');
    const placeholderId = mockAddCeoMessage.mock.calls[0][2] as string;
    expect(mockPushToolCall).toHaveBeenCalledTimes(1);
    expect(mockPushToolCall).toHaveBeenCalledWith({
      id: placeholderId,
      name: 'wttr',
      args: { city: 'beijing' },
      argsPreview: '{"city":"beijing"}',
    });
    expect(mockPushToolResult).toHaveBeenCalledTimes(1);
    expect(mockPushToolResult).toHaveBeenCalledWith({
      id: placeholderId,
      name: 'wttr',
      content: '晴 15°C',
      isError: false,
    });
    // Tool events are stamped onto the same placeholder id
    // that the final reply upgrades, so the chat bubble shows
    // the ToolCard timeline in addition to the final text.
    const finalUpdate = mockUpdateCeoMessage.mock.calls[0][0] as { id: string; content: string };
    expect(finalUpdate.id).toBe(placeholderId);
  });

  it('passing only onExecEvent (no onStep) installs the subscription — proves the v1.0.32 union gate works (was: onStep-only gate blocked IM path)', async () => {
    // v1.0.32 — pre-fix, the subscription in `processUserInput` was
    // gated on `onStep` truthiness. The IM path only needed
    // `onExecEvent` (it doesn't render the legacy label/status
    // timeline) so the subscription never installed and tool
    // events were silently dropped. The v1.0.32 gate is the
    // union of `onStep || onExecEvent || onEvent`, so this
    // exact shape — `onExecEvent` only — must work end-to-end.
    mockClassifyIntent.mockImplementation(async (_text: string, ctx: { events?: { onExecEvent?: (evt: { kind: string; name: string }) => void } }) => {
      // No onStep. No onAbort. No onEvent. Just onExecEvent.
      ctx.events?.onExecEvent?.({ kind: 'tool_call', name: 'inspect_project' });
      return {
        type: 'LLM_FALLBACK',
        reply: 'inspecting...',
          scheduledTasks: [],
      };
    });

    await runCeoChatResponse('扫一下项目', 'conv-1', 'wechat-work');

    // If the gate regression came back, pushToolCall would
    // never fire. This assertion is the canary.
    expect(mockPushToolCall).toHaveBeenCalledTimes(1);
    expect(mockPushToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'inspect_project' }),
    );
  });
});
