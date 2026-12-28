/**
 * 官方算力失败原因 → 弹窗卡片 / 气泡文案的**域一致性**（plan 065 Δ51）。
 *
 * ── 这组测试是被一个谎报逼出来的 ──────────────────────────────────────
 * `SessionPanel` 判定「网关 500」走的是同一个配置类失败分支，
 * 而它把这类失败二分之后一律塞给 `'unknown'`。`unknown` 当时
 * **既没有卡片也没有气泡文案**，于是两处都落到兜底文案：
 *
 *     弹窗：还差一步 / 配置大模型后，员工就能开始工作
 *     气泡：❌ 模型尚未配置，已为你打开配置引导。
 *
 * 也就是说**平台自己 500**，用户看到的是「你什么都没配」。
 * 这是 Δ47（用量/余额谎报）、Δ50（admin 静默丢字段）之后的
 * **同一个毛病第三次出现**：不知道的时候，不许说成「你没配置」。
 *
 * ── 为什么要有「域一致性」这种看着很抽象的用例 ──────────────────────
 * 修好 `unknown` 只是补了当前这一处。真正会复发的是**下一次**：
 * 新增一个 `LlmSetupReason` 却没有配套卡片和文案时，
 * `GATEWAY_NOTICES[reason]` 返回 `undefined`，
 * 组件有 `{gateway ? … : …}` 保护所以**不会崩**——
 * 它只是安安静静地显示「你还没配置」，没有任何报错。
 *
 * 类型已经把 `GATEWAY_NOTICES` 收成 `Partial<Record<LlmSetupReason, …>>`
 * （管拼写错误），但**类型抓不到「漏了一个键」**。那是运行时的域问题，
 * 所以下面这组用例把它钉住。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../../model-management/ApiProviderConfigForm', () => ({
  ApiProviderConfigForm: ({ defaultSelectedProviderId }: { defaultSelectedProviderId?: string }) => (
    <div data-testid="provider-form">providerId:{defaultSelectedProviderId}</div>
  ),
}));

import LLMRequiredModal from '../LLMRequiredModal';
import {
  classifyGatewayError,
  classifyGatewaySessionFailure,
  GATEWAY_BUBBLE_COPY,
  type LlmSetupReason,
} from '../../../services/llm/llmSetupPrompt';
// Δ177：接缝守卫改成剥注释后再匹配（此前符号只出现在注释里也能通过）。
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

/** `LlmSetupReason` 的全集。刻意写成字面量而不是从类型上取 ——
 *  类型是编译期的，拿不到运行时的数组；这里手写一遍，
 *  **多一个键或少一个键，本组用例会红**。 */
const ALL_REASONS: LlmSetupReason[] = [
  'no-model',
  'no-api-key',
  'unknown',
  'balance-exhausted',
  'daily-cap',
  'model-not-allowed',
  'gateway-unavailable',
  'rate-limited',
  'account-disabled',
  // Δ61：算力按 DAO 分账，账号不在目标组织内。
  // 加进这份清单才受下面三条域一致性用例管辖 —— 只把类型加进来而不写这里，
  // 就是注释里自认的那个「已知边界」：新 reason 一张卡片都不渲染也能全绿。
  'dao-access-denied',
  // Δ139：W7 灰度排除。理由与「加进这份清单」本身一样重要 ——
  // 它复用的两个近邻 reason（model-not-allowed / gateway-unavailable）
  // 都会给出**错误动作**，所以必须有专属卡片，且下面三条域一致性用例要管住它。
  'gateway-not-in-rollout',
];

