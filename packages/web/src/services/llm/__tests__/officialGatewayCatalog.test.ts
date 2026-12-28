/**
 * plan 070 · 官方网关「模型目录」真值闭环 —— 纯逻辑测试
 *
 * ⚠️ 每条用例都配一条**反向变异**（改实现必须变红），否则测的是替身。
 *   变异点写在各 describe 的末尾注释里，验收时必须真的改一遍跑一遍。
 *
 * 事故背景（2026-10-18 实测）：平台把 `doubao-seed-1-6-251015` 换成
 * `ERNIE-Bot-turbo`，客户端一直发旧模型，服务端 404，用户只看到「未知错误」。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFetchOfficialModels = vi.hoisted(() => vi.fn());

vi.mock('../officialGateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../officialGateway')>();
  return { ...actual, fetchOfficialModels: mockFetchOfficialModels };
});

import {
  ensureOfficialGatewayCatalog,
  reconcilePinnedModel,
  isModelUnavailableFailure,
  shouldSelfHealModel,
  resetOfficialGatewayCatalogCache,
  OFFICIAL_CATALOG_TTL_MS,
} from '../officialGatewayCatalog';
import {
  parseGatewayAvailableModels,
  parseRejectedModelKey,
  buildModelNotAllowedCopy,
  resolveChatFailure,
  extractGatewayErrorText,
} from '../llmSetupPrompt';
import { isOfficialGatewayEntry } from '../officialGateway';

const GATEWAY_ENTRY = {
  id: 'api-llm-ddn-official',
  name: 'DDN 官方算力',
  providerId: 'ddn-official',
  type: 'llm' as const,
  category: 'remote' as const,
  models: ['doubao-seed-1-6-251015'],
  defaultModel: 'doubao-seed-1-6-251015',
  enabled: true,
};

/** 真实链路上的错误字符串（Tauri `Err(String)` 序列化后的形态）。 */
const REAL_404 = 'Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败: 404: '
  + '{\\"message\\":\\"模型不可用：doubao-seed-1-6-251015\\",'
  + '\\"type\\":\\"invalid_request_error\\",\\"param\\":null,'
  + '\\"code\\":\\"model_not_found\\",\\"status\\":404,'
  + '\\"availableModels\\":[\\"ERNIE-Bot-turbo\\"]}"}';

beforeEach(() => {
  resetOfficialGatewayCatalogCache();
  mockFetchOfficialModels.mockReset();
});

describe('plan 070 A1 — 字符串形态的错误不能再变成「未知错误」', () => {
  it('纯字符串（无 .message 属性）也能取出完整原文', () => {
    const t = extractGatewayErrorText(REAL_404);
    expect(t).toContain('model_not_found');
    expect(t).toContain('doubao-seed-1-6-251015');
  });

  it('resolveChatFailure 对纯字符串给出带模型名 + 可用模型的文案', () => {
    const r = resolveChatFailure(REAL_404, 'official-gateway');
    expect(r.isGuided).toBe(true);
    expect(r.reason).toBe('model-not-allowed');
    expect(r.copy).toContain('doubao-seed-1-6-251015');
    expect(r.copy).toContain('ERNIE-Bot-turbo');
    expect(r.copy).not.toContain('未知错误');
  });

  // ⚠️ 反向变异：把 llm-handler / useCeoChat 的 `err?.message` 改回去 ⇒ 必须红。
  //   判据是 `not.toContain('未知错误')` —— 它正是用户 2026-10-18 看到的那句。
});

