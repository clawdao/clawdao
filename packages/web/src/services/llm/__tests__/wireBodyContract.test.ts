/**
 * plan 065 Δ181 —— **渲染层的词汇 ≠ wire 的词汇**，中间那一跳没人验。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `/api/llm/chat` 的对端是 sidecar。它的 `LlmChatRequest` **只声明并只解构
 * 顶层**的 `temperature` / `maxTokens`，而 `chatParams` 压根不在那张表里。
 * 客户端 `buildRequest` 却把一切都塞进 `chatParams`、**顶层一个都不填**
 * （实跑：`req.temperature === undefined`）。
 *
 * ⇒ 用户配的温度 / maxTokens **从来没有到达模型调用**；
 *   连自适应重试的 `adjust()` 也是空转 —— 它改 `chatParams`，
 *   那个字段在边界被丢弃 ⇒ **重试发出去的是逐字相同的请求**。
 *
 * ── 为什么 Δ155 的守卫没抓到 ────────────────────────────────────────
 * `llmChatFieldForwarding.test.ts` 的核心不变式是
 * 「**接口声明 ↔ 解构列表**逐字对齐」——那是**侧车内部自洽**。
 * 它没有回答「客户端往 body 里放的字段，侧车认不认」。
 * Δ155 补 `sessionId` 是**逐个字段手工补**的，**没把这条推广成不变式**。
 *
 * ── 本文件的做法 ────────────────────────────────────────────────────
 * ⭐ 直接**读真实的** `launcher.ts`（同一个仓），不抄清单 ——
 * 抄一份的代价是它会过期，而过期时**没有任何测试会红**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ProviderConfig } from '../catalog';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';
import { toWireBody, composeAttemptSignal } from '../retry';
import { CHAT_PARAM_ERROR_PATTERNS } from '../chatParams';
import { findSidecarRouteSource } from '../../../__tests__/helpers/find-sidecar-route-source';

const RETRY_SRC = path.resolve(__dirname, '..', 'retry.ts');
// __dirname = src/services/llm/__tests__ → 上溯三级到 src（落点枚举用）
const SRC_ROOT = path.resolve(__dirname, '../../..');
// ⭐⭐ 按**契约**找侧车实现（不认文件位置）⇒ 侧车路由搬家时守卫不用改。
const SIDECAR_LLM_ROUTE = findSidecarRouteSource("app.post('/api/llm/chat'");

const provider: ProviderConfig = {
  id: 'row-id-not-wire-id',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/v1',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
};

const base = (chatParams: Record<string, unknown>) => ({
  provider,
  model: 'MiniMax-M3',
  messages: [{ role: 'user' as const, content: '嗨' }],
  chatParams,
});

/** 从 `const { … } = body;` 抽出侧车真正解构的顶层字段。 */
function sidecarDestructured(src: string): string[] {
  const at = src.indexOf("app.post('/api/llm/chat'");
  expect(at, 'sidecar 路由被改名/移动了 —— 先确认再改这条测试').toBeGreaterThan(-1);
  const seg = src.slice(at, at + 2000);
  const m = seg.match(/const\s*\{([^}]+)\}\s*=\s*body\s*;/);
  expect(m, '读不到 /api/llm/chat 的解构语句').not.toBeNull();
  return (m as RegExpMatchArray)[1]
    .split(',')
    .map(s => s.split(':')[0].trim())
    .filter(s => /^[A-Za-z_$][\w$]*$/.test(s));
}

/**
 * ⭐ 客户端 body 里**侧车不转发**的字段，逐个登记理由。
 *
 * 存在的意义与账本 `DELIBERATELY_UNMAPPED` 一样：逼你把
 * 「**知道会丢**」记成一个**决定**，而不是「忘了」。
 * 谁哪天把它们接通了，下面那条会红，提示重新评估语义
 * （特别是 `chatParams`：接通之后 `toWireBody` 的派生就该退休）。
 */
