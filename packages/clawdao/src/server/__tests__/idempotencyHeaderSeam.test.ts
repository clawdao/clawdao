/**
 * sidecar 接缝测试：官方网关幂等键从 `ChatOptions` 到 **HTTP 头** 的最后一跳
 * （clawdao plan 065 §0.0 Δ49）。
 *
 * ── 为什么单独测这个接缝 ────────────────────────────────────────────────
 * 幂等键的完整链路有 5 跳：
 *   1. 渲染层 `client.ts`  只对官方网关生成键      → 有测试（gatewayIdempotency.test.ts）
 *   2. 渲染层 → sidecar    放在 **JSON body** 里    → 由 1 覆盖
 *   3. sidecar `launcher`  body.idempotencyKey 透传 → **无测试**
 *   4. sidecar `pi-chat`   opts → `x-idempotency-key` 头 → **无测试** ← 本文件
 *   5. ddn-hub `openaiCompat` 读头                 → 有测试（officialGatewayChat.e2e.test.js）
 *
 * 中间这两跳此前**完全裸奔**：把 `launcher.ts` 的字段名改掉、把 `pi-chat.ts`
 * 那一行删掉，**所有测试照样全绿**，而生产上幂等功能静默失效 ——
 * 唯一症状是「用户重试被重复扣费」，且没有任何地方报错。
 *
 * 这就是分层测试的固有盲区：每一层都测了「我收到了参数」，
 * 没人测「参数真的变成了线上的那个头」。
 *
 * 本文件钉的是第 4 跳 —— 它是**唯一真正创建 HTTP 头**的地方。
 * 第 3 跳（launcher）：`launcher.ts` 的 Hono `app` 没有导出，**导入即启动服务**，
 * 所以拿不到行为级测试。Δ57 补了一个**静态文本守卫**（见文件末尾的 describe），
 * 它只保证「`body.idempotencyKey` 这一跳的文字还在」，**不等于**行为验证。
 * 要真正行为级覆盖，得先让 launcher 可安全 import ——
 * 而 `main()` 是模块加载时无条件执行的（文件最后一行 `main().catch(...)`），
 * 给它加 `import.meta.main` 守卫的判错后果是**整个 sidecar 起不来**，
 * 收益（给一个当前已验证正确的跳转补行为测试）远不抵这个风险。**故意不做。**
 *
 * 运行：`bun test src/__tests__/idempotencyHeaderSeam.test.ts`（在 agent-server 根目录）
 */