describe('plan 070 A2 — pin 与目录对账', () => {
  it('模型已下线 → 切到目录第一个，并给出 from/to', () => {
    const r = reconcilePinnedModel(GATEWAY_ENTRY as any, ['ERNIE-Bot-turbo'], 'doubao-seed-1-6-251015');
    expect(r.switched).toBe(true);
    expect(r.from).toBe('doubao-seed-1-6-251015');
    expect(r.to).toBe('ERNIE-Bot-turbo');
    expect(r.model).toBe('ERNIE-Bot-turbo');
  });

  it('模型仍在目录内 → 不切（正常路径零动作）', () => {
    const r = reconcilePinnedModel(GATEWAY_ENTRY as any, ['doubao-seed-1-6-251015', 'ERNIE-Bot-turbo'], 'doubao-seed-1-6-251015');
    expect(r.switched).toBe(false);
    expect(r.model).toBe('doubao-seed-1-6-251015');
  });

  it('目录为空 → 判为「不知道」，绝不瞎换', () => {
    // 「平台说目录是空的」≠「你选错了」。此时换成一个未知模型
    // 会把一次可诊断的失败换成不可诊断的失败。
    const r = reconcilePinnedModel(GATEWAY_ENTRY as any, [], 'doubao-seed-1-6-251015');
    expect(r.switched).toBe(false);
    expect(r.model).toBe('doubao-seed-1-6-251015');
  });

  it('按平台给的顺序取第一个（白名单顺序即运营的显式排序）', () => {
    const r = reconcilePinnedModel(GATEWAY_ENTRY as any, ['ERNIE-Bot-turbo', 'ERNIE-4.0'], 'gone');
    expect(r.model).toBe('ERNIE-Bot-turbo');
  });
});

describe('plan 070 A4 — 目录同步失败必须可见，且不吞掉上一次的目录', () => {
  it('失败 → stale:true，并保留上一次成功拿到的模型', async () => {
    mockFetchOfficialModels.mockResolvedValueOnce({ ok: true, models: ['ERNIE-Bot-turbo'] });
    const first = await ensureOfficialGatewayCatalog();
    expect(first.ok).toBe(true);
    expect(first.stale).toBe(false);

    mockFetchOfficialModels.mockResolvedValueOnce({ ok: false, models: [], error: '网络异常' });
    const second = await ensureOfficialGatewayCatalog({ force: true });
    expect(second.ok).toBe(false);
    expect(second.stale).toBe(true);
    expect(second.error).toBe('网络异常');
    // 用户的目录选择不该被一次抖动清空
    expect(second.models).toEqual(['ERNIE-Bot-turbo']);
  });

  it('TTL 内不重复打网络；force 立刻重拉', async () => {
    mockFetchOfficialModels.mockResolvedValue({ ok: true, models: ['ERNIE-Bot-turbo'] });
    await ensureOfficialGatewayCatalog();
    await ensureOfficialGatewayCatalog();
    expect(mockFetchOfficialModels).toHaveBeenCalledTimes(1);

    await ensureOfficialGatewayCatalog({ force: true });
    expect(mockFetchOfficialModels).toHaveBeenCalledTimes(2);
  });

  it('失败**不**写缓存 —— 否则一次抖动会锁死一个 TTL', async () => {
    mockFetchOfficialModels.mockResolvedValueOnce({ ok: false, models: [], error: 'x' });
    await ensureOfficialGatewayCatalog();
    mockFetchOfficialModels.mockResolvedValueOnce({ ok: true, models: ['ERNIE-Bot-turbo'] });
    const second = await ensureOfficialGatewayCatalog();
    // 没有 TTL 门槛（默认 now 距上次成功是 0 > TTL？不会），必须真的重新拉了
    expect(mockFetchOfficialModels).toHaveBeenCalledTimes(2);
    expect(second.ok).toBe(true);
  });

  it('TTL 常量有值（守卫：把它改成 0 会让每个模型调用都打一次网络）', () => {
    expect(OFFICIAL_CATALOG_TTL_MS).toBeGreaterThan(60_000);
  });
});

describe('plan 070 — 失败判定只认错误码，不猜文案', () => {
  it('404 model_not_found → 是模型问题', () => {
    expect(isModelUnavailableFailure(REAL_404)).toBe(true);
    expect(isModelUnavailableFailure('Gateway error: 403 — model_not_in_allowlist')).toBe(true);
  });

  it('额度 / 限流 / 厂商故障 → 不是模型问题（不得触发自愈重试）', () => {
    expect(isModelUnavailableFailure('Gateway error: 402 — insufficient_balance')).toBe(false);
    expect(isModelUnavailableFailure('Gateway error: 429 — rate_limit_exceeded')).toBe(false);
    expect(isModelUnavailableFailure('Gateway error: 502 — upstream_error')).toBe(false);
    expect(isModelUnavailableFailure(new Error('boom'))).toBe(false);
  });

  it('自愈只对官方网关条目开', () => {
    expect(shouldSelfHealModel(GATEWAY_ENTRY as any)).toBe(true);
    expect(shouldSelfHealModel({ id: 'api-llm-deepseek', name: 'DeepSeek' } as any)).toBe(false);
    expect(shouldSelfHealModel(null)).toBe(false);
    expect(isOfficialGatewayEntry(GATEWAY_ENTRY as any)).toBe(true);
  });
});