const REGISTERED_DROPS: Record<string, string> = {
  chatParams:
    '侧车只解构顶层 temperature/maxTokens（Δ181）。它是渲染层的词汇，'
    + '只有 temperature / max_tokens 靠 toWireBody 派生出的顶层字段生效；'
    + '其余键在这条路上无槽位（已登记的能力缺口）',
  disableAdaptiveRetry:
    '纯客户端开关：callWithAdaptiveRetry 在**发送前**读它决定要不要重试，'
    + '侧车从头到尾不需要知道。发出去只是无害冗余',
};

describe('Δ181 跨仓字段契约：客户端 body ↔ 侧车解构列表', () => {
  // ⭐ 找不到就是**硬失败**（helper 本身会抛）⇒ 不会读到空串而假绿
  const sidecar = stripComments(SIDECAR_LLM_ROUTE.src);

  it('⚠️ 防空抽 + 防下溢：侧车源码读得到，且提取逻辑能抽出已知字段', () => {
    expect(
      existsSync(SIDECAR_LLM_ROUTE.abs),
      `读不到侧车源码：${SIDECAR_LLM_ROUTE.abs} —— 路径漂了，先确认再改这条测试`,
    ).toBe(true);

    const destr = sidecarDestructured(sidecar);
    expect(destr.length, `解构列表提取为空：${JSON.stringify(destr)}`).toBeGreaterThan(5);
    // 反向对照：拿**已知为真**的字段当基准。它都提不出 ⇒ 提取逻辑坏了，
    // 而不是「字段真的不在」。
    for (const known of ['provider', 'idempotencyKey', 'sessionId']) {
      expect(destr, `提取逻辑坏了：连已知的 ${known} 都没抽到`).toContain(known);
    }
  });

  it('⚠️ 破坏点：客户端放的每个顶层字段，侧车要么转发、要么被显式登记为丢弃', () => {
    const destr = sidecarDestructured(sidecar);
    // 客户端 `buildRequest` + `buildRoutedRequest` 实际放进 body 的顶层键。
    const body = toWireBody({
      provider: 'openai',
      model: 'm',
      messages: [],
      chatParams: { temperature: 0.5, max_tokens: 10 },
    });

    const unexplained = Object.keys(body).filter(
      k => !destr.includes(k) && !(k in REGISTERED_DROPS),
    );
    expect(
      unexplained,
      `这些字段客户端会发、侧车**既不解构也不转发**，会在边界上被静默丢弃：`
      + `${JSON.stringify(unexplained)} —— 要么在侧车补槽位，要么登记进 `
      + 'REGISTERED_DROPS 并写明理由',
    ).toEqual([]);

    // ⭐ 防「把所有字段都登记成丢弃」：被转发的字段不得出现在登记里。
    for (const forwarded of ['provider', 'model', 'messages']) {
      expect(
        REGISTERED_DROPS,
        `${forwarded} 明明是侧车转发的字段，却登记成「会被丢弃」`,
      ).not.toHaveProperty(forwarded);
    }
  });

  it('⚠️ 登记必须写明理由 —— 空理由会让下一个人以为可以随便加', () => {
    for (const [ field, why ] of Object.entries(REGISTERED_DROPS)) {
      expect(why, `${field} 缺理由`).toBeTruthy();
      expect(why.length, `${field} 的理由太短`).toBeGreaterThan(10);
    }
  });

  it('⏭️ 边界钉：已登记「无槽位」的键，此刻必须**仍然**没被映射到顶层', () => {
    // ⭐ 这是**缺口登记**的可执行形式（Δ153 的做法）：这些键在
    //   `/api/llm/chat` 上没有槽位。谁哪天接上了，这条会红，
    //   并提示「缺口已关闭，去更新登记并**重新评估语义**」。
    const body = toWireBody({
      provider: 'openai',
      model: 'm',
      messages: [],
      chatParams: {
        'reasoning.effort': 'low',
        'thinking.budget_tokens': 1024,
        top_p: 0.9,
        seed: 7,
        stop_sequences: ['STOP'],
        response_format: { type: 'json_object' },
        tools: [{ type: 'function', function: { name: 'x' } }],
      },
    });
    for (const key of [
      'reasoningEffort', 'thinking', 'top_p', 'seed',
      'stop_sequences', 'response_format', 'tools', 'tool_choice',
    ]) {
      expect(
        body,
        `${key} 出现在顶层了 —— 缺口已关闭：去更新 REGISTERED_DROPS 并**重新评估语义**，`
        + '同时检查 toWireBody 是否该退休',
      ).not.toHaveProperty(key);
    }
  });
});

