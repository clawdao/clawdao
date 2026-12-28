/**
 * pi-gateway-employee-credential.test.ts — 下发**策略**的行为覆盖（plan 065 Δ282）。
 *
 * 与 `gatewayEmployeeCredentialWiring.test.ts`（渲染侧静态守卫）分工：
 * 那一条钉「接线与顺序」，本条钉**策略函数的语义**。
 *
 * ⭐ 为什么策略值得单独测：它包着 SDK 的 `setRuntimeApiKey`，
 *   而 SDK 那层是**别人的**代码、我们不测它。我们自己的判断有三个
 *   ——「什么时候算开」「空令牌怎么办」「provider 是哪个」——
 *   每一个都能独立错，且错了的表现都是「401 但看不出为什么」。
 */
import { afterEach, describe, expect, test } from 'bun:test';

import {
  GATEWAY_EMPLOYEE_CREDENTIAL_ENV,
  OFFICIAL_GATEWAY_PROVIDER_ID,
  applyGatewayCredential,
  gatewayEmployeeCredentialEnabled,
  type RuntimeCredentialSink,
} from '../official-gateway-credential';

/** 记录调用序列的 runtime 替身。 */
function makeSink() {
  const calls: Array<{ op: 'set' | 'remove'; providerId: string; key?: string }> = [];
  const sink: RuntimeCredentialSink = {
    async setRuntimeApiKey(providerId, apiKey) {
      calls.push({ op: 'set', providerId, key: apiKey });
    },
    async removeRuntimeApiKey(providerId) {
      calls.push({ op: 'remove', providerId });
    },
  };
  return { sink, calls };
}

function withGate(value: string | undefined, fn: () => void): void {
  const saved = process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
  if (value === undefined) delete process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
  else process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV] = value;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
    else process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV] = saved;
  }
}

/** 异步版本（bun 的 afterEach 不接受 async fn 的返回值问题在此规避）。 */
async function withGateAsync(value: string | undefined, fn: () => Promise<void>): Promise<void> {
  const saved = process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
  if (value === undefined) delete process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
  else process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV] = value;
  try {
    await fn();
  } finally {
    if (saved === undefined) delete process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
    else process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV] = saved;
  }
}

afterEach(() => {
  delete process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
});

describe('闸门（2026-10-11 翻转）：默认开 + 请求级判据，env 只作紧急止血', () => {
  test('① ⭐ 未设 env = **开**（默认关会挡住用户可见的开关）', () => {
    withGate(undefined, () => {
      expect(gatewayEmployeeCredentialEnabled()).toBe(true);
    });
  });

  test('② 只有 0 / false / off 算关，其余（含未设、1、空串、yes、2）都算开', () => {
    for (const [value, expected] of [
      ['0', false], ['false', false], ['OFF', false], [' off ', false],
      [undefined, true], ['1', true], [' true ', true], ['TRUE', true],
      ['', true], ['   ', true], ['yes', true], ['2', true],
    ] as Array<[string | undefined, boolean]>) {
      withGate(value, () => {
        expect(gatewayEmployeeCredentialEnabled(), `env=${JSON.stringify(value)} 判错了`).toBe(expected);
      });
    }
  });

  test('③ ⭐⭐ 本轮 provider 不是网关 ⇒ 一个调用都不许发生（默认开的正确性全靠这条）', async () => {
    // 这就是「默认开为什么安全」的根据：真正的判据是**请求**，
    // 不是部署期 env。没开官方算力的用户，这一轮 provider 是 minimax/deepseek
    // ⇒ 一次 runtime 写入都没有。
    const { sink, calls } = makeSink();
    for (const provider of ['minimax-cn', 'deepseek', undefined, null, '']) {
      await applyGatewayCredential(sink, 'lims_secret', provider as any);
    }
    expect(calls, '非网关 provider 却动了 runtime ⇒ 默认开会让未开开关的用户被改写').toEqual([]);
  });

  test('④ env 显式关（紧急止血）⇒ 即使 provider 是网关也不许下发', async () => {
    const { sink, calls } = makeSink();
    await withGateAsync('0', async () => {
      const outcome = await applyGatewayCredential(
        sink, 'lims_secret', OFFICIAL_GATEWAY_PROVIDER_ID,
      );
      expect(outcome).toBe('disabled');
    });
    expect(calls, '紧急止血开着却仍然动了 runtime ⇒ 这条分支形同虚设').toEqual([]);
  });
});

describe('Δ282 开启时的下发语义', () => {
  test('⑤ 有令牌 ⇒ setRuntimeApiKey，且 provider 必须是网关', async () => {
    const { sink, calls } = makeSink();
    await withGateAsync('1', async () => {
      expect(await applyGatewayCredential(sink, 'lims_secret', OFFICIAL_GATEWAY_PROVIDER_ID)).toBe('applied');
    });
    expect(calls).toEqual([{ op: 'set', providerId: OFFICIAL_GATEWAY_PROVIDER_ID, key: 'lims_secret' }]);
  });

  test('⑥ ⭐ 令牌会 trim，且空白串按「没有令牌」处理（不是设成空 key）', async () => {
    const { sink, calls } = makeSink();
    await withGateAsync('1', async () => {
      expect(await applyGatewayCredential(sink, '  lims_padded  ', OFFICIAL_GATEWAY_PROVIDER_ID)).toBe('applied');
    });
    // 带空格发出去 ⇒ 头部变成 `Bearer  lims_…`（双空格），而 401 的原因
    // 会指向「令牌无效」而不是「你多打了空格」。
    expect(calls[0]?.key).toBe('lims_padded');

    const blank = makeSink();
    await withGateAsync('1', async () => {
      expect(await applyGatewayCredential(blank.sink, '   ', OFFICIAL_GATEWAY_PROVIDER_ID)).toBe('cleared');
    });
    expect(
      blank.calls,
      `空白串被当成了有效令牌：${JSON.stringify(blank.calls)} —— `
      + '空 key 的 Authorization 头会得到一个更难查的 401',
    ).toEqual([{ op: 'remove', providerId: OFFICIAL_GATEWAY_PROVIDER_ID }]);
  });

  test('⑦ ⭐ 没有令牌时**必须清掉上一轮的**（这是「每轮重取」的另一半）', async () => {
    const { sink, calls } = makeSink();
    await withGateAsync('1', async () => {
      await applyGatewayCredential(sink, 'lims_first', OFFICIAL_GATEWAY_PROVIDER_ID);
      // 用户登出 / 令牌过期：渲染侧这一轮发来空。
      expect(await applyGatewayCredential(sink, undefined, OFFICIAL_GATEWAY_PROVIDER_ID)).toBe('cleared');
    });
    expect(calls).toEqual([
      { op: 'set', providerId: OFFICIAL_GATEWAY_PROVIDER_ID, key: 'lims_first' },
      { op: 'remove', providerId: OFFICIAL_GATEWAY_PROVIDER_ID },
    ]);
  });

  test('⑧ ⭐ 换令牌 = 再 set 一次（不是叠加、不是覆盖成 null）', async () => {
    const { sink, calls } = makeSink();
    await withGateAsync('1', async () => {
      await applyGatewayCredential(sink, 'lims_old', OFFICIAL_GATEWAY_PROVIDER_ID);
      expect(await applyGatewayCredential(sink, 'lims_new', OFFICIAL_GATEWAY_PROVIDER_ID)).toBe('applied');
    });
    expect(calls.map((c) => c.key)).toEqual(['lims_old', 'lims_new']);
  });
});
