/**
 * 401/403 的**归因必须只有一份** —— 余额/用量这条路与模型列表那条路共用。
 *
 * ── 真实现场（2026-11-13，用户实测） ─────────────────────────────────────
 *
 * 账号中心里：
 *   · 顶部：「已连接 · 亿检智能体」
 *   · 下面：「余额读取失败：账号服务返回 401」
 *
 * 取证：本机 JWT 的 `exp` 早已到点（TTL 7 天、已过 7.9 小时），
 * 实打 `GET /api/v1/balance` 确实回
 * `401 Invalid or expired credentials for the ddn-hub gateway.`
 * ⇒ **服务端返回 401 是完全正确的**，问题全在客户端：
 *   ① 余额那条路**只「如实记录」了状态码** ⇒ 用户看到一句查不出问题、
 *      也不知道该做什么的提示；
 *   ② 而**模型列表**那条路早就有「登录已失效，请重新登录」的归因
 *      （还有测试钉着）⇒ **同一个 401 在两个界面显示两套话**
 *      ⇒ 这正是本仓反复出现的病：**同一份真相源被漏掉一处**。
 *
 * ── 这个文件钉两件事 ─────────────────────────────────────────────────────
 *
 * ① **行为级**：同一个 401 响应体，模型列表与余额**必须给出同一句归因**。
 * ② **源码级**：两个文件都必须 import 同一个 `classifyGatewayAuthFailure`
 *    —— 防止将来有人把归因逻辑内联回各自的调用点（又分叉一次）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));
vi.mock('../../services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
}));
// ⭐ plan 141 —— 401 降级入口的 mock。fetchOfficialModels / 余额 thunk 在
//   needsRelogin 的 401 上会调 `accountBridgeService.handleAuthFailure()`；
//   旧 mock 没提供它 ⇒ TypeError 被 fetchOfficialModels 的 catch 吞掉 ⇒
//   `reason` 丢失 ⇒ 「归因一致」那条测试误红（本轮实测回归）。
const handleAuthFailureMock = vi.fn();
vi.mock('../../services/accountBridge', () => ({
  getDdnHubAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer test-token' })),
  getDdnHubSessionToken: vi.fn(async () => 'test-token'),
  getCurrentDaoId: vi.fn(async () => 'dao-1'),
  accountBridgeService: { handleAuthFailure: () => handleAuthFailureMock() },
}));

import { fetchOfficialGatewayBalance, registerBalanceErrorSink } from '../officialGatewayThunks';
import { fetchOfficialModels } from '../../services/llm/officialGateway';
import modelReducer from '../modelSlice';
import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { invoke } from '../../services/tauri';
import { stubAccountServiceViaFetch } from '../../test-utils/accountProxy';

const makeStore = () =>
  configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });

/** 造一个带 `code` 的 401 响应体（服务端真实形状）。 */
const INVALID_TOKEN_BODY = JSON.stringify({
  error: {
    message: 'Invalid or expired credentials for the ddn-hub gateway.',
    type: 'invalid_request_error',
    code: 'invalid_api_key',
  },
});

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = vi.fn();
  handleAuthFailureMock.mockReset();
  // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）。
  stubAccountServiceViaFetch(vi.mocked(invoke));
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** 让 fetch 返回一个带 body 的非 2xx 响应。 */
function mockFailure(status: number, body: string) {
  (globalThis.fetch as any).mockResolvedValue({
    ok: false,
    status,
    statusText: '',
    json: async () => JSON.parse(body),
    text: async () => body,
  });
}

/** 跑一次余额 thunk，返回它记下的 `balanceError`。 */
async function balanceErrorFor(): Promise<string | null> {
  let captured: string | null = null;
  registerBalanceErrorSink((reason) => {
    captured = reason;
  });
  await makeStore().dispatch(
    fetchOfficialGatewayBalance({ token: 'test-token', baseUrl: 'https://ddn.test' }) as any,
  );
  return captured;
}

describe('余额接口的 401 —— 必须归因成「请重新登录」，而不是裸状态码', () => {
  it('HTTP 401 ⇒ balanceError 是「登录已失效，请重新登录」', async () => {
    mockFailure(401, INVALID_TOKEN_BODY);
    const err = await balanceErrorFor();
    // 破坏①：改回 `账号服务返回 401` ⇒ 本条会红。
    expect(err).toBe('登录已失效，请重新登录');
  });

  it('⚠️ 不得再显示裸的「账号服务返回 401」（用户看不出该做什么）', async () => {
    mockFailure(401, INVALID_TOKEN_BODY);
    const err = await balanceErrorFor();
    // 破坏②：把归因整段删掉（退回「如实记录状态码」）⇒ 本条会红。
    expect(err ?? '').not.toMatch(/账号服务返回\s*401/);
  });

  it('账号被停用（401 + account_disabled）⇒ 不得说「请重新登录」', async () => {
    // 重新登录**修不好**一个被停用的账号 —— 那是两种不同的补救。
    mockFailure(401, JSON.stringify({ error: { code: 'account_disabled' } }));
    const err = await balanceErrorFor();
    expect(err).toMatch(/停用/);
    expect(err ?? '').not.toMatch(/请重新登录/);
  });

  it('非 401/403 的失败仍按「如实记录状态码」处理（归因只管认证失败）', async () => {
    mockFailure(500, 'boom');
    const err = await balanceErrorFor();
    expect(err).toMatch(/500/);
  });
});