describe('Δ181 toWireBody：顶层 temperature / maxTokens 的派生', () => {
  it('⭐ chatParams.temperature 必须变成顶层 temperature', () => {
    const body = toWireBody({
      provider: 'openai', model: 'm', messages: [], chatParams: { temperature: 0.37 },
    });
    expect(body.temperature, '用户配的温度没有到达 wire').toBe(0.37);
  });

  it('⭐ chatParams.max_tokens 必须变成顶层 maxTokens', () => {
    const body = toWireBody({
      provider: 'openai', model: 'm', messages: [], chatParams: { max_tokens: 1234 },
    });
    expect(body.maxTokens, '用户配的 maxTokens 没有到达 wire').toBe(1234);
  });

  it('⭐⭐ 防下溢：temperature 0 是**合法**值（确定性），不得按真值过滤掉', () => {
    // `if (params.temperature)` 这种写法会把 0 静默丢掉 ——
    // 而「温度 0」恰恰是最常用的确定性设置。
    const body = toWireBody({
      provider: 'openai', model: 'm', messages: [], chatParams: { temperature: 0 },
    });
    expect(body, 'temperature=0 被当成「没设」丢掉了').toHaveProperty('temperature', 0);
  });

  it('⭐ 反向对照：没配时顶层**不得**出现该键（别发 `undefined` 冒充已设）', () => {
    const body = toWireBody({ provider: 'openai', model: 'm', messages: [], chatParams: {} });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('maxTokens');
    const bare = toWireBody({ provider: 'openai', model: 'm', messages: [] });
    expect(bare).not.toHaveProperty('temperature');
  });

  it('非数值不得污染 wire（厂商拿到字符串温度比没有更糟）', () => {
    const body = toWireBody({
      provider: 'openai',
      model: 'm',
      messages: [],
      chatParams: { temperature: 'hot', max_tokens: null },
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('maxTokens');
  });

  it('边界钉：`max_completion_tokens` 是网关给第三方客户端的口径，本仓不映射', () => {
    // 侧车只有一个 `maxTokens` 槽；`max_completion_tokens` 是
    // `toInternalRequest` 为**外部** OpenAI 兼容客户端准备的。
    // 客户端自己产出的键是 `max_tokens` ⇒ 不在这里猜着多认一个。
    const body = toWireBody({
      provider: 'openai', model: 'm', messages: [], chatParams: { max_completion_tokens: 99 },
    });
    expect(body).not.toHaveProperty('maxTokens');
  });

  it('body 其余字段原样保留（派生只增不减）', () => {
    const body = toWireBody({
      provider: 'openai',
      model: 'm',
      messages: [{ role: 'user', content: '嗨' }],
      chatParams: { temperature: 1 },
      idempotencyKey: 'k-1',
      sessionId: 'clawdao:ceo:x',
    });
    expect(body.provider).toBe('openai');
    expect(body.model).toBe('m');
    expect(body.messages).toEqual([{ role: 'user', content: '嗨' }]);
    expect(body.chatParams, 'chatParams 本身不能被派生过程抹掉').toEqual({ temperature: 1 });
    expect(body.idempotencyKey).toBe('k-1');
    expect(body.sessionId).toBe('clawdao:ceo:x');
  });
});

describe('Δ181 跨跳：重试调整后的参数必须真的改变下一次 attempt 的请求体', () => {
  beforeEach(() => fetchWithAuthMock.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('⭐⭐ 第一次 0.3、第二次 1（`pattern.adjust` 的效果必须到达 wire）', async () => {
    // ⚠️ 这条是**跨跳**不变式：每跳各自「接上了」不等于参数真的改了。
    //   若在 `buildRequest` 里填一次顶层值，重试就会发**同一个** 0.3 ——
    //   而那次重试的意义恰恰是「厂商嫌温度不对，改成 1 再试」。
    const text = 'temperature must be 1 for this model';
    expect(
      CHAT_PARAM_ERROR_PATTERNS.some(p => p.match.test(text)),
      '夹具正文没命中任何 pattern ⇒ 本条会因「没重试」而空跑。换个正文。',
    ).toBe(true);

    fetchWithAuthMock.mockImplementation(async () => ({
      ok: false,
      status: 400,
      json: async () => ({}),
      text: async () => text,
    } as unknown as Response));

    try {
      await llmClient.chat(base({ temperature: 0.3 }) as never);
    } catch {
      /* 预期失败 */
    }

    expect(
      fetchWithAuthMock.mock.calls.length,
      '正文命中了 pattern 却没重试 ⇒ 先怀疑 pattern 匹配，再怀疑本守卫',
    ).toBeGreaterThan(1);

    const bodies = fetchWithAuthMock.mock.calls.map(
      c => JSON.parse((c[1] as { body: string }).body),
    );
    expect(bodies[0].temperature, '第一次 attempt 应带用户原值').toBe(0.3);
    expect(
      bodies[1].temperature,
      '第二次 attempt 仍带旧温度 ⇒ adjust 只改了 chatParams，顶层没跟着变 ⇒ '
      + '「调整后重试」在 wire 上是空转',
    ).toBe(1);
  });
});

describe('Δ182 落点枚举：每一个打 `/api/llm/chat` 的地方都得走 `toWireBody`', () => {
  // ⚠️ Δ181 只改了 `callGatewayOnce`（**非流式**）那一条，而 `streamChat`
  //   （**主路径**）是**自己发 fetch** 的，body 是裸的 `JSON.stringify({...routed})`
  //   ⇒ 参数在用户实际走的流式聊天里依然到不了模型。
  //   **同类形状**：Δ117 找到 `chat()` 丢 signal 而 `streamChat` 正常。
  // ⇒ 判据固定成：**「我修了 A 路径」≠「我修了这条能力」，必须枚举全部落点。**

  /**
   * 抽出**每一个**落点的 `body:` 表达式。
   *
   * ⚠️ 必须是**逐落点**而不是逐文件：在已经用过 `toWireBody` 的文件里
   * 再加一个裸落点，文件粒度的守卫会放过去 —— 而那正是最可能发生的事。
   * 每个 marker 之后的 800 字窗口内取**第一个** `body:`，再截 220 字。
   * 找不到 `body:` 时返回一个哨兵 ⇒ **失败关闭**，不静默放过。
   */
  function bodyExprsIn(src: string): string[] {
    const out: string[] = [];
    let from = 0;
    for (;;) {
      const m = src.indexOf("fetchWithAuth('/api/llm/chat'", from);
      if (m === -1) break;
      const win = src.slice(m, m + 800);
      const b = win.indexOf('body:');
      out.push(b === -1 ? '<窗口内找不到 body:>' : win.slice(b, b + 220));
      from = m + 1;
    }
    return out;
  }

  /** 全仓所有**真的**打这个端点的落点，及其 body 表达式。 */
  function callSites(): Array<{ file: string; body: string }> {
    const out: Array<{ file: string; body: string }> = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== 'node_modules' && name !== '__tests__') walk(p);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name)) continue;
        // 剥注释后再找：注释里提到端点的不算落点（Δ180 起的老规矩）。
        const src = stripComments(readFileSync(p, 'utf-8'));
        for (const body of bodyExprsIn(src)) out.push({ file: p, body });
      }
    };
    walk(SRC_ROOT);
    return out;
  }

  it('⚠️ 防空抽：落点集合非空、且每个 body 表达式都真的抽出来了', () => {
    const sites = callSites();
    expect(
      sites.length,
      '扫不到打 /api/llm/chat 的落点 —— 提取逻辑或路径漂了，先确认再改这条测试',
    ).toBeGreaterThanOrEqual(2);
    for (const s of sites) {
      expect(
        s.body,
        `${path.relative(SRC_ROOT, s.file)}：800 字窗口内找不到 body: ⇒ `
        + '提取失败，**不许**当成通过',
      ).toContain('JSON.stringify');
    }
  });

  it('⚠️ 破坏点：每一个落点的 body 都必须经过 `toWireBody`（**逐落点**）', () => {
    const offenders = callSites()
      .filter(s => !s.body.includes('toWireBody('))
      .map(s => `${path.relative(SRC_ROOT, s.file)}: ${s.body.split('\n')[0].trim()}`);
    expect(
      offenders,
      '这些落点直接 `JSON.stringify(req)` ⇒ 顶层 temperature/maxTokens 被丢掉，'
      + '用户配的参数对这条路径不生效。改走 toWireBody。',
    ).toEqual([]);
  });

  it('⭐ 行为钉：streamChat（主路径）的请求体必须带顶层 temperature', async () => {
    // ⭐ 这条是**行为**证据，不是源码扫描 —— 扫描只能证明「写了 toWireBody」，
    //   证明不了它真的落在了 body 里（Δ180 接线教训：符号被用到 ≠ 用对位置）。
    // SSE 方言（`client.ts` 解析器）：每帧的 `data:` 行是一个
    // `{ event: 'chat' | 'usage' | 'error' | 'finish', data }`。
    const sse = [
      'data: {"event":"chat","data":"好"}',
      '',
      'data: {"event":"finish","data":{}}',
      '',
      '',
    ].join('\n');
    const res = new Response(sse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
    fetchWithAuthMock.mockResolvedValue(res);

    await llmClient.streamChat({
      ...base({ temperature: 0.3, max_tokens: 640 }) as never,
      onChunk: () => {},
    } as never);

    const call = fetchWithAuthMock.mock.calls.find(c => c[0] === '/api/llm/chat');
    expect(call, '没有发出 /api/llm/chat 请求').toBeDefined();
    const body = JSON.parse((call![1] as { body: string }).body);
    expect(body.stream, '流式请求必须带 stream: true').toBe(true);
    expect(
      body.temperature,
      '⭐ 主路径（流式）的请求体里没有顶层 temperature ⇒ Δ181 的修复只落在降级支上',
    ).toBe(0.3);
    expect(body.maxTokens, '主路径的请求体里没有顶层 maxTokens').toBe(640);
  });
});

describe('Δ181 接线', () => {
  const code = stripComments(readFileSync(RETRY_SRC, 'utf-8'));

  it('⚠️ 防空抽：发送点必须真的走 `toWireBody`（不是 `JSON.stringify(req)`）', () => {
    // 防下溢 + 接线方向：把 `toWireBody(req)` 换回 `req` 会让上面整条跨跳失效。
    expect(code, 'fetch 的 body 不再走 toWireBody ⇒ 顶层 temperature/maxTokens 又没了')
      .toMatch(/body: JSON\.stringify\(toWireBody\(req\)\)/);
  });

  it('composeAttemptSignal 仍是本文件唯一造 signal 的地方（别新造第二条）', () => {
    expect(code, 'composeAttemptSignal 被移走了 —— 先确认再改这条').toMatch(
      /composeAttemptSignal\(timeoutMs, callerSignal\)/,
    );
  });
});
