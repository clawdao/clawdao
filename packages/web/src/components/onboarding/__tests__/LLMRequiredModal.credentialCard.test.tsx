/**
 * Δ178 —— 「还差一步 / 配置大模型」这句话的适用前提被实测推翻了。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * `LLMRequiredModal` 的 `GATEWAY_NOTICES` 刻意不给 `no-api-key` 建卡片，
 * 让它落进通用分支「还差一步 / **配置大模型**后，员工就能开始工作」，
 * 依据写在注释与测试的豁免名单里：**「`no-api-key` ⇒ 确实没配」**。
 *
 * ⭐ 那个前提**不成立**。探针（渲染真实组件 + 喂真实 wire 形状）实测 3/3 命中：
 *
 * | 已经配好了，只是凭证失效 | 产出 reason |
 * |---|---|
 * | 自有 OpenAI Key 写错 | `no-api-key`（401 `invalid_api_key`） |
 * | 自有 Key 被删 / 没保存成功 | `no-api-key`（500 `No API key found for …`） |
 * | 官方网关的 DDN 登录态过期 | `no-api-key`（Δ68 起就归这条） |
 *
 * 最刺眼的是**同一个回合里两句话互相打脸**：
 *   气泡（Δ68 修对的）：「⚠️ 访问凭证无效或未配置，请重新登录或配置凭证后继续。」
 *   弹窗（没修的）：    「还差一步 / 配置大模型后，员工就能开始工作」
 * 用户明明刚配过，却被告知「你还没配」—— Δ47/Δ51 那一族谎报在**弹窗这一侧**
 * 的第四次复现（前三次：Δ47 气泡、Δ51 卡片、Δ47 额度）。
 *
 * Δ177 让这条分支的流量大涨（自有 Key 的每一次凭证失败都到这儿），
 * 它因此从「少见」变成「主路径」。
 *
 * ── 为什么不拆成两个 reason ────────────────────────────────────────────
 * 两种情况的用户动作是**同一个**（打开配置表单把凭证弄对），
 * 而错误文本**无法区分**它们（没配的 Key 与失效的 Key 报同一句）⇒
 * 拆了只多一张表，不多一分可执行性。正解是让措辞**对两种都为真**。
 *
 * ── 本文件钉三件不同的事 ────────────────────────────────────────────────
 * ① 卡片**必须谈凭证**（正面）—— 光有 ① 那条否定断言不够：
 *    一句什么都不说的卡片同样能过。
 * ② **出路必须存在**（可执行性）—— 说清了问题却没给路，等于没说。
 * ③ **跨层一致**（分类器 → 弹窗）—— 两侧各自成立不代表中间那一跳被覆盖
 *    （Δ153）。这里直接把真实错误串喂给分类器，拿产出的 reason 去渲染弹窗。
 * 另配**反向对照**：`no-model` **必须**继续走通用分支 ——
 *   否则这次修复就把首装场景（那里「还差一步」是真的）一起削弱了。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';

vi.mock('../../model-management/ApiProviderConfigForm', () => ({
  ApiProviderConfigForm: () => <div data-testid="provider-form" />,
}));

import LLMRequiredModal from '../LLMRequiredModal';
import { resolveChatFailure, type LlmSetupReason } from '../../../services/llm/llmSetupPrompt';

const wire = (status: number, body: Record<string, unknown>) =>
  `${status}: ${JSON.stringify(body)}`;

/** 「已经配好了、只是凭证失效」——Δ178 的真实输入形状。 */
const ALREADY_CONFIGURED: Array<{ name: string; text: string }> = [
  {
    name: '自有 OpenAI Key 写错了',
    text: wire(401, {
      message: 'Incorrect API key provided: sk-proj-****.',
      type: 'invalid_request_error', param: null, code: 'invalid_api_key', status: 401,
    }),
  },
  {
    name: '自有 Key 被删 / 改动后没保存成功',
    text: 'Gateway error: 500 Internal Server Error — No API key found for openai-codex.',
  },
  {
    name: '官方网关的 DDN 登录态过期',
    text: wire(401, {
      message: '访问凭证', type: 'invalid_request_error',
      param: null, code: 'invalid_api_key', status: 401,
    }),
  },
];

