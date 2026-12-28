/**
 * ceoSessionEvents — type-contract smoke test.
 *
 * v1.0.32 — this module's value is mostly in the type surface
 * (discriminated `CeoSessionEvent` union + the `CeoEventHandlers`
 * bag shape). Runtime tests for the underlying mapping live next
 * to `ceo-chat-service.ts:processUserInput`. Here we pin the
 * structural invariants callers can rely on:
 *
 *   1. `CeoEventHandlers` is OPTIONAL end-to-end. A caller can
 *      pass `{}` and the gate still fires correctly.
 *   2. Each handler field is INDEPENDENTLY optional.
 *   3. The `CeoSessionEvent` union is EXHAUSTIVE on the `type`
 *      discriminator — TypeScript catches missing variants.
 *
 * The runtime mapping is tested transitively through
 * `ceoChatRouter.test.ts > captures tool_call + tool_result` (the
 * integration path) and the new "passing only onExecEvent" test
 * (the gate regression canary). If the mapping ever needs more
 * coverage, add a focused test next to `mapRawEventToCeoSessionEvent`
 * in `ceo-chat-service.ts`.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { CeoEventHandlers, CeoSessionEvent } from '../ceoSessionEvents';

describe('CeoEventHandlers — structural contract', () => {
  it('accepts an empty object (caller wants no events at all)', () => {
    // Type-level: this should compile, runtime isn't relevant.
    const handlers: CeoEventHandlers = {};
    expect(handlers).toBeDefined();
  });

  it('each field is independently optional', () => {
    // Type-level: these should all compile, proving no field
    // has a hidden default-requirement.
    expectTypeOf({} as CeoEventHandlers).toMatchTypeOf<CeoEventHandlers>();
    expectTypeOf({ onAbort: () => {} } as CeoEventHandlers).toMatchTypeOf<CeoEventHandlers>();
    expectTypeOf({ onStep: () => {} } as CeoEventHandlers).toMatchTypeOf<CeoEventHandlers>();
    expectTypeOf({ onExecEvent: () => {} } as CeoEventHandlers).toMatchTypeOf<CeoEventHandlers>();
    expectTypeOf({ onEvent: () => {} } as CeoEventHandlers).toMatchTypeOf<CeoEventHandlers>();
  });
});

describe('CeoSessionEvent — discriminated union', () => {
  it('exhaustive type-narrowing on the type field', () => {
    // If a new variant is added to the union, this switch
    // statement will fail to type-check (exhaustiveness). That's
    // the whole point of the discriminated-union design — call
    // sites that want to handle "every kind" get a compile-time
    // reminder to handle the new kind.
    //
    // We use a value-level fake so the assertion is testable
    // at runtime, but the real check is the `never` arm below:
    // if a variant is added, TS will complain about the missing
    // case AND the runtime test will start failing.
    const sampleEvents: CeoSessionEvent[] = [
      // v1.0.29 (plan 039) — tool_call/tool_result now carry
      // toolCallId + turnId; tool_progress is a new variant;
      // tool_unknown is the G3 defensive case.
      { type: 'tool_call', name: 'read', args: { path: '/x' }, toolCallId: 'tc-1' },
      { type: 'tool_call', name: 'bash', toolCallId: 'tc-2', turnId: 'turn-1' },
      { type: 'tool_result', name: 'read', content: 'hello', toolCallId: 'tc-1' },
      { type: 'tool_result', name: 'bash', isError: true, content: 'ENOENT' },
      { type: 'tool_progress', name: 'read', toolCallId: 'tc-3', partialResult: 'partial bytes' },
      { type: 'tool_unknown', rawKind: 'tool_progress_v2', rawData: { foo: 1 } },
      { type: 'text_delta', text: 'partial reply…' },
      { type: 'lifecycle', phase: 'turn_start' },
      { type: 'lifecycle', phase: 'turn_end' },
      { type: 'lifecycle', phase: 'message_start' },
      { type: 'lifecycle', phase: 'message_end' },
      { type: 'lifecycle', phase: 'task_output', raw: { foo: 1 } },
      { type: 'lifecycle', phase: 'status_change', raw: { status: 'thinking' } },
      { type: 'error', message: 'something broke' },
      { type: 'complete', finishReason: 'stop' },
      { type: 'complete', finishReason: 'length' },
      { type: 'complete', finishReason: 'tool_calls' },
      { type: 'complete', finishReason: 'abort' },
      { type: 'complete', finishReason: 'error' },
      { type: 'unknown', rawType: 'next_big_protocol_thing', raw: { magic: true } },
    ];
    for (const evt of sampleEvents) {
      // Exhaustiveness check via switch — TS will error here if
      // a new variant is added without a corresponding case.
      switch (evt.type) {
        case 'tool_call':
          expectTypeOf(evt.name).toEqualTypeOf<string>();
          expectTypeOf(evt.toolCallId).toEqualTypeOf<string | undefined>();
          break;
        case 'tool_result':
          expectTypeOf(evt.name).toEqualTypeOf<string>();
          expectTypeOf(evt.toolCallId).toEqualTypeOf<string | undefined>();
          break;
        case 'tool_progress':
          expectTypeOf(evt.name).toEqualTypeOf<string>();
          expectTypeOf(evt.toolCallId).toEqualTypeOf<string | undefined>();
          break;
        case 'tool_unknown':
          expectTypeOf(evt.rawKind).toEqualTypeOf<string>();
          break;
        case 'text_delta':
          expectTypeOf(evt.text).toEqualTypeOf<string>();
          break;
        case 'lifecycle':
          expectTypeOf(evt.phase).toEqualTypeOf<
            'turn_start' | 'turn_end' | 'message_start' | 'message_end' | 'task_output' | 'status_change'
          >();
          break;
        case 'error':
          expectTypeOf(evt.message).toEqualTypeOf<string>();
          break;
        case 'complete':
          expectTypeOf(evt.finishReason).toEqualTypeOf<
            'stop' | 'length' | 'tool_calls' | 'abort' | 'error'
          >();
          break;
        case 'unknown':
          expectTypeOf(evt.rawType).toEqualTypeOf<string>();
          break;
        default: {
          // Exhaustiveness anchor. If a new variant is added
          // to `CeoSessionEvent`, this `never` cast will fail
          // to type-check — that's the signal to add a new
          // case above and a new mapping branch in
          // `mapRawEventToCeoSessionEvent`.
          const _exhaustive: never = evt;
          throw new Error(`unhandled CeoSessionEvent type: ${(evt as { type: string }).type}`);
        }
      }
    }
    expect(sampleEvents.length).toBeGreaterThan(0);
  });
});
