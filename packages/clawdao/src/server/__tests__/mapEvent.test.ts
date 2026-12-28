/**
 * mapEvent.test.ts — plan 039 (v1.0.29) regression tests for the
 * tool-event channel fixes.
 *
 * Covers the 4 breakpoints the plan identified:
 *
 *   G1 — `tool_execution_start` / `tool_execution_end` no longer drop
 *        `toolCallId` (and `turnId`) on the floor. Pre-v1.0.29 the
 *        renderer's execSteps had to match `tool_call` ↔ `tool_result`
 *        by `name + argsPreview` heuristic, which serialised
 *        wrongly under `executeToolCallsParallel`.
 *
 *   G2 — `tool_execution_update` is now mapped to
 *        `kind: 'tool_progress'` (was: dropped into the
 *        `unknown` fallback, so streaming tools never appeared).
 *
 *   G3 — `tool_event` with an unrecognised `kind` is now mapped to
 *        `kind: 'tool_unknown'` (was: fell through to the generic
 *        `unknown` event, so the renderer's execSteps never saw it).
 *
 *   G4 — `message_end` no longer re-emits the complete assistant
 *        text as `task_output`. The complete text already arrives
 *        via `/api/employee/:id/prompt` → `result.reply`, so the
 *        event-level re-emission only duplicated the streaming
 *        `text` deltas in the timeline. DSML detection path is
 *        preserved because it splits invocations out of the text.
 *
 * Run with `bun test src/__tests__/mapEvent.test.ts` from the
 * agent-server directory.
 */
import { describe, expect, test } from 'bun:test';
import { mapEvent } from '../pi-runtime';

// Minimal AgentSessionEvent shape — `mapEvent` only reads a few
// fields off the raw event, so a structural cast is enough for
// the regression suite.
type RawEvent = {
  type: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
  toolCallId?: string;
  turnId?: string;
  partialResult?: unknown;
  message?: unknown;
  text?: string;
  content?: string;
  error?: string;
  // tool_event pre-shaped payload (e.g. from upstream
  // transformers that already collapsed an SDK sub-event).
  payload?: { kind?: string; data?: Record<string, unknown> };
};

function raw(e: Partial<RawEvent>) {
  return e as unknown as Parameters<typeof mapEvent>[0];
}

describe('mapEvent — G1 toolCallId passthrough', () => {
  test('tool_execution_start carries toolCallId + turnId + args', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_start',
      toolName: 'bash',
      args: { cmd: 'ls' },
      toolCallId: 'tc-123',
      turnId: 'turn-7',
    }));
    expect(out.type).toBe('tool_event');
    expect(out.payload).toMatchObject({
      kind: 'tool_call',
      data: {
        toolName: 'bash',
        args: { cmd: 'ls' },
        toolCallId: 'tc-123',
        turnId: 'turn-7',
      },
    });
  });

  test('tool_execution_end carries toolCallId + turnId + isError', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_end',
      toolName: 'bash',
      result: 'file.txt',
      isError: false,
      toolCallId: 'tc-123',
      turnId: 'turn-7',
    }));
    expect(out.type).toBe('tool_event');
    expect(out.payload).toMatchObject({
      kind: 'tool_result',
      data: {
        toolName: 'bash',
        result: 'file.txt',
        isError: false,
        toolCallId: 'tc-123',
        turnId: 'turn-7',
      },
    });
  });

  test('tool_execution_end with isError: true preserves the flag', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_end',
      toolName: 'bash',
      isError: true,
      toolCallId: 'tc-err',
    }));
    expect((out.payload as { data: { isError: boolean } }).data.isError).toBe(true);
  });
});

describe('mapEvent — G2 tool_progress mapping', () => {
  test('tool_execution_update → kind: tool_progress with toolCallId', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_update',
      toolName: 'read',
      toolCallId: 'tc-456',
      partialResult: 'partial bytes 0-1024',
      isError: false,
    }));
    expect(out.type).toBe('tool_event');
    expect(out.payload).toMatchObject({
      kind: 'tool_progress',
      data: {
        toolName: 'read',
        toolCallId: 'tc-456',
        partialResult: 'partial bytes 0-1024',
        isError: false,
      },
    });
  });
});

describe('mapEvent — G3 tool_unknown fallback', () => {
  test('tool_event with unrecognised kind → kind: tool_unknown (was: unknown event)', () => {
    const out = mapEvent(raw({
      type: 'tool_event',
      payload: {
        kind: 'tool_progress_v2',
        data: { toolName: 'future_tool' },
      },
    }));
    expect(out.type).toBe('tool_event');
    expect(out.payload).toMatchObject({
      kind: 'tool_unknown',
      data: { rawKind: 'tool_progress_v2' },
    });
  });

  test('tool_event with known kind passthrough preserved (no regression)', () => {
    const out = mapEvent(raw({
      type: 'tool_event',
      payload: {
        kind: 'tool_call',
        data: { toolName: 'mcp__playwright__navigate' },
      },
    }));
    expect(out.type).toBe('tool_event');
    expect(out.payload).toMatchObject({
      kind: 'tool_call',
      data: { toolName: 'mcp__playwright__navigate' },
    });
  });
});

describe('mapEvent — G4 message_end stops emitting task_output (选 B)', () => {
  test('assistant message_end is a no-op event (renderer uses result.reply for final text)', () => {
    const out = mapEvent(raw({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'full text' }] },
    }));
    // plan 039 — silent drop. We still emit one event per
    // message_end (so subscription-layer counters stay correct),
    // but it's the `unknown` event with a private marker so
    // downstream consumers can ignore it without losing the
    // round-trip guarantee.
    expect(out.type).toBe('unknown');
    expect((out.payload as { __plan039_silent_drop?: boolean }).__plan039_silent_drop).toBe(true);
  });

  test('user message_end still routes to unknown (no role leak)', () => {
    const out = mapEvent(raw({
      type: 'message_end',
      message: { role: 'user', content: 'hi' },
    }));
    expect(out.type).toBe('unknown');
  });
});

describe('mapEvent — G3 gateway extension tools (mcp__* / web_search)', () => {
  test('mcp__playwright__navigate tool_call carries the same shape as native bash', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_start',
      toolName: 'mcp__playwright__navigate',
      args: { url: 'https://example.com' },
      toolCallId: 'tc-mcp-1',
    }));
    expect(out.payload).toMatchObject({
      kind: 'tool_call',
      data: { toolName: 'mcp__playwright__navigate', toolCallId: 'tc-mcp-1' },
    });
  });

  test('web_search tool_result (extension tool) preserves toolCallId for pairing', () => {
    const out = mapEvent(raw({
      type: 'tool_execution_end',
      toolName: 'web_search',
      result: { hits: ['a', 'b', 'c'] },
      isError: false,
      toolCallId: 'tc-web-1',
    }));
    expect(out.payload).toMatchObject({
      kind: 'tool_result',
      data: { toolName: 'web_search', toolCallId: 'tc-web-1' },
    });
  });
});
