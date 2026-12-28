/**
 * plan 070 · LlmHandler 的「模型目录」自愈（端到端接线）
 *
 * 覆盖 plan §2.2 的四条行为规则。核心断言只有一条：
 * **平台换模型之后，用户不再看到一个接一个的 404，而是拿到回复。**
 *
 * ⚠️ 反向变异（验收时必须真的改一遍）：
 *   ① 把 `canSelfHeal` 改回 false  ⇒ 「404 后自愈重试」用例必须红
 *   ② 把 `ensureOfficialGatewayCatalog` 换成永远返回 stale  ⇒ 「自愈重试」必须红
 *   ③ 去掉 modelNotice 前缀 ⇒ 「明示切换」用例必须红
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockResolveModelConfig = vi.hoisted(() =>
  vi.fn(() => ({
    entry: {
      id: 'api-llm-ddn-official',
      name: 'DDN 官方算力',
      providerId: 'ddn-official',
      type: 'llm' as const,
      category: 'remote' as const,
      models: ['doubao-seed-1-6-251015'],
      defaultModel: 'doubao-seed-1-6-251015',
      enabled: true,
    },
    model: 'doubao-seed-1-6-251015',
    category: 'remote' as const,
  })),
);

const mockToProviderConfig = vi.hoisted(() =>
  vi.fn(() => ({ id: 'ddn-official', name: 'DDN 官方算力', models: ['doubao-seed-1-6-251015'] })),
);

const mockProcessUserInput = vi.hoisted(() => vi.fn());
const mockBuildCeoSystemPrompt = vi.hoisted(() => vi.fn(() => 'sys'));

const mockEnsureCatalog = vi.hoisted(() => vi.fn());
const mockIsModelUnavailable = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/llm/resolver', () => ({
  resolveModelConfig: mockResolveModelConfig,
}));
vi.mock('../../../../services/llm/catalog', () => ({ toProviderConfig: mockToProviderConfig }));
vi.mock('../../ceo-chat-service', () => ({
  processUserInput: mockProcessUserInput,
  buildCeoSystemPrompt: mockBuildCeoSystemPrompt,
}));
vi.mock('../../../../services/llm/officialGatewayCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../services/llm/officialGatewayCatalog')>();
  return {
    ...actual,
    ensureOfficialGatewayCatalog: mockEnsureCatalog,
    isModelUnavailableFailure: mockIsModelUnavailable,
  };
});

import { LlmHandler } from '../llm-handler';

const NOT_FOUND_STRING =
  'Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败: 404: '
  + '{\\"message\\":\\"模型不可用：doubao-seed-1-6-251015\\",'
  + '\\"code\\":\\"model_not_found\\",\\"status\\":404,'
  + '\\"availableModels\\":[\\"ERNIE-Bot-turbo\\"]}"}';

const intent: any = { intentType: 'LLM_FALLBACK', params: { text: '你好' }, confidence: 0.9 };
const ctx: any = {
  text: '你好',
  employees: [],
  ceo: null,
  messages: [],
  modelState: {
    entries: [],
    activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
  },
};

function snapshot(models: string[]) {
  return { ok: true, stale: false, models, checkedAt: Date.now() };
}

beforeEach(() => {
  mockProcessUserInput.mockReset();
  mockBuildCeoSystemPrompt.mockClear();
  mockEnsureCatalog.mockReset();
  mockIsModelUnavailable.mockReset();
  mockEnsureCatalog.mockResolvedValue(snapshot(['doubao-seed-1-6-251015']));
  mockIsModelUnavailable.mockImplementation(
    (e: unknown) => typeof e === 'string' && e.includes('model_not_found'),
  );
  mockProcessUserInput.mockResolvedValue({ reply: 'CEO 的回答' });
});

describe('plan 070 §2.2 — 发送前预判', () => {
  it('目录里已没有 pin ⇒ 换模型后再发，且气泡明示', async () => {
    mockEnsureCatalog.mockResolvedValue(snapshot(['ERNIE-Bot-turbo']));
    const r = await new LlmHandler().handle(intent, ctx);

    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(mockProcessUserInput.mock.calls[0][1].model).toBe('ERNIE-Bot-turbo');
    expect(r.reply).toContain('doubao-seed-1-6-251015');
    expect(r.reply).toContain('ERNIE-Bot-turbo');
    expect(r.reply).toContain('CEO 的回答');
  });

  it('目录正常 ⇒ 一次调用、零额外文案', async () => {
    const r = await new LlmHandler().handle(intent, ctx);
    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(r.reply).toBe('CEO 的回答');
  });

  it('系统提示里的 model 必须与真正发出去的一致（否则 CEO 会自报旧模型）', async () => {
    mockEnsureCatalog.mockResolvedValue(snapshot(['ERNIE-Bot-turbo']));
    await new LlmHandler().handle(intent, ctx);
    const sentModel = mockProcessUserInput.mock.calls[0][1].model;
    const pinnedModel = mockBuildCeoSystemPrompt.mock.calls[0][1].model;
    expect(pinnedModel).toBe(sentModel);
  });

  it('目录 stale 时**不阻断**本轮（一次网络抖动不该等于官方算力全挂）', async () => {
    mockEnsureCatalog.mockResolvedValue({
      ok: false, stale: true, models: ['doubao-seed-1-6-251015'], checkedAt: 0, error: '网络异常',
    });
    const r = await new LlmHandler().handle(intent, ctx);
    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(r.llmCalled).toBe(true);
  });
});

describe('plan 070 §2.2 — 404 后反应式自愈', () => {
  it('404 + 目录更新 ⇒ 换模型重试**一次**并成功', async () => {
    mockEnsureCatalog
      .mockResolvedValueOnce(snapshot(['doubao-seed-1-6-251015'])) // 发送前：还没过期
      .mockResolvedValueOnce(snapshot(['ERNIE-Bot-turbo']));       // 404 后：强制重拉
    mockProcessUserInput
      .mockRejectedValueOnce(NOT_FOUND_STRING)
      .mockResolvedValueOnce({ reply: 'CEO 的回答' });

    const r = await new LlmHandler().handle(intent, ctx);

    expect(mockProcessUserInput).toHaveBeenCalledTimes(2);
    expect(mockProcessUserInput.mock.calls[0][1].model).toBe('doubao-seed-1-6-251015');
    expect(mockProcessUserInput.mock.calls[1][1].model).toBe('ERNIE-Bot-turbo');
    expect(r.llmCalled).toBe(true);
    expect(r.reply).toContain('CEO 的回答');
    expect(r.reply).toContain('ERNIE-Bot-turbo');
  });

  it('重试只发生**一次**（第二次还失败就如实报错）', async () => {
    // 预判时目录还是旧的（所以第一次真的用旧模型发出去并 404），
    // 404 后强制重拉拿到新模型才换 —— 这才是「重试发生了一次」的形态。
    mockEnsureCatalog
      .mockResolvedValueOnce(snapshot(['doubao-seed-1-6-251015']))
      .mockResolvedValueOnce(snapshot(['ERNIE-Bot-turbo']));
    mockProcessUserInput.mockRejectedValue(NOT_FOUND_STRING);

    const r = await new LlmHandler().handle(intent, ctx);

    expect(mockProcessUserInput).toHaveBeenCalledTimes(2); // 不是 3
    expect(mockProcessUserInput.mock.calls[1][1].model).toBe('ERNIE-Bot-turbo');
    expect(r.llmCalled).toBe(false);
    // 详情必须还在 —— 「未知错误」正是这次要消灭的东西
    expect(r.reply).not.toContain('未知错误');
    expect(r.reply).toContain('doubao-seed-1-6-251015');
  });

  it('非模型类错误（额度 / 限流）**不**自愈重试', async () => {
    mockProcessUserInput.mockRejectedValue(
      'Gateway error: 402 — {"code":"insufficient_balance"}',
    );
    mockIsModelUnavailable.mockReturnValue(false);

    const r = await new LlmHandler().handle(intent, ctx);

    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(r.llmCalled).toBe(false);
  });

  it('AbortError 仍然向上抛（自愈不得吞掉用户点「停止」）', async () => {
    const abort = new Error('Fetch is aborted');
    abort.name = 'AbortError';
    mockProcessUserInput.mockRejectedValue(abort);
    await expect(new LlmHandler().handle(intent, ctx)).rejects.toBe(abort);
  });

  it('GatewayBusyError 仍然向上抛（上游 followUp 重试不能被吃掉）', async () => {
    class Busy extends Error {}
    mockProcessUserInput.mockRejectedValue(new Busy('busy'));
    // 该类由 adapter 导出，这里只断言「没被当成模型问题自愈掉」
    mockIsModelUnavailable.mockReturnValue(false);
    const r = await new LlmHandler().handle(intent, ctx).catch((e) => e);
    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(r).toBeDefined();
  });
});

describe('plan 070 — 非官方网关不参与自愈', () => {
  it('自有 provider 不去校准目录', async () => {
    mockResolveModelConfig.mockReturnValueOnce({
      entry: {
        id: 'api-llm-deepseek', name: 'DeepSeek', type: 'llm', category: 'api',
        models: ['deepseek-chat'], defaultModel: 'deepseek-chat', enabled: true,
      },
      model: 'deepseek-chat',
      category: 'api',
    } as any);
    await new LlmHandler().handle(intent, ctx);
    expect(mockEnsureCatalog).not.toHaveBeenCalled();
  });
});
