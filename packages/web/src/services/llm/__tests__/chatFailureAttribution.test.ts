/**
 * Δ177 —— 失败文案必须按「谁造成」分流。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * `resolveGatewayFailure` 是**纯文本 / 错误码分类器**：它看到
 * `insufficient_quota` 就知道「这是额度类问题」，但按定义**不知道这次
 * 请求打到了谁**。而它的四个调用方全部是「用户自选模型」的聊天链路 ——
 * `resolveModelConfig` 从 `modelState.entries` 里挑一条，官方算力条目
 * （`api-llm-ddn-official`）与用户自己的 Key（`api-llm-deepseek-1` …）
 * 是**同列表的平级项**，不存在「聊天的失败必然来自官方网关」这回事。
 *
 * ⇒ 探针实测：用户**自有 OpenAI Key** 的 5 种真实报错**全部**被判成网关
 *   reason，用户看到「⚠️ **官方算力**已用完 / 发得太快啦 / 这个模型官方
 *   暂未开放 / 官方算力调用失败（原因未识别）」，并被弹去**官方算力**的
 *   登录 / 开通引导 —— 而他的钱在 OpenAI 那边。
 *
 * ⭐ 撞名是必然的，不是巧合：`insufficient_quota` / `rate_limit_exceeded` /
 *   `model_not_found` 本身就是 OpenAI / Anthropic 的**官方错误码**，
 *   与 DDN 侧字面量重合。分类器只认字面量，撞名就会认错人。
 *
 * 失败不背锅（D6）：把第三方的账单问题说成平台算力问题，与 Δ47/Δ51
 * 「平台侧故障被说成你没配模型」同族，只是方向相反。
 *
 * ── 本文件的判据设计 ────────────────────────────────────────────────────
 * · 每条「不得」断言都配一条**反向对照**：同一条输入在 `'official-gateway'`
 *   下必须仍然给出官方文案。否则「不得出现官方字样」可以靠「什么都不输出」
 *   达成 —— 那是空抽。
 * · 另有一条**防绕过**守卫：把四处归因全写死 `'other-provider'` 同样能让
 *   上面所有断言变绿，而官方网关的真实失败会全部退成中性文案。
 *   所以「知道 provider 身份的那两处必须查真实的」也是不变式。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  resolveChatFailure,
  GATEWAY_ERROR_REASONS,
} from '../llmSetupPrompt';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

// ── 夹具：用户自有 Key 的真实错误形状 ──────────────────────────────────
//
// Δ171 实跑的 wire 形状是 `${status}: ${JSON.stringify(error.error)}`，
// 因为 `pi-ai` 的 `formatProviderError` 在无 prefix 时产出 `${status}: ${body}`。
// 而**第三方** SDK 另一种常见形状是 `${status} ${body.error.message}`
// （`classifyGatewayError` 顶部的注释记的就是它）。
//
// ⚠️ 所以每种错因给**两种**形状。只测一种 = 拿「恰好是这一种」当前提，
//   另一种形状漂了就无人发现（Δ170 ④：正则/形状里的例子不是不变式）。
const wire = (status: number, body: Record<string, unknown>) => `${status}: ${JSON.stringify(body)}`;

interface OwnKeyCase { name: string; texts: string[] }

const OWN_KEY_CASES: OwnKeyCase[] = [
  {
    name: 'OpenAI 额度耗尽（官方码 insufficient_quota）',
    texts: [
      wire(402, {
        message: 'You exceeded your current quota, please check your plan and billing details.',
        type: 'insufficient_quota', param: null, code: 'insufficient_quota', status: 402,
      }),
      '402 insufficient_quota: You exceeded your current quota.',
    ],
  },
  {
    name: 'OpenAI RPM 限流（官方码 rate_limit_exceeded）',
    texts: [
      wire(429, {
        message: 'Rate limit reached for gpt-4o in organization org-abc. Limit: 60 / min.',
        type: 'requests', param: null, code: 'rate_limit_exceeded', status: 429,
      }),
      '429 rate_limit_exceeded: Rate limit reached',
    ],
  },
  {
    name: 'OpenAI 模型不存在（官方码 model_not_found）',
    texts: [
      wire(404, {
        message: "The model 'gpt-9-turbo' does not exist or you do not have access to it.",
        type: 'invalid_request_error', param: null, code: 'model_not_found', status: 404,
      }),
      '404 model_not_found: The model does not exist',
    ],
  },
  {
    name: '中转商 5xx（连官方码都没有）',
    texts: [
      wire(503, {
        message: 'upstream provider is temporarily unavailable',
        type: 'api_error', param: null, code: 'server_error', status: 503,
      }),
      '503 Service Unavailable',
    ],
  },
];

const OFFICIAL_BRAND = /官方算力|官方暂未开放|平台侧/;

describe('Δ177 归因：自有 Key 的失败不得被说成「官方算力」', () => {
  for (const c of OWN_KEY_CASES) {
    it(`⚠️ 破坏点：${c.name} —— 归因为 other-provider 时不引导、不点名官方算力`, () => {
      for (const text of c.texts) {
        const r = resolveChatFailure(text, 'other-provider');
        expect(r.isGuided, `${c.name} 仍弹了引导：${text.slice(0, 60)}`).toBe(false);
        expect(r.reason, `${c.name} 仍带着网关 reason`).toBe(null);
        // 落回本仓对「未分类失败」的原有措辞 —— 与改动前的非引导分支逐字一致，
        // 所以这条同时钉住「没有新增原始报错暴露面」。
        expect(r.copy, `${c.name} 的措辞不是既有兜底`).toMatch(/^处理失败: /);
        expect(r.copy, `${c.name} 被说成了官方算力：${r.copy}`).not.toMatch(OFFICIAL_BRAND);
      }
    });

    // ⭐ 反向对照：同一条输入，在官方网关下**必须**仍然是官方文案。
    //   没有它，上面那条可以靠「什么都不输出」达成。
    it(`反向对照：${c.name} —— 同一条输入在官方网关下仍是官方口径`, () => {
      for (const text of c.texts) {
        const r = resolveChatFailure(text, 'official-gateway');
        expect(r.isGuided, `${c.name} 在官方网关下反而不引导了 —— 引导能力被误伤`).toBe(true);
        expect(r.reason, `${c.name} 在官方网关下丢了 reason`).toBeTruthy();
        expect(r.copy, `${c.name} 在官方网关下没有官方口径：${r.copy}`).toMatch(OFFICIAL_BRAND);
      }
    });
  }

  it('凭证问题对自有 Key 一样成立 —— 不得被归因一起砍掉', () => {
    // ⭐ 这是 `PROVIDER_NEUTRAL_REASONS` 唯一那一条的理由：
    //   「访问凭证无效或未配置」这句话不点名任何 provider，对自有 Key 同样为真。
    // 反向对照：它**必须**在两种归因下都引导 —— 只在一种下引导的话，
    // 那就不是「provider 中性」，而是「碰巧在官方网关下能用」。
    const text = wire(401, {
      message: 'Incorrect API key provided: sk-test***.',
      type: 'invalid_request_error', param: null, code: 'invalid_api_key', status: 401,
    });
    for (const attribution of ['other-provider', 'official-gateway'] as const) {
      const r = resolveChatFailure(text, attribution);
      expect(r.isGuided, `${attribution} 下凭证问题不该失去引导`).toBe(true);
      expect(r.reason, attribution).toBe('no-api-key');
      expect(r.copy, `凭证文案点名了官方算力：${r.copy}`).not.toMatch(/官方算力/);
    }
  });
});

describe('Δ177 官方网关路径：一条行为都不许变', () => {
  // 清单从 `GATEWAY_ERROR_REASONS` **推导**而不是手写 —— Δ68 的教训：
  // 手写清单只会包含「写它的人当时想到的码」。
  it('⚠️ 破坏点：每个服务端会发的错误码，在官方网关下仍原样引导且 reason 不变', () => {
    const codes = Object.keys(GATEWAY_ERROR_REASONS);
    expect(codes.length, '自证：码表读空了，本条会假绿').toBeGreaterThanOrEqual(10);

    const drift: string[] = [];
    for (const [code, reason] of Object.entries(GATEWAY_ERROR_REASONS)) {
      const r = resolveChatFailure(code, 'official-gateway');
      if (!r.isGuided) { drift.push(`${code} → 不再引导`); continue; }
      if (r.reason !== reason) { drift.push(`${code} → ${r.reason}（登记 ${reason}）`); continue; }
      if (!r.copy) drift.push(`${code} → 空文案`);
    }
    expect(drift, `官方网关路径的行为漂了：\n  ${drift.join('\n  ')}`).toEqual([]);
  });

  it('⚠️ 破坏点：只有官方网关才成立的 reason，在别的归因下一律不引导', () => {
    // 这条是从码表**推导**出「哪些 reason 只对官方网关成立」的：
    // 全部 reason 减去那唯一 provider 中性的一个。
    const gatewayOnly = [...new Set(Object.values(GATEWAY_ERROR_REASONS))]
      .filter(r => r !== 'no-api-key');
    expect(gatewayOnly.length, '自证：推导集为空，本条会假绿').toBeGreaterThanOrEqual(5);

    const leaked: string[] = [];
    for (const [code, reason] of Object.entries(GATEWAY_ERROR_REASONS)) {
      if (reason === 'no-api-key') continue;
      if (resolveChatFailure(code, 'other-provider').isGuided) leaked.push(`${code} → ${reason}`);
    }
    expect(leaked, `这些 reason 泄漏到了非官方网关的失败上：\n  ${leaked.join('\n  ')}`).toEqual([]);
  });
});

describe('Δ177 顺序：显式凭证证据必须压过 5xx（这条是归因设计能成立的前提）', () => {
  // ── 怎么发现的 ──────────────────────────────────────────────────────
  // 不是我推出来的，是**既有测试** `llm-handler.test.ts` 变红逼出来的：
  // 它的夹具是 `Gateway error: 500 … No API key found for openai-codex.`
  // （一个自有 Key 的真实形状），而归因改成按 provider 分流后，
  // 归因=`other-provider` 会让它落进未引导分支 —— 而那**本来就不该**发生，
  // 因为它是一条配置问题。追下去才看见：5xx 快捷分支先判，
  // 把这条显式配置证据吞掉了。
  //
  // ⭐ 它同时是本次设计的前提：`no-api-key` 是 `PROVIDER_NEUTRAL_REASONS`
  //   里唯一那一条，而它**偏偏只以 500 形状到达**。先判 5x 就等于把它废掉。

  it('⚠️ 破坏点：500 + 显式「没配 Key」→ no-api-key，不是 gateway-unavailable', () => {
    // 两种归因下都必须如此：它是 provider 中性的，与谁失败无关。
    for (const attribution of ['other-provider', 'official-gateway'] as const) {
      for (const text of [
        'Gateway error: 500 Internal Server Error — No API key found for openai-codex.',
        '500: no api key found for anthropic-main',
        'No API key provided',
      ]) {
        const r = resolveChatFailure(text, attribution);
        expect(r.reason, `${attribution} / ${text.slice(0, 40)} 被说成了平台故障`).toBe('no-api-key');
        expect(r.isGuided, `${attribution} / ${text.slice(0, 40)} 丢了引导`).toBe(true);
      }
    }
  });

  it('反向对照：裸 5xx 仍然判成平台侧故障（Δ51 的顾虑没被顺带破坏）', () => {
    // 没有配置证据的 5xx 若掉进 'unknown'，界面会说「模型尚未配置」——
    //   那是 Δ47/Δ51 修过一次的谎报。所以这条必须仍然成立。
    for (const text of ['Gateway error: 500 Internal Server Error', '502 Bad Gateway', '503 Service Unavailable']) {
      expect(resolveChatFailure(text, 'official-gateway').reason, text).toBe('gateway-unavailable');
    }
  });
});

describe('Δ177 接线：归因必须来自真实 provider', () => {
  const read = (rel: string) =>
    stripSourceComments(readFileSync(join(__dirname, '..', '..', '..', rel), 'utf8'));

  // 这两处在调用前就把模型解析完了，身份**查得到**（§ 下方的注释解释为什么）。
  const KNOWABLE: string[] = [
    'stage/services/handlers/llm-handler.ts',
    'components/SessionPanel/index.tsx',
  ];

  it('⚠️ 防绕过：把归因写死就能骗过上面所有断言', () => {
    // 自证：needle 真的能匹配到**正确**的写法，否则下面两条恒绿。
    const probe = "isOfficialGatewayEntry(x) ? 'official-gateway' : 'other-provider'";
    expect(probe).toMatch(/isOfficialGatewayEntry\([^)]*\)\s*\?\s*'official-gateway'\s*:\s*'other-provider'/);
    expect("resolveChatFailure(e, 'other-provider')")
      .not.toMatch(/isOfficialGatewayEntry\([^)]*\)\s*\?\s*'official-gateway'\s*:\s*'other-provider'/);
  });

  for (const rel of KNOWABLE) {
    it(`⚠️ 破坏点：${rel} 必须按真实 provider 归因`, () => {
      // 这两处的模型在 try 之前就解析完了，身份就在作用域里。
      // 写死 'other-provider' 会让官方网关的真实失败全部退成中性文案 ——
      // 而上面那些「反向对照」一条都不会红。这条就是堵这个后门的。
      expect(
        read(rel),
        `${rel} 没有按真实 provider 归因（官方网关的真实失败会退成中性文案）`,
      ).toMatch(/isOfficialGatewayEntry\([^)]*\)\s*\?\s*'official-gateway'\s*:\s*'other-provider'/);
    });
  }

  it('两处「无从核实」的入口必须把保守取值显式写出来', () => {
    // 不写 = 默默改了归因，读者无从判断这是决定还是遗漏。
    for (const rel of ['stage/hooks/useCeoChat.ts', 'App.tsx']) {
      expect(read(rel), `${rel} 没有显式写出保守归因`).toContain("'other-provider'");
    }
  });

  it('⚠️ 破坏点：官方网关身份判定只能有一处实现', () => {
    // Δ177 本批次自己踩过：先 grep 之前就该发现
    // `isOfficialGatewayEntry` **已经存在**（且更完备，同时认 providerId 与 id），
    // 于是白写了一份 —— tsc 报重复声明才拦住。
    // 单一真相源（§10）要钉住，否则下一次还会有人写第二份。
    const src = read('services/llm/officialGateway.ts');
    const decls = src.match(/export function isOfficialGatewayEntry\b/g) ?? [];
    expect(decls.length, `官方网关身份判定有 ${decls.length} 处实现`).toBe(1);
  });
});