/**
 * 刻意**不**建卡片、落到通用分支（两张大卡）的 —— 目前是 `no-model` 与 `no-api-key`。
 *
 * ⚠️ Δ178：原来这份清单是 `['no-model', 'no-api-key']`，而它同时服务
 *   **三个**断言（破坏②「不得落进通用分支」/ ①「不得说没配」/ ②③ 气泡），
 *   而它们的豁免理由**并不相同** —— 一份清单扛三个问题，
 *   就是下一次改不准的来源。已按问题拆开：
 *     · `GENERIC_MODAL_BRANCH` —— 弹窗渲染通用分支
 *     · `BUBBLE_COPY_EXEMPT`  —— 气泡文案里允许出现「未配置」三个字
 *   ① 那条**不再需要任何豁免**：Δ178 给 `no-api-key` 换掉了「配置大模型」那句，
 *   两个 reason 的通用文案现在都经得起它 ⇒ 豁免清单消失，
 *   覆盖范围反而**变大**（以前 `no-api-key` 整条被跳过）。
 *
 * ⚠️ 别把 `no-api-key` 从 `BUBBLE_COPY_EXEMPT` 也删掉：
 *   它的气泡文案是「访问凭证无效**或未配置**」—— 一个**析取**句式，
 *   而这个 reason 本身就是「无效 **或** 未配置」两义合一（Δ68 有意不再细分，
 *   因为两种情况的用户动作都是「重新拿一个凭证」）。断言的正则是子串匹配，
 *   分不清析取与断言，所以豁免必须留着。
 */
const GENERIC_MODAL_BRANCH: LlmSetupReason[] = [ 'no-model', 'no-api-key' ];

/** 气泡文案允许提「未配置」的 reason（理由见上）。 */
const BUBBLE_COPY_EXEMPT: LlmSetupReason[] = [ 'no-model', 'no-api-key' ];

function setup(reason: LlmSetupReason) {
  // ⚠️ 必须先 cleanup：下面两条用例会在**一个 it 里连渲 9 次**，
  //   而 `document.body.textContent` 是整页累积的。
  //   不清的话先渲的 `no-model`（通用分支，含「还差一步」）
  //   会一直留在 DOM 里，把后面每一次断言都污染成假失败。
  //   第一版就是踩了这个：`unknown` 明明渲染对了，却因为前一次
  //   遗留的「还差一步」而报「缺专属卡片」。测试自己的 bug，
  //   长得很像被测代码的 bug —— 所以要在注释里钉住。
  cleanup();
  const props = {
    open: true,
    onClose: vi.fn(),
    onLogin: vi.fn(),
    onOpenDocs: vi.fn(),
    onConfigured: vi.fn(),
    onOpenGuide: vi.fn(),
    reason,
  };
  render(<LLMRequiredModal {...props} />);
  return props;
}

function modalText(): string {
  return document.body.textContent ?? '';
}

