/**
 * `extractGatewayErrorText` 与它的两个消费者（clawdao plan 065 §0.0 Δ56）。
 *
 * ── 这一刀是被 Δ51 留下的「已知边界」逼出来的 ─────────────────────────────
 * Δ51 承认自己的守卫抓不到一件事，原话写在
 * `LLMRequiredModal.reasonCoverage.test.tsx` 里：
 *
 *   · 抓不到：SessionPanel 拿到 `gMessage` 的那一步本身是否正确
 *
 * 那一行当时是：
 *
 *   const gMessage = String((gatewayErr as any)?.message ?? gatewayErr ?? '');
 *
 * 对 `string` 和 `Error` 正确，对**结构化对象**会得到 `'[object Object]'` ——
 * 而 `String(obj)` 是 JavaScript 里最容易被忽略的坑之一：
 * 它不抛错、不警告，只是安静地把全部信息丢掉。
 *
 * ── 现在还不出事，是查过的（不是猜的）──────────────────────────────────
 * 链路上唯一的 IPC 出口是 `gateway_prompt`，Rust 签名 `Result<String, String>`，
 * Tauri 把 `Err(String)` 序列化成**纯字符串**。下面第 4 组用例把这个签名钉住 ——
 * 哪天有人把 Rust 侧改成 `Err(结构体)`，那条用例会先红，
 * 而 `extractGatewayErrorText` 正好是那时的兜底。
 *
 * ── 为什么值得为「还没发生的情况」写这组测试 ─────────────────────────────
 * 换传输层（HTTP 直连、sidecar 改协议、OpenAI SDK 换版本）时，
 * 上面的静默退化会让 Δ51 的修复**看起来还在、实际上失效**。
 * 有这组测试，换传输层是「跑一次测试」，不是「等一次用户投诉」。
 */
import { describe, it, expect } from 'vitest';
import {
  extractGatewayErrorText,
  classifyGatewayError,
  classifyGatewaySessionFailure,
} from '../llmSetupPrompt';

describe('Δ56-a：extractGatewayErrorText 的形态覆盖', () => {
  it('null / undefined → 空串（不是 "null" / "undefined"）', () => {
    expect(extractGatewayErrorText(null)).toBe('');
    expect(extractGatewayErrorText(undefined)).toBe('');
  });

  it('字符串原样返回（当前线上 99% 的情况，不能被改坏）', () => {
    const s = 'Gateway error: 500 Internal Server Error — 算力服务暂不可用';
    expect(extractGatewayErrorText(s)).toBe(s);
  });

  it('Error 取 .message；message 为空时退回 name', () => {
    expect(extractGatewayErrorText(new Error('算力已用完'))).toBe('算力已用完');
    // 破坏①：去掉 `|| String(input.name || 'Error')` 兜底 → 本条会红。
    const nameless = new Error('');
    nameless.name = 'QuotaExceededError';
    expect(extractGatewayErrorText(nameless)).toBe('QuotaExceededError');
  });

  it('数字 / 布尔转成字符串', () => {
    expect(extractGatewayErrorText(402)).toBe('402');
    expect(extractGatewayErrorText(false)).toBe('false');
  });

  it('结构化对象：认 message / msg / error / body / detail 各载体', () => {
    // 这一组是**本轮的核心**。修复前它们全部得到 '[object Object]'。
    const cases: Array<[ unknown, string ]> = [
      [ { message: '算力已用完' }, '算力已用完' ],
      [ { msg: '请求过于频繁' }, '请求过于频繁' ],
      [ { error: '上游 500' }, '上游 500' ],
      [ { body: 'Gateway error: 502' }, 'Gateway error: 502' ],
      [ { detail: 'sidecar 未启动' }, 'sidecar 未启动' ],
    ];
    for (const [ input, want ] of cases) {
      expect(extractGatewayErrorText(input), `输入 ${JSON.stringify(input)}`).toBe(want);
    }
  });

  it('嵌套载体：{error:{message}} 与 {data:{error:{message}}}', () => {
    // 真实形状：HTTP 错误响应体常是 `{ status, data: { error: { message } } }`
    expect(
      extractGatewayErrorText({ error: { message: '官方算力已用完' } }),
    ).toBe('官方算力已用完');
    expect(
      extractGatewayErrorText({ status: 429, data: { error: { message: '请求过于频繁，请稍后再试' } } }),
    ).toBe('请求过于频繁，请稍后再试');
  });

  it('兜底是 JSON，**绝不是** "[object Object]"', () => {
    // 破坏②：把兜底改回 `String(input)` → 本条会红。
    // 这是本函数存在的**唯一理由**：宁可给一段含 code 的 JSON，
    // 也不能给一个正则永远匹配不上的占位串。
    const out = extractGatewayErrorText({ code: 'insufficient_balance', retryable: true });
    expect(out).not.toBe('[object Object]');
    expect(out).toContain('insufficient_balance');
  });

  it('环状结构不炸（深度限制不是摆设）', () => {
    const cyclic: Record<string, unknown> = { code: 'x' };
    cyclic.self = cyclic;
    expect(() => extractGatewayErrorText(cyclic)).not.toThrow();
  });
});

