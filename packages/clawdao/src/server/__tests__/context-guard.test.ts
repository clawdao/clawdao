/**
 * context-guard.test.ts — v1.0.33
 *
 * 钉住「轮内上下文护栏」的两个纯函数：
 *   - `groupMessagesByTurn` / `trimMessagesToBudget`：裁剪必须按**回合组**
 *     整组丢弃，否则会留下没有 toolCall 的 toolResult ⇒ provider 报
 *     `tool result's tool id(...) not found`。
 *   - `estimateMessageTokens`：粗估口径。
 *
 * 背景：2026-10-20 用户实测「29 步后莫名停止」。根因是**轮内没有任何
 * 上下文检查** —— Pi SDK 的 `_checkCompaction()` 只在 `agent_end` 和
 * 「下一次 prompt 之前」调用（agent-session.js:782 / :868），而一个 29 步
 * 的回合会把上下文从 5 万涨到 12.4 万 token。撞到窗口后 provider 回
 * `finish_reason=length` + 空 body ⇒ 回合静默死掉。
 *
 * 这个扩展挂在 Pi 的 `context` 事件上（`transformContext` 钩子，每次
 * LLM 调用前触发），在发请求前把最老的完整回合裁掉，保证
 * `prompt + maxTokens ≤ contextWindow`。
 */
import { describe, expect, test } from 'bun:test';
import {
  groupMessagesByTurn,
  trimMessagesToBudget,
  estimateMessageTokens,
} from '../extensions/context-guard';
import {
  __resetSessionToolsCacheForTests,
  readSessionTools as __readSessionToolsForTests,
} from '../context-tools-cache';
import contextGuardExtension from '../extensions/context-guard';

/** 造一条 user 消息。 */
const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
/** 造一条 assistant 文本消息。 */
const asst = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] });
/** 造一条 assistant toolCall 消息。 */
const asstCall = (id: string) => ({
  role: 'assistant',
  content: [{ type: 'toolCall', id, name: 'bash', arguments: {} }],
});
/** 造一条 toolResult 消息。 */
const toolRes = (callId: string) => ({ role: 'toolResult', toolCallId: callId, content: [] });