describe('⭐ 同一份真相源：模型列表与余额对同一个 401 必须给出同一句归因', () => {
  it('同一个 401 body ⇒ 两条路的归因文案逐字一致', async () => {
    mockFailure(401, INVALID_TOKEN_BODY);

    const models = await fetchOfficialModels({
      token: 'test-token',
      baseUrl: 'https://ddn.test',
    });
    const balanceErr = await balanceErrorFor();

    expect(models.ok).toBe(false);
    expect(models.reason).toBe('no-api-key');
    // 破坏③：让余额那边退回自己的口径 ⇒ 本条会红。
    expect(balanceErr).toBe(models.error);
  });

  it('账号被停用时，两条路的归因也一致', async () => {
    const body = JSON.stringify({ error: { code: 'account_disabled' } });
    mockFailure(401, body);

    const models = await fetchOfficialModels({
      token: 'test-token',
      baseUrl: 'https://ddn.test',
    });
    const balanceErr = await balanceErrorFor();

    expect(models.reason).toBe('account-disabled');
    expect(balanceErr).toBe(models.error);
  });
});

describe('⭐ plan 141（T7）—— 401 必须走真正的降级，而不只是改文案', () => {
  it('needsRelogin 的 401（invalid_api_key）⇒ handleAuthFailure 被调用', async () => {
    mockFailure(401, INVALID_TOKEN_BODY);
    await balanceErrorFor();
    // 破坏①：把 `if (failure.needsRelogin) handleAuthFailure()` 删掉 ⇒ 本条红。
    expect(handleAuthFailureMock).toHaveBeenCalledTimes(1);
  });

  it('账号被停用（401 + account_disabled）⇒ 不触发重新登录降级', async () => {
    mockFailure(401, JSON.stringify({ error: { code: 'account_disabled' } }));
    await balanceErrorFor();
    // 破坏②：不判 needsRelogin、无条件降级 ⇒ 本条红。
    expect(handleAuthFailureMock).not.toHaveBeenCalled();
  });

  it('模型列表的 needsRelogin 401 也触发降级（两条路同一机制）', async () => {
    mockFailure(401, INVALID_TOKEN_BODY);
    await fetchOfficialModels({ token: 'test-token', baseUrl: 'https://ddn.test' });
    expect(handleAuthFailureMock).toHaveBeenCalledTimes(1);
  });
});

describe('⭐ 源码级守卫：两个调用点必须 import 同一个归因函数', () => {
  const WEB_SRC = path.resolve(__dirname, '..', '..');

  function readSrc(rel: string): string {
    // ⭐ 先剥注释再匹配 —— 否则注释里举的例子会让判据恒绿
    //   （本仓教训：读源码的守卫必须先剥注释再匹配）。
    return stripSourceComments(readFileSync(path.join(WEB_SRC, rel), 'utf8'));
  }

  it('officialGateway.ts（模型列表）必须用共享归因', () => {
    const src = readSrc('services/llm/officialGateway.ts');
    expect(src).toMatch(/import[^;]*classifyGatewayAuthFailure[^;]*from\s*['"]\.\/llmSetupPrompt['"]/);
  });

  it('officialGatewayThunks.ts（余额/用量）必须用共享归因', () => {
    const src = readSrc('store/officialGatewayThunks.ts');
    expect(src).toMatch(
      /import[^;]*classifyGatewayAuthFailure[^;]*from\s*['"][^'"]*llmSetupPrompt['"]/,
    );
  });

  it('⛔ 「哪些状态码要归因」也不得散落（必须用共享的 status 判定）', () => {
    // 破坏④：把 `isGatewayAuthFailureStatus(res.status)` 换回
    //   `res.status === 401 || res.status === 403` ⇒ 本条会红。
    //   为什么也要管：将来加一个 407 之类，两处很容易只改一处。
    for (const rel of ['services/llm/officialGateway.ts', 'store/officialGatewayThunks.ts']) {
      const src = readSrc(rel);
      expect(src).toMatch(/isGatewayAuthFailureStatus\(/);
      expect(src).not.toMatch(/res\.status\s*===\s*401/);
    }
  });

  it('⛔ 两个调用点都不得自己内联一份 401 归因', () => {
    // 破坏⑤：把共享函数换回各自内联 ⇒ 两条 import 断言会红。
    //   这条是兜底：防止有人「顺手复制一份过去」。
    const files = ['services/llm/officialGateway.ts', 'store/officialGatewayThunks.ts'];
    for (const rel of files) {
      const src = readSrc(rel);
      // 归因的**语义标记**只能出现在共享函数里
      expect(src).not.toMatch(/no-api-key['"]\s*,\s*error:\s*['"]登录已失效/);
    }
  });
});
