/**
 * Tests for imReplyService.ts — Single send(opts) API.
 *
 * v1.0.29 plan 043 W8 — unified imReplyService replaces the legacy
 * `sendImReply` (1-shot) + `sendImStream` (stream frame) pair with
 * a single `send(opts: IMSendOptions)` whose `opts.stream` field
 * is the presence toggle for stream frames. This file covers the
 * 4 contract paths:
 *
 *   1. 1-shot           — opts.stream absent
 *   2. stream start     — opts.stream.op = 'start'
 *   3. stream update    — opts.stream.op = 'update'
 *   4. stream finish    — opts.stream.op = 'finish'
 *   5. stream cancel    — opts.stream.op = 'cancel'
 *
 * Plus the error contract: when the registered handler throws,
 * `send()` must dispatch `updateOutboundStatus({ status: 'failed' })`
 * on the store (NOT swallow) and return `{ ok: false, error }`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoist mocks so they're available before module import.
const mockDispatch = vi.hoisted(() => vi.fn());
const mockUpdateOutboundStatusAction = vi.hoisted(() =>
  vi.fn((payload: unknown) => ({ type: 'imGateway/updateOutboundStatus', payload })),
);
const mockAddOutboundMessageAction = vi.hoisted(() =>
  vi.fn((payload: unknown) => ({ type: 'imGateway/addOutboundMessage', payload })),
);

vi.mock('../../store', () => ({
  store: { dispatch: mockDispatch },
}));

vi.mock('../../store/imGatewaySlice', () => ({
  updateOutboundStatus: mockUpdateOutboundStatusAction,
  addOutboundMessage: mockAddOutboundMessageAction,
}));

// ── Import module under test ──

import {
  send,
  sendTracked,
  registerImSendHandler,
  type IMSendOptions,
  type IMSendResult,
} from '../imReplyService';

beforeEach(() => {
  mockDispatch.mockReset();
  mockUpdateOutboundStatusAction.mockClear();
  mockAddOutboundMessageAction.mockClear();
});

describe('imReplyService.send() — argument validation', () => {
  it('returns invalid_args when conversationId is empty', async () => {
    const result = await send({
      conversationId: '',
      platform: 'wechat-work',
      content: 'hi',
    } as IMSendOptions);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('invalid_args');
  });

  it('returns invalid_args when platform is empty', async () => {
    const result = await send({
      conversationId: 'conv-1',
      platform: '',
      content: 'hi',
    } as IMSendOptions);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('invalid_args');
  });

  it('returns no_handler when registerImSendHandler was not called', async () => {
    // No handler registered in this test (and we don't call
    // registerImSendHandler below) — should be no_handler.
    const result = await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'hi',
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('no_handler');
  });
});

describe('imReplyService.send() — 1-shot path (opts.stream absent)', () => {
  it('forwards the opts verbatim to the registered handler', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true } satisfies IMSendResult);
    registerImSendHandler(handler);

    const result = await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'task done',
      format: 'markdown',
      priority: 'normal',
    });

    expect(handler).toHaveBeenCalledTimes(1);
    const opts = handler.mock.calls[0][0] as IMSendOptions;
    expect(opts.conversationId).toBe('conv-1');
    expect(opts.platform).toBe('wechat-work');
    expect(opts.content).toBe('task done');
    expect(opts.stream).toBeUndefined();
    expect(opts.format).toBe('markdown');
    expect(opts.priority).toBe('normal');
    expect(result.ok).toBe(true);
  });

  it('does NOT dispatch updateOutboundStatus on success', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);
    mockDispatch.mockClear();

    await send({ conversationId: 'conv-1', platform: 'wechat-work', content: 'hi' });

    expect(mockDispatch).not.toHaveBeenCalled();
  });
});

describe('imReplyService.send() — stream frame path (opts.stream present)', () => {
  it('start: forwards streamId + op to handler', async () => {
    const handler = vi.fn().mockResolvedValue({
      ok: true,
      stream: { streamId: 's-1', op: 'start' },
    } satisfies IMSendResult);
    registerImSendHandler(handler);

    const result = await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: '🤔 让我想想…',
      stream: { streamId: 's-1', op: 'start' },
    });

    const opts = handler.mock.calls[0][0] as IMSendOptions;
    expect(opts.stream).toEqual({ streamId: 's-1', op: 'start' });
    expect(opts.content).toBe('🤔 让我想想…');
    expect(result.ok).toBe(true);
    expect(result.stream?.streamId).toBe('s-1');
    expect(result.stream?.op).toBe('start');
  });

  it('update: forwards op=update to handler', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);

    await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'partial answer',
      stream: { streamId: 's-1', op: 'update' },
    });

    const opts = handler.mock.calls[0][0] as IMSendOptions;
    expect(opts.stream?.op).toBe('update');
  });

  it('finish: forwards op=finish to handler', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);

    await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'final answer',
      stream: { streamId: 's-1', op: 'finish' },
    });

    const opts = handler.mock.calls[0][0] as IMSendOptions;
    expect(opts.stream?.op).toBe('finish');
  });

  it('cancel: forwards op=cancel to handler', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);

    await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'discard',
      stream: { streamId: 's-1', op: 'cancel' },
    });

    const opts = handler.mock.calls[0][0] as IMSendOptions;
    expect(opts.stream?.op).toBe('cancel');
  });
});

describe('imReplyService.send() — error contract', () => {
  it('dispatches updateOutboundStatus with status=failed on handler throw (1-shot)', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('bus disconnected'));
    registerImSendHandler(handler);
    mockDispatch.mockClear();

    const result = await send({
      conversationId: 'conv-1',
      platform: 'wechat-work',
      content: 'task result',
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('handler_threw');
    expect(result.error?.message).toBe('bus disconnected');
    expect(result.error?.retryable).toBe(true);
    // The whole point of decision #4 (status event, not swallow):
    // we MUST see exactly one dispatch with the failed action.
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockUpdateOutboundStatusAction).toHaveBeenCalledWith({
      platform: 'wechat-work',
      conversationId: 'conv-1',
      status: 'failed',
      error: 'bus disconnected',
    });
  });

  it('dispatches updateOutboundStatus on handler throw in stream path too', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('adapter timeout'));
    registerImSendHandler(handler);
    mockDispatch.mockClear();

    const result = await send({
      conversationId: 'conv-2',
      platform: 'discord',
      content: 'final answer',
      stream: { streamId: 's-2', op: 'finish' },
    });

    expect(result.ok).toBe(false);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockUpdateOutboundStatusAction).toHaveBeenCalledWith({
      platform: 'discord',
      conversationId: 'conv-2',
      status: 'failed',
      error: 'adapter timeout',
    });
  });

  it('handles synchronous throws from the handler (not just rejected promises)', async () => {
    const handler = vi.fn().mockImplementation(() => {
      throw new Error('sync boom');
    });
    registerImSendHandler(handler);
    mockDispatch.mockClear();

    const result = await send({ conversationId: 'c', platform: 'p', content: 'x' });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('handler_threw');
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });

  it('normalizes non-Error throw values to string in updateOutboundStatus', async () => {
    const handler = vi.fn().mockRejectedValue('plain string error');
    registerImSendHandler(handler);
    mockDispatch.mockClear();

    const result = await send({ conversationId: 'c', platform: 'p', content: 'x' });

    expect(result.ok).toBe(false);
    expect(mockUpdateOutboundStatusAction).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'plain string error' }),
    );
  });

  it('does not crash if store.dispatch itself throws (test environment with no redux store)', async () => {
    // Defense in depth: if the redux store isn't wired up (e.g. test
    // env where dispatch isn't actually wired), send() must not
    // double-throw — it should still return the failure result.
    const handler = vi.fn().mockRejectedValue(new Error('handler failed'));
    registerImSendHandler(handler);
    mockDispatch.mockImplementation(() => {
      throw new Error('store not available');
    });

    const result = await send({ conversationId: 'c', platform: 'p', content: 'x' });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('handler_threw');
  });
});

describe('imReplyService.registerImSendHandler', () => {
  it('installs the handler so the next send() routes to it', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);

    await send({ conversationId: 'c', platform: 'p', content: 'x' });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('last-registered handler wins (re-registering replaces)', async () => {
    const h1 = vi.fn().mockResolvedValue({ ok: true });
    const h2 = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(h1);
    registerImSendHandler(h2);

    await send({ conversationId: 'c', platform: 'p', content: 'x' });

    expect(h1).not.toHaveBeenCalled();
    expect(h2).toHaveBeenCalledTimes(1);
  });
});


// ⭐ plan 098 W2 —— sendTracked：乐观气泡必须在 handler **之前**插入。
describe('imReplyService.sendTracked() — optimistic outbound bubble', () => {
  it('1-shot: inserts a sending bubble BEFORE the handler runs', async () => {
    let dispatchCountAtHandler = -1;
    const handler = vi.fn().mockImplementation(async () => {
      dispatchCountAtHandler = mockDispatch.mock.calls.length;
      return { ok: true } satisfies IMSendResult;
    });
    registerImSendHandler(handler);

    await sendTracked({
      conversationId: 'conv-1',
      platform: 'feishu',
      accountId: 'emp-1',
      content: 'hello',
    });

    // 1 = addOutboundMessage（插入），handler 之后不应该再多插
    expect(dispatchCountAtHandler).toBe(1);
    expect(mockAddOutboundMessageAction).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'feishu',
        conversationId: 'conv-1',
        accountId: 'emp-1',
        content: 'hello',
        status: 'sending',
      }),
    );
  });

  it('stream finish: inserts a bubble; stream start does not', async () => {
    const handler = vi.fn().mockResolvedValue({ ok: true });
    registerImSendHandler(handler);
    mockAddOutboundMessageAction.mockClear();

    await sendTracked({
      conversationId: 'conv-2',
      platform: 'feishu',
      content: '🤔',
      stream: { streamId: 's-1', op: 'start' },
    });
    expect(mockAddOutboundMessageAction).not.toHaveBeenCalled();

    await sendTracked({
      conversationId: 'conv-2',
      platform: 'feishu',
      content: 'final',
      stream: { streamId: 's-1', op: 'finish' },
    });
    expect(mockAddOutboundMessageAction).toHaveBeenCalledTimes(1);
    expect(mockAddOutboundMessageAction).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'final', status: 'sending' }),
    );
  });

  it('marks the bubble failed when the handler rejects', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('bus down'));
    registerImSendHandler(handler);
    mockUpdateOutboundStatusAction.mockClear();

    const result = await sendTracked({
      conversationId: 'conv-3',
      platform: 'feishu',
      content: 'x',
    });

    expect(result.ok).toBe(false);
    expect(mockUpdateOutboundStatusAction).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'feishu',
        conversationId: 'conv-3',
        status: 'failed',
      }),
    );
  });
});