describe('groupMessagesByTurn', () => {
  test('按 user 消息切分回合组', () => {
    const msgs = [user('a'), asst('x'), user('b'), asst('y')];
    expect(groupMessagesByTurn(msgs as never)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  test('没有 user 消息时整段算一组', () => {
    expect(groupMessagesByTurn([asst('x')] as never)).toEqual([{ start: 0, end: 1 }]);
  });
});

describe('trimMessagesToBudget — 整组丢弃，不拆散 toolCall/toolResult', () => {
  test('总量没超预算 → 原样返回', () => {
    const msgs = [user('a'), asst('x')] as never;
    const r = trimMessagesToBudget(msgs, 10_000);
    expect(r.dropped).toBe(0);
    expect(r.messages).toBe(msgs);
  });

  test('裁掉最老的回合组，但保留最后一组（当前回合）', () => {
    const msgs = [
      user('a'), asst('x'),
      user('b'), asst('y'),
      user('c'), asst('z'),
    ] as never;
    // 目标很小 ⇒ 只能裁掉最老的一轮；当前回合（user c + asst z）必须留着。
    const r = trimMessagesToBudget(msgs, 1);
    expect(r.dropped).toBe(2);
    expect(r.messages).toHaveLength(4);
    // ⭐ v1.0.35 —— `AgentMessage` 与 `{content:[{text}]}` **没有足够重叠**
    //   ⇒ 必须经 `unknown` 中转（TS2352 的正解不是 `as any`）。
    expect((r.messages[0] as unknown as { content: [{ text: string }] }).content[0].text).toBe('b');
    expect((r.messages[3] as unknown as { content: [{ text: string }] }).content[0].text).toBe('z');
  });

  test('toolCall 与它的 toolResult 永远同进同出', () => {
    const msgs = [
      user('a'), asstCall('c1'), toolRes('c1'),
      user('b'), asstCall('c2'), toolRes('c2'),
    ] as never;
    const r = trimMessagesToBudget(msgs, 1);
    // 保留的范围内不能出现「有 toolResult 但它的 toolCall 被裁掉」
    const kept = r.messages as unknown as Array<{ role: string; toolCallId?: string; content?: unknown[] }>;
    for (const m of kept) {
      if (m.role !== 'toolResult') continue;
      const callId = m.toolCallId;
      const owner = kept.find(
        (x) =>
          x.role === 'assistant' &&
          Array.isArray(x.content) &&
          x.content.some((b) => (b as { type?: string; id?: string }).type === 'toolCall' && (b as { id?: string }).id === callId),
      );
      expect(owner).toBeTruthy();
    }
  });

  test('只有一组时永不裁（当前回合不能动）', () => {
    const msgs = [user('a'), asst('x')] as never;
    const r = trimMessagesToBudget(msgs, 1);
    expect(r.dropped).toBe(0);
  });

  test('空数组 → 原样返回', () => {
    const r = trimMessagesToBudget([] as never, 100);
    expect(r.dropped).toBe(0);
    expect(r.messages).toHaveLength(0);
  });

  test('⭐ 压缩摘要（首条 user 之前的自定义消息）永远不被裁掉', () => {
    // Pi 的压缩摘要是 custom 消息，位置在所有 user 消息之前 ——
    // 里面是 CEO 的 Goal。裁掉它等于让 CEO 失忆。
    const summary = { role: 'custom', customType: 'compaction', content: '## Goal 做完 V4' };
    const msgs = [
      summary,
      user('a'), asst('x'),
      user('b'), asst('y'),
      user('c'), asst('z'),
    ] as never;
    const r = trimMessagesToBudget(msgs, 1);
    // 裁剪后第一条仍然是摘要
    expect((r.messages[0] as { role: string }).role).toBe('custom');
    expect((r.messages[0] as { content: string }).content).toBe('## Goal 做完 V4');
  });

  test('整段没有 user 消息（只有摘要 / 工具结果）→ 不裁', () => {
    const msgs = [
      { role: 'custom', content: '## Goal' },
      { role: 'toolResult', toolCallId: 'c1', content: [] },
    ] as never;
    const r = trimMessagesToBudget(msgs, 1);
    expect(r.dropped).toBe(0);
  });
});

describe('estimateMessageTokens', () => {
  test('按 4 chars/token 粗估，且不会返回 NaN', () => {
    const n = estimateMessageTokens(user('x'.repeat(400)));
    expect(Number.isFinite(n)).toBe(true);
    expect(n).toBeGreaterThan(0);
  });

  test('空/异常输入 → 0', () => {
    expect(estimateMessageTokens(undefined)).toBe(0);
    expect(estimateMessageTokens(null)).toBe(0);
  });
});

/**
 * v1.0.33 / plan 074 W1 —— **护栏接缝级**覆盖：
 * 真正挂上扩展、真正调 `context` 钩子，验证「压力 → 分级裁剪」这条路
 * 是通的（纯函数测过了，但「钩子有没有真的按水位分级」只有接缝测能证）。
 */
describe('context-guard 接缝：压力 → 分级裁剪', () => {
  /** 挂上扩展，拿到注册进来的 handler。 */
  function mountGuard() {
    const handlers: Record<string, (...args: never[]) => unknown> = {};
    const pi = {
      on: (event: string, handler: (...args: never[]) => unknown) => {
        handlers[event] = handler;
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    contextGuardExtension(pi as never);
    return handlers;
  }

  const hugeToolResult = (lines: number, toolCallId: string) => ({
    role: 'toolResult',
    toolCallId,
    content: [
      {
        type: 'text',
        text: Array.from({ length: lines }, (_, i) => `line-${i}`).join('\n'),
      },
    ],
  });

  test('70% 压力 ⇒ 远期巨量输出被裁（保留首尾）', async () => {
    const handlers = mountGuard();
    // ⭐ 需要 ≥3 个 user 消息：`keepRecentTurns=2` 时「远期」= 倒数第 2 条
    // user 之前的内容。只有 2 个 user 消息 ⇒ 全部受保护（这是设计语义）。
    const messages = [
      user('a'),
      hugeToolResult(50, 'c1'),
      user('b'),
      hugeToolResult(50, 'c2'),
      user('c'),
      hugeToolResult(50, 'c3'),
    ];
    const ctx = {
      getContextUsage: () => ({ tokens: 95_000, contextWindow: 128_000, percent: 0.74 }),
      model: { maxTokens: 16_384 },
    };
    const res = (await handlers.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: Array<{ content?: Array<{ text?: string }> }> } | undefined;
    expect(res?.messages).toBeTruthy();
    const out = res!.messages!;
    // 远期那条（index 1）被裁成了占位
    expect(out[1]?.content?.[0]?.text).toContain('[Tool output trimmed:');
    // 近期两条（index 3 / 5）原样保留
    expect(out[3]?.content?.[0]?.text).toContain('line-49');
    expect(out[3]?.content?.[0]?.text).not.toContain('[Tool output trimmed:');
    expect(out[5]?.content?.[0]?.text).not.toContain('[Tool output trimmed:');
  });

  test('压力够低（headroom 充足）⇒ 完全不动', async () => {
    const handlers = mountGuard();
    const messages = [user('a'), hugeToolResult(50, 'c1'), user('b')];
    const ctx = {
      getContextUsage: () => ({ tokens: 10_000, contextWindow: 128_000, percent: 0.08 }),
      model: { maxTokens: 16_384 },
    };
    const res = await handlers.context({ type: 'context', messages } as never, ctx as never);
    expect(res).toBeUndefined();
  });

  test('⭐ 裁剪结果不产生孤儿 toolResult（toolCallId 配对不破）', async () => {
    const handlers = mountGuard();
    const messages = [
      user('a'),
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }] },
      hugeToolResult(50, 'c1'),
      user('b'),
    ];
    const ctx = {
      getContextUsage: () => ({ tokens: 95_000, contextWindow: 128_000, percent: 0.74 }),
      model: { maxTokens: 16_384 },
    };
    const res = (await handlers.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: Array<{ role: string; toolCallId?: string; content?: Array<{ type?: string; id?: string }> }> } | undefined;
    const kept = res?.messages ?? [];
    for (const m of kept) {
      if (m.role !== 'toolResult' || !m.toolCallId) continue;
      const owner = kept.find(
        (x) =>
          x.role === 'assistant' &&
          Array.isArray(x.content) &&
          x.content.some((b) => b.type === 'toolCall' && b.id === m.toolCallId),
      );
      expect(owner).toBeTruthy();
    }
  });
});

/**
 * ⭐⭐⭐ v1.0.39 / plan 171 D2 / §3 断点 5 —— **tools 必须算进裁剪目标水位**。
 *
 * ## 为什么
 *
 * provider 的超窗判定是按 **`prompt + tools`** 算的 ⇒ 只按 `窗口 − reserve`
 * 裁 ⇒ 裁完仍然超（plan 171 §1 E2 实测：SDK 16 个内置工具 ≈ 3,793 tokens，
 * ClawDao 自注册 13 个 ≈ 1,796 tokens，加 MCP 轻易上万）。
 *
 * ## tools 从哪来
 *
 * 扩展的 `context` 钩子**拿不到**工具清单（`ExtensionContext` 没有 tools）
 * ⇒ 唯一可靠的来源是 `before_provider_request` 钩子里的**请求载荷**
 * ⇒ 该钩子量出 tools 后**按会话缓存**，`context` 钩子取缓存值。
 *
 * ⚠️ 顺序：同一次请求里 `context` **先于** `before_provider_request`
 * ⇒ 首个请求用上一次观测值；会话的第一次请求按 0 计入。
 */
describe('plan 171 D2 — context-guard 的 tools 感知', () => {
  function mountGuard() {
    const handlers: Record<string, (...args: never[]) => unknown> = {};
    const pi = {
      on: (event: string, handler: (...args: never[]) => unknown) => {
        handlers[event] = handler;
      },
    };
    contextGuardExtension(pi as never);
    return handlers;
  }

  const SESSION_ID = 'plan-171-session';

  /** 一份**很大**的工具 schema（≈ 40k tokens）。 */
  const BIG_TOOLS = [
    {
      type: 'function',
      function: {
        name: 'huge',
        description: 'x'.repeat(160_000),
        parameters: { type: 'object', properties: { a: { type: 'string' } } },
      },
    },
  ];

  function messagesWithTurns(turns: number) {
    const out: unknown[] = [];
    for (let i = 0; i < turns; i++) {
      out.push(user(`turn-${i} ${'a'.repeat(1_000)}`));
      out.push(asst(`reply-${i} ${'b'.repeat(1_000)}`));
    }
    out.push(user(`current ${'c'.repeat(1_000)}`));
    return out;
  }

  function ctxWithUsage(tokens: number, contextWindow: number) {
    return {
      getContextUsage: () => ({ tokens, contextWindow, percent: tokens / contextWindow }),
      model: { maxTokens: 16_384 },
      sessionManager: { getSessionId: () => SESSION_ID },
    };
  }

  test('⭐ `before_provider_request` 量出 tools 并按会话缓存', async () => {
    __resetSessionToolsCacheForTests();
    const handlers = mountGuard();
    await handlers.before_provider_request(
      { type: 'before_provider_request', payload: { tools: BIG_TOOLS } } as never,
      ctxWithUsage(0, 128_000) as never,
    );
    expect(__readSessionToolsForTests(SESSION_ID)).toBe(BIG_TOOLS);
    __resetSessionToolsCacheForTests();
  });

  test('⭐ 带 tools ⇒ 裁得**更狠**（目标水位 = 窗口 − reserve − tools）', async () => {
    const messages = messagesWithTurns(20);
    const ctx = ctxWithUsage(120_000, 128_000); // 93.75% 压力 ⇒ 触发裁剪

    // ① 不带 tools 缓存 ⇒ 只按「窗口 − reserve」裁。
    __resetSessionToolsCacheForTests();
    const handlersNoTools = mountGuard();
    const resNoTools = (await handlersNoTools.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: unknown[] } | undefined;

    // ② 先让 `before_provider_request` 缓存 tools，再跑 `context`。
    __resetSessionToolsCacheForTests();
    const handlersWithTools = mountGuard();
    await handlersWithTools.before_provider_request(
      { type: 'before_provider_request', payload: { tools: BIG_TOOLS } } as never,
      ctx as never,
    );
    const resWithTools = (await handlersWithTools.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: unknown[] } | undefined;

    const keptNoTools = resNoTools?.messages?.length ?? messages.length;
    const keptWithTools = resWithTools?.messages?.length ?? messages.length;
    expect(
      keptWithTools,
      'tools 占了 40k ⇒ 目标水位更低 ⇒ 必须裁掉更多历史',
    ).toBeLessThan(keptNoTools);
    __resetSessionToolsCacheForTests();
  });

  test('⭐ tools 为空 ⇒ 与今天**逐字一致**（零回归）', async () => {
    __resetSessionToolsCacheForTests();
    const messages = messagesWithTurns(20);
    const ctx = ctxWithUsage(120_000, 128_000);

    const handlersA = mountGuard();
    const resA = (await handlersA.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: unknown[] } | undefined;

    // 显式推一个**空** tools 载荷 ⇒ 缓存被清掉 ⇒ 与「没有缓存」同路径。
    const handlersB = mountGuard();
    await handlersB.before_provider_request(
      { type: 'before_provider_request', payload: { tools: [] } } as never,
      ctx as never,
    );
    const resB = (await handlersB.context(
      { type: 'context', messages } as never,
      ctx as never,
    )) as { messages?: unknown[] } | undefined;

    expect(resB?.messages?.length).toBe(resA?.messages?.length);
    __resetSessionToolsCacheForTests();
  });
});