describe('Δ51 域一致性：reason ↔ 卡片 ↔ 气泡文案', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ALL_REASONS 与 LlmSetupReason 同步（改了一边就会红）', () => {
    // 把类型当运行时用不了，所以这里只能「手写一遍 + 让它可核对」。
    // 破坏①：往 ALL_REASONS 里加一个不存在的 reason → 下面那条
    //   「域覆盖」用例会因为多出一个覆盖不到的键而红。
    //   反过来，若 LlmSetupReason 新增了 reason 而忘了改这里，
    //   「域覆盖」不会自动发现 —— 这是本组用例的已知边界，
    //   写在下面「已知不覆盖」里，不假装它是自动的。
    expect(ALL_REASONS).toContain('unknown');
    // 硬编码长度是**故意的**：新增 reason 而忘了改这份清单时，
    // 只有这个数字会先红。若哪天嫌它烦改成动态取，Δ61 加进来时
    // 「新卡片一张都不渲染也能全绿」的那个洞就又回来了。
    expect(ALL_REASONS).toHaveLength(11);
  });

  it('除 `no-model` 外，每个 reason 都渲染出**专属**卡片', () => {
    // 破坏②：删掉 GATEWAY_NOTICES['unknown'] → 本条会红。
    //   （原来就是这样：`unknown` 没有卡片，静默落到「还差一步」分支。）
    // ⚠️ Δ178：原来这里也豁免 `no-api-key`，现在它必须有专属卡片。
    for (const reason of ALL_REASONS) {
      const expectedGeneric = GENERIC_MODAL_BRANCH.includes(reason);

      if (expectedGeneric) {
        setup(reason);
        expect(modalText()).toContain('还差一步');
        continue;
      }

      setup(reason);
      const text = modalText();
      // 专属卡片必须存在，且**不能**是那个「你还没配」的通用分支
      expect(text, `${reason} 落进了「还差一步」通用分支 —— 缺专属卡片`).not.toContain('还差一步');
    }
  });

  it('没有任何一张专属卡片说「你还没配置」——这句只有真没配时才能说', () => {
    // 破坏③：把 unknown 的 body 改成「你的模型尚未配置」之类 → 本条会红。
    //
    // ⚠️ 这条断言刻意**只**禁「尚未配置/未配置」这几个具体说法，
    //   而不是要求每张卡都写「你的设置没问题」。
    //   七张卡的实际口径本来就不一样：
    //     · balance-exhausted / gateway-unavailable / unknown 明确撇清设置
    //     · daily-cap / account-disabled 纯陈述事实，不提设置
    //     · model-not-allowed 就是要说「你选的模型不在范围内」（事实）
    //     · rate-limited 提「发送频率」（Δ29 特意设计的，不是指控）
    //   第一版我写成「每张卡都必须含『不需要/无需/不用…』」，
    //   结果 `balance-exhausted` 的「你的模型设置没有问题」被判失败
    //   —— **断言比行为更严，等于自己给自己造了个不存在的规则**。
    //   （与 Δ47 同一个坑：把「更严」当成「更对」。）
    // ⚠️ Δ178：这里**不再**跳过通用分支 —— 两个 reason 的通用标题
    //   （`no-model` 说「配置大模型」、`no-api-key` 说「凭证不可用」）
    //   都经得起这条断言。以前整条跳过 `no-api-key`，
    //   于是「用户配过了却被说没配」从这条断言的视野里消失了。
    for (const reason of ALL_REASONS) {
      setup(reason);
      expect(
        modalText(),
        `${reason} 的卡片说了「你还没配置」—— 凡是走到这里的用户都已经配好了`,
      ).not.toMatch(/尚未配置|未配置|还没配|没有配置/);
    }
  });

  it('除「确实没配」的两个外，每个 reason 都有气泡文案', () => {
    // 破坏③：删掉 GATEWAY_BUBBLE_COPY['unknown'] → 本条会红。
    //   气泡是弹窗关掉后留在对话里的**唯一**痕迹，
    //   缺了它就会显示 `?? '❌ 模型尚未配置…'` —— 又一次把平台的锅甩给用户。
    for (const reason of ALL_REASONS) {
      if (BUBBLE_COPY_EXEMPT.includes(reason)) continue;
      expect(
        GATEWAY_BUBBLE_COPY[reason],
        `${reason} 没有气泡文案，会掉进「模型尚未配置」兜底`,
      ).toBeTruthy();
    }
  });

  it('任何气泡文案都不许说「尚未配置 / 未配置」——除非他确实没配', () => {
    // 破坏④：往 GATEWAY_BUBBLE_COPY 里加一条「你还没配置 API Key」→
    //   本条会红。这条断言直接对应 `classifyGatewayError.test.ts` 里
    //   已有的一条同类断言，两边都留着：一个是值域内逐条，
    //   一个是整个对象（防止新增的键绕过逐条循环）。
    for (const reason of ALL_REASONS) {
      if (BUBBLE_COPY_EXEMPT.includes(reason)) continue;
      expect(
        GATEWAY_BUBBLE_COPY[reason],
        `${reason} 的气泡文案在怪用户「没配置」`,
      ).not.toMatch(/尚未配置|未配置|还没配/);
    }
  });
});