function setup(reason?: LlmSetupReason) {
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

describe('Δ178 凭证失效的弹窗不许说「你还没配置」', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('⚠️ 破坏点：no-api-key 的标题不得说「配置大模型」', () => {
    // 这条在缺陷版本上会红：它当时渲染的正是
    //   「还差一步 / **配置大模型**后，员工就能开始工作 / 数字员工需要一个可用的大模型…」
    // 注意「还差一步」这个 eyebrow **是允许的**（确实还差一步，对两种情况都为真），
    // 假的是标题里「配置大模型」那半句。
    setup('no-api-key');
    const text = modalText();
    expect(text, 'no-api-key 仍然在说「配置大模型」—— 用户明明配过')
      .not.toMatch(/配置大模型|配置大模型后/);
    expect(text, '仍然在说「需要一个可用的大模型」').not.toMatch(/需要一个可用的大模型/);
  });

  it('⚠️ 破坏点：卡片必须谈「凭证」（光不说「配置大模型」不够）', () => {
    // 反向对照用的正例就在下一条断言里；这里钉正面内容，
    // 否则一句「出错了，请稍后重试」也能通过上一条否定断言 ——
    // 而那正是 `gateway-unavailable` 干过的事（用户做什么都没用）。
    setup('no-api-key');
    expect(
      modalText(),
      '卡片没有说清问题出在凭证上 —— 否定断言过得了，但用户拿不到信息',
    ).toMatch(/凭证/);
  });

  it('⚠️ 破坏点：两条出路必须都在 —— DDN 登录与自带 Key 各对一种用户成立', () => {
    // 官方算力开着但 DDN 登录态过期的用户该点前者；
    // 自有 Key 失效的用户该点后者。少一条就有一类用户无路可走。
    const props = setup('no-api-key');
    const text = modalText();
    expect(text, '缺了「登录 / 注册」这条出路（DDN 登录态过期的用户）')
      .toMatch(/登录 \/ 注册/);
    expect(text, '缺了「立即配置」这条出路（自有 Key 失效的用户）')
      .toMatch(/立即配置/);

    // 「立即配置」必须真的能点开配置表单 —— 出路存在 ≠ 出路可用。
    fireEvent.click(screen.getByText('立即配置'));
    expect(
      screen.getByTestId('provider-form'),
      '点「立即配置」没有打开配置表单 —— 出路是假的',
    ).toBeTruthy();
    expect(props.onClose).toBeTruthy();
  });

  it('反向对照：no-model 必须继续说「配置大模型」—— 那里那句话是真的', () => {
    // ⭐ 没有这条，本次修复就可能把**首装场景**一起削弱掉。
    //   而它同时是上面那条的**镜像**：两个 reason 各自不得继承对方的标题。
    setup('no-model');
    expect(modalText(), 'no-model 被换成了凭证口径 —— 首装用户会被说成「凭证失效」')
      .toMatch(/配置大模型/);
  });
});

describe('Δ178 跨层一致：分类器产出的 reason 必须与弹窗的说法对得上', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('⚠️ 破坏点：真实凭证失败的 reason 落到弹窗上，不得说「配置大模型」', () => {
    // ⭐ 这是本文件最要紧的一条：**两侧各自有守卫 ≠ 中间那一跳被覆盖**
    //   （Δ153）。`reasonCoverage.test.ts` 用**手写**的 `ALL_REASONS`
    //   遍历，测的是「每个 reason 的卡片对不对」；
    //   而这里测的是「**真实错误**能不能走到一张对的卡片」——
    //   上游若改了分类，上游的守卫会红，这条会红，下游的守卫不会。
    for (const c of ALREADY_CONFIGURED) {
      cleanup();
      const { isGuided, reason } = resolveChatFailure(c.text, 'other-provider');
      expect(isGuided, `${c.name} 不该再弹引导`).toBe(true);
      expect(reason, `${c.name} 的 reason 不是 no-api-key`).toBe('no-api-key');

      setup(reason);
      const text = modalText();
      expect(text, `${c.name}：弹窗说的是「配置大模型」，与气泡自相矛盾`)
        .not.toMatch(/配置大模型|需要一个可用的大模型/);
      expect(text, `${c.name}：弹窗没谈凭证`).toMatch(/凭证/);
    }
  });

  it('反向对照：官方网关身份下同一条串仍走同一张卡（归因不改变卡片质量）', () => {
    // 归因只决定**要不要**给官方文案（Δ177），不该让凭证类问题的
    // 弹窗退化。两种归因都必须是同一张凭证卡。
    for (const attribution of ['other-provider', 'official-gateway'] as const) {
      cleanup();
      const r = resolveChatFailure(ALREADY_CONFIGURED[1]!.text, attribution);
      expect(r.reason, attribution).toBe('no-api-key');
      setup(r.reason);
      expect(modalText(), `${attribution} 下弹窗退化了`).toMatch(/凭证/);
    }
  });
});