import { describe, expect, test, mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { findRouteSource } from './helpers/find-route-source';

/** 抓 `streamSimple` 真正收到的第三个参数。 */
let captured: Record<string, any> | null = null;

const MODEL = {
  id: 'gpt-4o',
  api: 'openai-completions',
  provider: 'ddn-official',
  baseUrl: 'https://ddn.test/v1',
  name: 'gpt-4o',
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 8192,
};

/** 一个「成功结束」的事件流，形状对齐 pi-ai 的 done 事件。 */
function doneStream() {
  return (async function* () {
    yield {
      type: 'done',
      reason: 'stop',
      message: { role: 'assistant', content: [], usage: { input: 10, output: 5, totalTokens: 15 } },
    };
  })();
}

mock.module('@earendil-works/pi-ai/compat', () => ({
  registerBuiltInApiProviders: () => {},
  getModel: () => MODEL,
  getModels: () => [MODEL],
  getApiProvider: () => ({
    streamSimple: (_model: unknown, _ctx: unknown, opts: Record<string, any>) => {
      captured = opts;
      return doneStream();
    },
  }),
}));

const { chat, streamChat } = await import('../pi-chat');
type ChatOptions = import('../pi-chat').ChatOptions;

/**
 * ⭐ v1.0.35 —— `BASE` 必须**显式**标注成 `ChatOptions`。
 *
 * ⚠️ 不标注 ⇒ `role: 'user'` 会被**拓宽**成 `string` ⇒ 与
 * `messages[].role` 的字面量联合 `'user' | 'assistant' | 'system'` 不兼容。
 */
const BASE: ChatOptions = {
  provider: 'ddn-official',
  model: 'gpt-4o',
  messages: [ { role: 'user', content: 'hi' } ],
};

/**
 * ⭐ v1.0.35 —— 读抓到的参数**必须走函数**（TS 的控制流分析看不见闭包里的赋值
 * ⇒ `captured` 会被窄化成 `null` ⇒ `captured?.headers` 变成 `never`）。
 */
function capturedOpts(): Record<string, any> | undefined {
  return captured ?? undefined;
}

describe('幂等键 → x-idempotency-key 头（chat）', () => {
  test('给了键 → 头里带上，值原样透传', async () => {
    captured = null;
    const res = await chat({ ...BASE, idempotencyKey: 'call-abc-123' });
    expect(res.success).toBe(true);
    // 破坏①：不传 headers / 传错头名 → 本条会红。
    //   头名必须是 `x-idempotency-key`（服务端 ctx.get 的大小写不敏感，
    //   但拼错就等于没发）。
    expect(capturedOpts()?.headers).toEqual({ 'x-idempotency-key': 'call-abc-123' });
  });

  test('不给键 → **完全不发**这个头（undefined，不是 {}）', async () => {
    captured = null;
    await chat({ ...BASE });
    // 破坏②：改成 `headers: {}` → 本条会红。
    //   发一个空对象等于「声明我支持这个头但没值」，
    //   第三方厂商那边会看到一个我们凭空多出来的头。
    //   官方网关也拿不到键，会退化成随机 requestId ——
    //   行为上碰巧正确，但白白引入「看起来有、实际没生效」的状态。
    expect(capturedOpts()?.headers).toBeUndefined();
  });

  test('空串键 → 同样不发（空串是 falsy）', async () => {
    captured = null;
    await chat({ ...BASE, idempotencyKey: '' });
    // 破坏③：判据写成 `'idempotencyKey' in opts` → 本条会红，
    //   就会发一个空值头。pi-chat.ts 的注释明确要求空串也不发。
    expect(capturedOpts()?.headers).toBeUndefined();
  });
});

describe('幂等键 → x-idempotency-key 头（chatStream，第二处调用点）', () => {
  test('流式路径同样带上这个头', async () => {
    captured = null;
    const res = await streamChat({ ...BASE, idempotencyKey: 'stream-xyz-789' }, () => {});
    expect(res.success).toBe(true);
    // 破坏④：只改了 chat()、忘了 chatStream() → 本条会红。
    //   这是**两处独立的代码**（pi-chat.ts:336 与 :411），
    //   改一处不改另一处不会有任何编译错误或类型错误。
    expect(capturedOpts()?.headers).toEqual({ 'x-idempotency-key': 'stream-xyz-789' });
  });

  test('流式路径不给键也不发', async () => {
    captured = null;
    await streamChat({ ...BASE }, () => {});
    expect(capturedOpts()?.headers).toBeUndefined();
  });
});

describe('其余选项没有被这个头挤掉', () => {
  test('apiKey / temperature / maxTokens 与 headers 并存', async () => {
    captured = null;
    await chat({ ...BASE, idempotencyKey: 'k1', apiKey: 'sk-test', temperature: 0.3, maxTokens: 512 });
    // 破坏⑤：写 `headers` 时把前面的 spread 覆盖掉 → 本条会红。
    //   那会同时丢掉 apiKey（→ 401）与温度/上限（→ 行为漂移）。
    expect(capturedOpts()?.apiKey).toBe('sk-test');
    expect(capturedOpts()?.temperature).toBe(0.3);
    expect(capturedOpts()?.maxTokens).toBe(512);
    expect(capturedOpts()?.headers).toEqual({ 'x-idempotency-key': 'k1' });
  });
});

describe('Δ57 第 3 跳静态守卫：launcher 必须把 body.idempotencyKey 透传给 chat()', () => {
  // ── 能力边界，先说清楚（Δ53/Δ55/Δ56 连续三轮的教训）──────────────────
  // 这是**静态文本守卫**，不是行为测试：它读 `launcher.ts` 源码，不启动服务。
  //
  //   · 能抓：字段被改名 / 从解构里删掉 / 从 `chat({...})` 调用里删掉 / 接口不再声明
  //   · 抓不到：运行时这个值有没有真的到 HTTP 头（那是第 4 跳，
  //     由本文件上方的**行为测试**负责）
  //
  // 两者拼起来才覆盖整条链：第 4 跳是行为，第 3 跳是文本。
  // 单独任何一条都不够 —— 这正是「分层测试的接缝无人测」那个老问题的形状。

  // ⭐⭐ 按**契约**找实现（不认文件位置）
  const SRC = findRouteSource("app.post('/api/llm/chat'").src;

  /** 抽出 /api/llm/chat 这一个路由的源码，别让文件里别处的同名标识符干扰判断。 */
  function chatRoute(): string {
    const start = SRC.indexOf("app.post('/api/llm/chat'");
    expect(start, '没找到 /api/llm/chat 路由 —— 路由被改名或移动了，先确认再改这条测试')
      .toBeGreaterThan(-1);
    const next = SRC.indexOf('app.get(', start);
    return SRC.slice(start, next > -1 ? next : SRC.length);
  }

  /** 抽出 `chat({...})` 调用的实参文本。 */
  function chatCallArgs(): string {
    const m = chatRoute().match(/chat\s*\(\s*\{([\s\S]*?)\}\s*\)/);
    expect(m, '没找到 chat({...}) 调用 —— 调用签名变了，先确认再改这条测试').not.toBeNull();
    return m![1];
  }

  test('接口仍声明 idempotencyKey（渲染层就是按这个名字发 body 的）', () => {
    // 破坏⑥：把 interface 里的 idempotencyKey 删掉 → 本条会红。
    //   字段名一改，渲染层的 body 就静默失配：TypeScript 抓不到
    //   （body 走 JSON，不经过类型检查），而运行时键根本不存在。
    expect(SRC).toMatch(/idempotencyKey\?\s*:\s*string;/);
  });

  test('路由从 body 解构出 idempotencyKey', () => {
    // 破坏⑦：从解构列表里删掉 idempotencyKey → 本条会红。
    const destructure = chatRoute().match(/const\s*\{([^}]*)\}\s*=\s*body/);
    expect(destructure, '没找到从 body 解构的那一行 —— 先确认再改这条测试').not.toBeNull();
    expect(destructure![1]).toMatch(/\bidempotencyKey\b/);
  });

  test('路由把 idempotencyKey 传进 chat({...})（这一跳的本体）', () => {
    // 破坏⑧：把 chat({...}) 里的 idempotencyKey 删掉 → 本条会红。
    //
    //   这一处最危险：它是**可选字段**，删掉不产生任何编译或类型错误，
    //   而线上症状是「用户重试被重复扣费」——
    //   正是 plan 065 D1 决策（幂等键属于账户）想防的那件事，
    //   且**没有任何地方会报错**。
    expect(chatCallArgs()).toMatch(/\bidempotencyKey\b/);
  });

  test('透传是无条件的：sidecar 不自己判断「是不是官方网关」', () => {
    // 破坏⑨：在透传上加任何形式的门禁 → 本条会红。
    //
    //   这个「不做判断」是刻意的（见 LlmChatRequest 的注释）：
    //   sidecar 对「官方网关」零认知，那是渲染层的 ModelEntry 概念；
    //   在这里加判断等于把两层耦合起来，而渲染层已经在做判断了。
    //
    // ⚠️ 第一版只匹配 `if (`，结果**三元**绕过去了（变异⑨ 无牙）。
    //   门禁可以是 if / 三元 / && / ?? …，逐个枚举必然漏。
    //   改成按**行**判定：透传那一行必须只有裸标识符，
    //   任何条件包裹都会让它多出别的字符。
    const args = chatCallArgs();
    const lines = args
      .split('\n')
      .map(l => l.replace(/\/\/.*$/, '').trim())   // 去掉行尾注释再判
      .filter(l => l.length > 0);

    const passthroughLines = lines.filter(l => /idempotencyKey/.test(l));
    expect(passthroughLines.length, `没找到透传那一行，实参数组是：\n${args}`)
      .toBeGreaterThan(0);

    for (const line of passthroughLines) {
      expect(
        line.replace(/,\s*$/, ''),
        `透传那一行不是裸标识符，而是 \`${line}\` —— `
        + '说明它被包进了某种条件（三元 / && / ?? / 函数调用），'
        + '而 sidecar 对「是不是官方网关」必须零认知。',
      ).toBe('idempotencyKey');
    }
  });
});