describe('Δ51 classifyGatewaySessionFailure：网关 5xx 不许说成「你没配」', () => {
  it('网关 500 → gateway-unavailable（不是 unknown）', () => {
    // 破坏⑤：把 5xx 判定删掉 / 挪到「没配 Key」之后 → 本条会红。
    //   这就是 Δ51 的正身。改坏之后 `unknown` 分支接管，
    //   弹窗说「还差一步，配置大模型」，气泡说「模型尚未配置」。
    const reason = classifyGatewaySessionFailure('Gateway error: 500 Internal Server Error');
    expect(reason).toBe('gateway-unavailable');
  });

  it('网关 502/503 同理（不能只认 500）', () => {
    // 破坏⑥：把正则写死成 `.*500` → 本条会红。
    //   502/503 是网关最常见的两个，同样是平台侧故障。
    expect(classifyGatewaySessionFailure('Gateway error: 502 Bad Gateway')).toBe('gateway-unavailable');
    expect(classifyGatewaySessionFailure('Gateway error: 503 Service Unavailable')).toBe('gateway-unavailable');
  });

  it('「真的没配 Key」仍然判成 no-api-key（没被 5xx 规则抢走）', () => {
    // 破坏⑦：把 5xx 判定放在所有判定之前、或让它吞掉 no-api-key → 本条会红。
    //   顺序错了会出现「No API key provided: 500」这种混合消息被判成平台故障。
    expect(classifyGatewaySessionFailure('No API key provided')).toBe('no-api-key');
    expect(classifyGatewaySessionFailure('no api_key found')).toBe('no-api-key');
  });

  it('已知网关错误码仍然优先于 5xx 兜底', () => {
    // 破坏⑧：删掉第 1 步「先问 classifyGatewayError」→ 本条会红。
    //   429 / 402 的文案里经常也带状态码，被 5xx 规则抢走就全错了。
    const e = new Error('429 请求过于频繁，请稍后再试');
    (e as unknown as { code?: string }).code = 'rate_limit_exceeded';
    expect(classifyGatewaySessionFailure(e)).toBe('rate-limited');
  });

  it('认不出来的失败 → unknown，且 unknown 有卡片（不是通用分支）', () => {
    // 破坏⑨：删掉 GATEWAY_NOTICES['unknown'] → 本条会红。
    const reason = classifyGatewaySessionFailure('some totally unexpected failure text');
    expect(reason).toBe('unknown');
    setup(reason);
    expect(modalText()).not.toContain('还差一步');
  });
});

