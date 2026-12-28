/**
 * Tests for LLM-based memory intent classification.
 *
 * The classifier is `classifyMemoryIntentWithLLM` in ceo-chat-service.ts.
 * It asks the CEO LLM (in a small dedicated call) whether the user input
 * is a request to store something in the system's long-term memory, and
 * if so extracts the body, type, subject, and predicate.
 *
 * Coverage:
 *   - parseMemoryDecision (pure):
 *     - happy path: <<memory>>{...}<<\/memory>> → MemoryWriteIntent
 *     - happy path: <<not_memory>> → null
 *     - missing tag, malformed JSON, too-short content → null
 *     - subject/predicate type validation, length truncation
 *     - tag derivation for preference / rule types
 *   - classifyMemoryIntentWithLLM (async, mocked chat):
 *     - delegates to chat() with strict system prompt and low max tokens
 *     - returns the parsed decision
 *     - returns null on missing LLM
 *     - returns null on chat() rejection (non-fatal)
 *     - returns null on timeout
 *
 * Why this is the right place to test: the LLM is the classifier, so
 * there are no more hardcoded Chinese/English trigger tables to assert
 * against — the model decides. The two narrow surfaces we DO own are
 * (1) the strict JSON contract in the system prompt, exercised by the
 * parseMemoryDecision tests, and (2) the integration with chat() and
 * the v2 memory store, exercised by the async tests.
 *
 * See ceo-chat-service.ts:classifyMemoryIntentWithLLM for the full
 * design rationale and the bug this fixes (memory writes being
 * routed to OpenClaw's workspace instead of ClawDao's v2 store).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — the chat() function is the only thing the classifier depends on.
// We mock it directly so we can assert on what the classifier sends to
// the LLM and what it does with the response.
// ---------------------------------------------------------------------------

const mockChat = vi.hoisted(() => vi.fn());
vi.mock('../../../services/llm/chat', () => ({
  chat: mockChat,
}));

import {
  classifyMemoryIntentWithLLM,
  parseMemoryDecision,
} from '../ceo-chat-service';
import type { ProviderConfig } from '../../../services/llm/catalog';

const STUB_PROVIDER: ProviderConfig = {
  id: 'stub',
  name: 'openai',
  baseUrl: 'https://example.com',
  apiKey: 'test',
  enabled: true,
};

const STUB_RESOLVED = { provider: STUB_PROVIDER, model: 'gpt-4o-mini' };

beforeEach(() => {
  mockChat.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// parseMemoryDecision — pure parser for the LLM's response
// ---------------------------------------------------------------------------

describe('parseMemoryDecision — happy path', () => {
  it('parses a basic fact memory write', () => {
    const raw = '<<memory>>{"content": "Alex 是 CEO", "type": "fact"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.content).toBe('Alex 是 CEO');
    expect(out!.type).toBe('fact');
    expect(out!.subject).toBeUndefined();
    expect(out!.predicate).toBeUndefined();
    expect(out!.scope).toBe('global');
    expect(out!.priority).toBe('long_term');
    expect(out!.source).toBe('user_manual');
  });

  it('parses a preference memory write with type="preference"', () => {
    const raw = '<<memory>>{"content": "用户偏好使用 Bun 而不是 Node", "type": "preference"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.type).toBe('preference');
    expect(out!.tags).toContain('preference');
    expect(out!.tags).toContain('user-requested');
    expect(out!.tags).toContain('llm-classified');
  });

  it('parses a rule memory write with type="rule"', () => {
    const raw = '<<memory>>{"content": "提交代码前必须先通过 typecheck", "type": "rule"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.type).toBe('rule');
    expect(out!.tags).toContain('rule');
  });

  it('extracts subject and predicate from possessive forms', () => {
    const raw = '<<memory>>{"content": "Alex 的生日是 6月14日", "type": "fact", "subject": "Alex", "predicate": "生日"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.subject).toBe('Alex');
    expect(out!.predicate).toBe('生日');
  });

  it('strips surrounding quotes and trailing punctuation from content', () => {
    const raw = '<<memory>>{"content": "「客户喜欢用 Email 沟通」。", "type": "preference"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.content).not.toMatch(/^[「『《]/);
    expect(out!.content).not.toMatch(/[。.！!]$/);
    expect(out!.content).toContain('客户');
  });
});

describe('parseMemoryDecision — negatives', () => {
  it('returns null for <<not_memory>>', () => {
    expect(parseMemoryDecision('<<not_memory>>')).toBeNull();
  });

  it('returns null when no memory tag is present', () => {
    expect(parseMemoryDecision('我只是个普通的回复')).toBeNull();
    expect(parseMemoryDecision('')).toBeNull();
  });

  it('returns null for malformed JSON inside <<memory>>', () => {
    expect(parseMemoryDecision('<<memory>>{this is not json}<</memory>>')).toBeNull();
    expect(parseMemoryDecision('<<memory>>not even a json object<</memory>>')).toBeNull();
  });

  it('returns null when content is missing or not a string', () => {
    expect(parseMemoryDecision('<<memory>>{"type": "fact"}<</memory>>')).toBeNull();
    expect(parseMemoryDecision('<<memory>>{"content": 42, "type": "fact"}<</memory>>')).toBeNull();
  });

  it('returns null when content is too short (< 2 chars after cleanup)', () => {
    expect(parseMemoryDecision('<<memory>>{"content": "A", "type": "fact"}<</memory>>')).toBeNull();
  });

  it('returns null for isMemory=false payloads', () => {
    const raw = '<<memory>>{"isMemory": false, "content": "ignored"}<</memory>>';
    expect(parseMemoryDecision(raw)).toBeNull();
  });

  it('normalizes unknown type values to "fact"', () => {
    const raw = '<<memory>>{"content": "some fact", "type": "unknown_thing"}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.type).toBe('fact');
  });

  it('truncates absurdly long subject and predicate fields', () => {
    const longSubj = 'A'.repeat(200);
    const longPred = 'B'.repeat(200);
    const raw = `<<memory>>{"content": "Alex 的职责是后端", "type": "fact", "subject": "${longSubj}", "predicate": "${longPred}"}<</memory>>`;
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.subject!.length).toBeLessThanOrEqual(64);
    expect(out!.predicate!.length).toBeLessThanOrEqual(32);
  });

  it('drops subject/predicate when the LLM emits empty strings', () => {
    const raw = '<<memory>>{"content": "Alex is the CEO", "type": "fact", "subject": "", "predicate": "  "}<</memory>>';
    const out = parseMemoryDecision(raw);
    expect(out).not.toBeNull();
    expect(out!.subject).toBeUndefined();
    expect(out!.predicate).toBeUndefined();
  });
});

describe('parseMemoryDecision — invariants', () => {
  it('always returns scope=global, priority=long_term, source=user_manual', () => {
    const samples = [
      '<<memory>>{"content": "Alex 的生日", "type": "fact"}<</memory>>',
      '<<memory>>{"content": "用户偏好使用 Bun", "type": "preference"}<</memory>>',
      '<<memory>>{"content": "提交前必须 typecheck", "type": "rule"}<</memory>>',
    ];
    for (const s of samples) {
      const out = parseMemoryDecision(s);
      expect(out).not.toBeNull();
      expect(out!.scope).toBe('global');
      expect(out!.priority).toBe('long_term');
      expect(out!.source).toBe('user_manual');
    }
  });

  it('always tags with user-requested + llm-classified', () => {
    const out = parseMemoryDecision('<<memory>>{"content": "anything", "type": "fact"}<</memory>>');
    expect(out).not.toBeNull();
    expect(out!.tags).toContain('user-requested');
    expect(out!.tags).toContain('llm-classified');
  });
});

// ---------------------------------------------------------------------------
// classifyMemoryIntentWithLLM — async integration with the (mocked) chat()
// ---------------------------------------------------------------------------

describe('classifyMemoryIntentWithLLM — async integration', () => {
  it('returns null when input is empty / whitespace', async () => {
    expect(await classifyMemoryIntentWithLLM('', STUB_RESOLVED)).toBeNull();
    expect(await classifyMemoryIntentWithLLM('   ', STUB_RESOLVED)).toBeNull();
    expect(await classifyMemoryIntentWithLLM(null as any, STUB_RESOLVED)).toBeNull();
  });

  it('returns null when no LLM is resolved (no provider configured)', async () => {
    expect(await classifyMemoryIntentWithLLM('记住 X', null)).toBeNull();
    // chat() must NOT have been called in this case
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('sends the strict system prompt + user text to the LLM, then writes the parsed decision', async () => {
    mockChat.mockResolvedValueOnce({
      text: '<<memory>>{"content": "Alex 的生日是 6月14日", "type": "fact", "subject": "Alex", "predicate": "生日"}<</memory>>',
    });

    const out = await classifyMemoryIntentWithLLM('记住 Alex 的生日是 6月14日', STUB_RESOLVED);
    expect(out).not.toBeNull();
    expect(out!.content).toContain('Alex');
    expect(out!.content).toContain('6月14日');
    expect(out!.type).toBe('fact');
    expect(out!.subject).toBe('Alex');
    expect(out!.predicate).toBe('生日');

    // Inspect the call to chat(): must be a 2-message conversation
    // [strict system prompt, raw user text], with temperature 0 and
    // a small maxTokens so the call is cheap.
    //
    // v1.0.25 fix-llm-chat-params: business intent (deterministic
    // classification) now lives in the `chatParams` map, not the legacy
    // top-level `temperature` field. resolveChatParams() merges it with
    // model defaults; the chat() call surface receives the structured
    // map so it can be audited and merged.
    expect(mockChat).toHaveBeenCalledTimes(1);
    const arg = mockChat.mock.calls[0][0];
    expect(arg.messages).toHaveLength(2);
    expect(arg.messages[0].role).toBe('system');
    expect(arg.messages[0].content).toContain('memory-intent classifier');
    expect(arg.messages[0].content).toContain('<<not_memory>>');
    expect(arg.messages[1].role).toBe('user');
    expect(arg.messages[1].content).toBe('记住 Alex 的生日是 6月14日');
    expect(arg.chatParams?.temperature).toBe(0);
    expect(arg.chatParams?.max_tokens).toBeLessThanOrEqual(200);
  });

  it('returns null when the LLM says <<not_memory>> (not a memory write)', async () => {
    mockChat.mockResolvedValueOnce({ text: '<<not_memory>>' });
    const out = await classifyMemoryIntentWithLLM('帮我查一下明天上海天气', STUB_RESOLVED);
    expect(out).toBeNull();
  });

  it('returns null when the LLM returns garbage (no recognisable tag)', async () => {
    mockChat.mockResolvedValueOnce({ text: '我不太确定你想干什么' });
    const out = await classifyMemoryIntentWithLLM('remember something', STUB_RESOLVED);
    expect(out).toBeNull();
  });

  it('returns null when chat() throws (network / auth failure)', async () => {
    mockChat.mockRejectedValueOnce(new Error('network down'));
    const out = await classifyMemoryIntentWithLLM('记住 X', STUB_RESOLVED);
    // Must NOT propagate the error — the caller falls through to the
    // main CEO flow, so a transient LLM blip doesn't break chat.
    expect(out).toBeNull();
  });

  it('returns null when chat() does not resolve within the timeout window', async () => {
    // Simulate a hanging LLM: chat() returns a promise that never
    // resolves. The classifier must give up after the timeout and
    // return null so the caller can fall through.
    mockChat.mockImplementationOnce(
      () => new Promise(() => { /* never resolves */ }),
    );
    vi.useFakeTimers();
    const p = classifyMemoryIntentWithLLM('记住 X', STUB_RESOLVED);
    // Advance past the 3500ms timeout.
    await vi.advanceTimersByTimeAsync(4000);
    const out = await p;
    expect(out).toBeNull();
  });

  // ── plan 065 Δ118 ────────────────────────────────────────────────────
  // 上面那条只验了「主流程不再等」。**没验那次请求是否被中止** ——
  // 而这正是钱：超时后主流程继续走，sidecar 仍在生成、厂商仍在计费，
  // 且结果永远没人 await（还可能 unhandled rejection）。
  // 「收尾动作」≠「真中止」，与 Δ114/Δ115/Δ117 同一族。
  it('Δ118 ⭐ 超时必须真的中止那次 LLM 请求（只 resolve(null) 的话它还在烧 token）', async () => {
    let seenSignal: AbortSignal | undefined;
    mockChat.mockImplementationOnce((opts: { signal?: AbortSignal; timeoutMs?: number }) => {
      seenSignal = opts.signal;
      return new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const e = new Error('The operation was aborted');
          e.name = 'AbortError';
          reject(e);
        }, { once: true });
      });
    });
    vi.useFakeTimers();
    const p = classifyMemoryIntentWithLLM('记住 X', STUB_RESOLVED);
    await vi.advanceTimersByTimeAsync(4000);
    const out = await p;

    expect(out).toBeNull();
    expect(seenSignal, 'classify() 压根没收到 signal').toBeDefined();
    // 真正被验的是这条：请求被中止了，而不只是「主流程不等了」。
    expect(seenSignal?.aborted, '计时器只让主流程不等 ⇒ 请求还在飞、厂商还在计费').toBe(true);
  });

  it('Δ118 上游那个 fetch 自己也有预算（sidecar 侧没有第二道超时兜底）', async () => {
    // `pi-chat.ts` 里 timeout 零匹配、`launcher` 的 LlmChatRequest 也没有该字段
    // ⇒ 整条链上只有客户端的 AbortSignal.timeout 在设防。
    // 这里钉住：预算沿用调用方本来就假定的那 3.5s，不是新造的数字。
    let seenTimeout: number | undefined;
    mockChat.mockImplementationOnce((opts: { timeoutMs?: number }) => {
      seenTimeout = opts.timeoutMs;
      return Promise.resolve({ success: true, text: '<<not_memory>>' });
    });
    await classifyMemoryIntentWithLLM('记住 X', STUB_RESOLVED);

    expect(seenTimeout).toBe(3500);
  });
});