describe('plan 070 A5 — availableModels 三态：列表 / 空列表 / 字段缺失', () => {
  it('从真实 wire 字符串里挖出列表', () => {
    expect(parseGatewayAvailableModels(REAL_404)).toEqual(['ERNIE-Bot-turbo']);
  });

  it('从结构化对象里挖出列表（双层包裹 error.error）', () => {
    expect(
      parseGatewayAvailableModels({ error: { code: 'model_not_found', availableModels: ['A', 'B', 'A'] } }),
    ).toEqual(['A', 'B']);
  });

  it('字段存在但为空数组 → 返回 []（≠ null）', () => {
    expect(parseGatewayAvailableModels({ error: { availableModels: [] } })).toEqual([]);
  });

  it('字段缺失 → null', () => {
    expect(parseGatewayAvailableModels({ error: { code: 'insufficient_balance' } })).toBeNull();
    expect(parseGatewayAvailableModels('网关错误：余额不足')).toBeNull();
    expect(parseGatewayAvailableModels(undefined)).toBeNull();
  });

  it('非 JSON 字符串不会炸', () => {
    expect(parseGatewayAvailableModels('这不是 JSON {{{')).toBeNull();
  });

  // ⚠️ 反向变异：把空数组也返回 null ⇒ 「平台说目录是空的」会被误读成
  //   「平台没告诉我们」，文案就从「找运营」变成「换一个」（都是错的引导）。
});

describe('plan 070 — 文案三形态', () => {
  it('有模型名 + 有列表 → 告诉他换到哪个', () => {
    const copy = buildModelNotAllowedCopy(REAL_404);
    expect(copy).toContain('doubao-seed-1-6-251015');
    expect(copy).toContain('ERNIE-Bot-turbo');
  });

  it('有模型名 + 列表为空 → 说清这是平台侧的事，不是他的设置', () => {
    const copy = buildModelNotAllowedCopy({ error: { message: '模型不可用：X', availableModels: [] } });
    expect(copy).toContain('X');
    expect(copy).toContain('平台侧');
  });

  it('没有模型名 → 退回静态文案，绝不编造一个模型名', () => {
    expect(buildModelNotAllowedCopy({ error: { code: 'model_not_found' } })).toBeNull();
    expect(parseRejectedModelKey('网关错误')).toBeNull();
  });

  it('403 文案形状同样能捞出模型名', () => {
    expect(parseRejectedModelKey('模型不在可用范围内：ERNIE-Bot-turbo')).toBe('ERNIE-Bot-turbo');
  });

  it('列表很长时只列前 3 个（气泡是给「下一步」用的，不是清单）', () => {
    const many = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const copy = buildModelNotAllowedCopy({ error: { message: '模型不可用：old', availableModels: many } });
    expect(copy).toContain('m1、m2、m3');
    expect(copy).not.toContain('m4');
    expect(copy).toContain('5 个');
  });

  // ⚠️ 反向变异：把 buildModelNotAllowedCopy 改回固定文案 ⇒ 本 describe 全红。
});

describe('plan 070 — 归因闸门不得被绕过（Δ177 的教训）', () => {
  it('非官方网关的 model_not_found 不套「已为你切换」的官方口径', () => {
    const r = resolveChatFailure(REAL_404, 'other-provider');
    expect(r.isGuided).toBe(false);
    // 但原文必须保留 —— 第三方原文往往比替它编的话更有用
    expect(r.copy).toContain('model_not_found');
  });
});