describe('Δ56-b：结构化对象现在能真正走到正确判定（这是有牙的理由）', () => {
  it('insufficient_balance 对象 → balance-exhausted（修复前是 unknown）', () => {
    // 破坏③：把 classifyGatewaySessionFailure 改回 `String(input ?? '')` → 本条会红。
    const structured = { code: 'insufficient_balance', message: '算力额度已耗尽' };
    expect(extractGatewayErrorText(structured)).not.toBe('[object Object]');
    expect(classifyGatewaySessionFailure(structured)).toBe('balance-exhausted');
  });

  it('嵌套 5xx 对象 → gateway-unavailable（不是 unknown，更不是"你没配"）', () => {
    // 破坏④：同上。
    const structured = { status: 503, data: { error: { message: 'Gateway error: 503 Service Unavailable' } } };
    expect(classifyGatewaySessionFailure(structured)).toBe('gateway-unavailable');
  });

  it('真没配 key 的对象 → no-api-key', () => {
    expect(classifyGatewaySessionFailure({ error: { message: 'no api key configured' } })).toBe('no-api-key');
  });

  it('无法识别 → 仍是 unknown（不许因为兜底 JSON 而乱归因）', () => {
    // 这一条很重要：兜底返回 JSON 之后，**不认识的**结构化对象
    // 仍必须回到 'unknown'（其卡片不归因于用户配置），
    // 而不是被 JSON 里某个词误伤成别的 reason。
    expect(classifyGatewaySessionFailure({ foo: 'bar', baz: 1 })).toBe('unknown');
  });

  it('既有行为不被改坏：string / Error 走老路', () => {
    expect(classifyGatewayError('insufficient_balance')).toBe('balance-exhausted');
    expect(classifyGatewayError(new Error('rate_limit_exceeded'))).toBe('rate-limited');
    expect(classifyGatewayError('完全不相干的一段话')).toBeNull();
    expect(classifyGatewaySessionFailure('')).toBe('unknown');
    expect(classifyGatewaySessionFailure(null)).toBe('unknown');
  });
});

describe('Δ56-c：接缝守卫 1 — SessionPanel 必须用共享提取，不能再内联', () => {
  it('SessionPanel 走 extractGatewayErrorText', async () => {
    // 破坏⑤：把 SessionPanel 那行改回 `String((gatewayErr as any)?.message ?? ...)`
    //   → 本条会红。
    //   上面的用例测的是函数**本身**，而真正决定用户看到什么的是**调用点** ——
    //   调用点退回内联，函数写得再好也没用（Δ51 变异⑧踩过一次，已记录）。
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../../components/SessionPanel/index.tsx'),
      'utf-8',
    );

    expect(src, 'SessionPanel 不再调用 extractGatewayErrorText —— 提取逻辑被搬回组件内了')
      .toContain('extractGatewayErrorText(gatewayErr)');
    expect(src, '内联的 `?? gatewayErr ??` 提取又回来了 —— 正是 Δ56 的缺陷形态')
      .not.toMatch(/String\(\(\s*gatewayErr\s+as any\s*\)\?\.message\s*\?\?\s*gatewayErr/);
  });
});

describe('Δ56-d：接缝守卫 2 — 跨语言契约钉（Rust 那侧必须是 Result<String, String>）', () => {
  it('gateway_prompt 的返回类型仍是 Result<String, String>', async () => {
    // 这是整个「为什么现在还不出事」的**唯一依据**，必须钉住。
    //
    // Tauri 把 `Err(String)` 序列化成纯字符串，前端 `String(err ?? '')` 拿到的
    // 就是真实文案；改成 `Err(结构体)` 就会递一个**对象**过来，
    // 而没有 `extractGatewayErrorText` 的话前端会静默退化成 '[object Object]'。
    //
    // ⚠️ 能力边界说清楚：这条**只**钉住签名文本，不验证 Tauri 的实际序列化行为。
    //   真要验后者需要拉起 Rust 侧，成本远大于收益。
    //   宁可承认抓不到，也不要让它看起来比实际更强。
    // ⭐ plan 076 W6：Rust 的 `commands/gateway.rs` 已**退役**
    //   （sidecar 注册表 100% 覆盖 ⇒ 整族摘掉）⇒ 权威实现搬到 **sidecar**。
    //   ⚠️ 之前这里读 Rust 文件 ⇒ Rust 一退役这条守卫就 ENOENT / 断言落空
    //   ⇒ 守卫跟着实现搬家。
    const fs = await import('node:fs');
    const path = await import('node:path');
    const impl = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../../../../packages/clawdao/src/server/commands/gateway.ts',
      ),
      'utf-8',
    );

    // ① Ok 侧必须是 **string**（前端直接当文本用）
    const sig = impl.match(
      /export\s+async\s+function\s+gatewayPrompt\s*\([\s\S]*?\):\s*Promise<([^>]+)>/,
    );
    expect(sig, '没找到 gatewayPrompt 的签名 —— 实现可能被改名或移动了，先确认再去改这条测试')
      .not.toBeNull();
    expect(sig![1].trim(), 'Ok 侧不再是 string').toBe('string');

    // ② Err 侧必须**抛 Error 且带 message**（前端 extractGatewayErrorText 靠它取文本；
    //    若返回的是对象，Tauri/JSON 化后前端会退化成 '[object Object]'）
    expect(impl, 'gatewayPrompt 必须 throw new Error(...)').toMatch(
      /throw new Error\(`gateway_prompt:/,
    );
  });
});