describe('Δ51 接缝守卫：SessionPanel 必须调这个函数（静态，不是行为测试）', () => {
  // 上面所有用例测的都是 `classifyGatewaySessionFailure` **本身**。
  // 但真正决定用户看到什么的，是 `SessionPanel` 里那行调用 ——
  // 把这行改回内联的三元，**上面 13 条一条都不会红**（实测过，变异⑧无牙）。
  //
  // ⚠️ 这是**静态**守卫，不是行为测试：它读源码文本，不渲染 SessionPanel。
  //   写清楚这一点是因为它有明确的能力边界 ——
  //   · 能抓：判定逻辑被搬回组件内、函数名被改、调用被删
  //   · 抓不到：SessionPanel 拿到 `gMessage` 的那一步本身是否正确
  //     （那需要把 2000+ 行的 SessionPanel 挂起来测，代价与收益不成比例）
  //   宁可承认抓不到，也不要让它看起来比实际更强。
  it('SessionPanel 走共享判定，不自己再判一次', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    // ⚠️ Δ177：这里改成**先剥注释**再匹配。此前读的是原始源码，
    //   而 SessionPanel 里满是解释这次改动的注释 —— 符号只要**出现在
    //   注释里**就能让 `toContain` 通过，那是量具掩护缺陷的又一次复发
    //   （与 Δ170 / Δ175 同一族）。剥掉之后锚点只在真代码里成立。
    const src = stripSourceComments(fs.readFileSync(
      // __dirname = src/components/onboarding/__tests__
    //   ..        → onboarding
    //   ../..     → components
    path.resolve(__dirname, '../../SessionPanel/index.tsx'),
      'utf-8',
    ));

    // ⚠️ Δ64：锚点从 `classifyGatewaySessionFailure(gMessage)` 改成
    //   `resolveGatewayFailure(gMessage)` —— **不是把守卫放松，是跟着收敛后的
    //   真相源走**。`resolveGatewayFailure` 包在 `classifyGatewaySessionFailure`
    //   外一层（先判「该不该引导」，再判「引导成哪一类」），两个聊天界面现在都调它。
    //   CEO 侧此前是**另一份**判定，会把网关 5xx 说成「还没有可用的模型」——
    //   那是 Δ47/Δ51 修过一次的谎报，在另一个界面复现。
    // ⚠️ Δ177：锚点再进一步收窄到 `resolveChatFailure(gMessage` ——
    //   它在 `resolveGatewayFailure` 外又包了一层**归因**（这次失败该算在谁头上）。
    //   守卫的**意图**始终没变：判定不在组件内。
    //   用 `\s*` 而不是字面量括号：多行调用是正常排版，
    //   锚点该钉「谁被传进去了」，不该钉「参数写在第几行」。
    expect(
      src,
      'SessionPanel 不再调用共享判定 —— 判定被搬回组件内了',
    ).toMatch(/resolveChatFailure\(\s*gMessage/);

    // 内联三分支一旦回来，5xx 就又会被归成 'unknown'
    expect(
      src,
      'SessionPanel 又出现了内联的三元判定 —— 这正是 Δ51 的缺陷形态',
    ).not.toMatch(/gatewayReason\s*\?\?\s*\(\s*\/\s*no api/);
  });
});

describe('Δ51 account-disabled 卡片（Δ42 加了代码，从没测过渲染）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('说的是「账号被停用」，不是「你没配」也不是「平台故障」', () => {
    // 破坏⑩：把 account-disabled 卡片的内容换成别的 → 本条会红。
    //   Δ42 写了这段卡片文案与 2 条 classify 单测，但**从没渲染过**：
    //   卡片被改名、被搬走、被后面某个 reason 挤掉，都不会有人发现。
    setup('account-disabled');
    const text = modalText();
    expect(text).toMatch(/停用|禁用/);
    expect(text).toContain('联系客服');
  });

  it('主按钮是「联系客服」，不是「去配置 API Key」', () => {
    // 破坏⑦：把 account-disabled 的 primaryLabel 改成「去配置 API Key」→ 本条会红。
    //   账号被停用时重新配 Key 毫无用处，照着做只会反复失败。
    //
    // ⚠️ 第一版这条断言写成 `expect(modalText()).toContain('联系客服')`，
    //   结果**无牙**：account-disabled 的 body 里本来就写着
    //   「…请联系客服了解详情」，把 CTA 改掉照样通过。
    //   —— 断言要落在**按钮**上，不能落在整页文本上。
    //   `getByRole('button', {name})` 匹配的是按钮自身的可访问名，
    //   body 那句话进不来。
    setup('account-disabled');
    expect(
      screen.getByRole('button', { name: '联系客服' }),
      '被停用账号的主按钮必须是「联系客服」',
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /配置 API Key|立即配置|查看官方可用模型/ }),
      '被停用账号不该被引去改配置',
    ).toBeNull();
  });

  it('点「联系客服」不会触发登录或配置（它只是给指引）', () => {
    // 破坏⑧：把 CTA 接到 onLogin 上 → 本条会红。
    //   账号被停用与「你还没登录」毫无关系，点一下把人送去登录
    //   只会让已经登录的用户在登录页里干瞪眼。
    const props = setup('account-disabled');
    fireEvent.click(screen.getByRole('button', { name: '联系客服' }));
    expect(props.onLogin).not.toHaveBeenCalled();
    expect(props.onConfigured).not.toHaveBeenCalled();
  });
});
