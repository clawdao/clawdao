/**
 * plan 076 W3 —— `im_test_connection` 的守卫。
 *
 * ⭐ 用 **fetch 打桩**把每个平台分支都测到（不依赖公网、不 flaky）。
 *
 * ⭐⭐ 重点断言那些**与 Rust 不一致就会静默出错**的地方：
 *   ① 企业微信的 platform 键是 **`wechat-work`**（不是 `wecom`）
 *   ② Discord 的错误文案是 `Discord API error: {text}`（**不带状态码**）
 *   ③ Discord 的 `discriminator === "0"` ⇒ 只返回用户名（不带 `#0`）
 *   ④ 飞书取 bot 信息失败 ⇒ **报错**（不是"降级成默认名"）
 *   ⑤ QQ 失败 ⇒ suggestion 为「请检查 App ID 和 Token 是否正确」
 *   ⑥ 未知平台 ⇒ verdict = **`warn`**（不是 pass）
 *   ⑦ 凭证缺失 ⇒ **一个网络请求都不发**
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import { imTestConnection } from '../commands/im-test';

const realFetch = globalThis.fetch;

/** 记录每次 fetch 调用（URL + 次数）。 */
let calls: string[] = [];

/** 让 fetch 返回一串预设响应（按调用顺序）。 */
function mockFetch(responses: Array<{ json?: unknown; text?: string; status?: number }>) {
  let i = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    const status = r.status ?? 200;
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status });
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  // 默认：所有请求都失败（用于验证错误文案）
  // ⭐ `as unknown as` 是必要的 —— 零参抛错的 mock 与 fetch 的签名不重叠，
  //   直接 `as typeof fetch` 会触发 TS2352（`im-login-commands.test.ts` 里
  //   那 2 个**既有**错误就是这个模式）。
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('im_test_connection —— 凭证检查', () => {
  test('⭐ token 为空 ⇒ fail，且**一个网络请求都不发**', async () => {
    const r = await imTestConnection({ config: { platform: 'telegram' } });
    expect(r.verdict).toBe('fail');
    expect(r.platform).toBe('telegram');
    expect(r.checks).toHaveLength(1);
    expect(r.checks[0].code).toBe('missing_credentials');
    expect(r.checks[0].level).toBe('fail');
    expect(r.checks[0].message).toBe('telegram 未配置 Token/API Key');
    expect(r.checks[0].suggestion).toBe('请在配置中填写平台凭证');
    expect(calls).toHaveLength(0);
  });

  test('token 是空串 ⇒ 同样判为缺失', async () => {
    const r = await imTestConnection({ config: { platform: 'qq', token: '' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[0].code).toBe('missing_credentials');
    expect(calls).toHaveLength(0);
  });

  test('凭证齐全 ⇒ 先记一条 credentials_present', async () => {
    mockFetch([{ json: { ok: true, result: { username: 'clawdao_bot' } } }]);
    const r = await imTestConnection({ config: { platform: 'telegram', token: 'T' } });
    expect(r.checks[0].code).toBe('credentials_present');
    expect(r.checks[0].level).toBe('pass');
    expect(r.checks[0].suggestion).toBeNull();
  });

  test('tested_at 是秒级时间戳', async () => {
    const before = Math.floor(Date.now() / 1000);
    const r = await imTestConnection({ config: { platform: 'telegram' } });
    expect(r.tested_at).toBeGreaterThanOrEqual(before);
    expect(r.tested_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });
});

describe('im_test_connection —— telegram', () => {
  test('认证成功 ⇒ 消息带 @username', async () => {
    mockFetch([{ json: { ok: true, result: { username: 'clawdao_bot' } } }]);
    const r = await imTestConnection({ config: { platform: 'telegram', token: 'T' } });
    expect(r.verdict).toBe('pass');
    expect(r.checks[1].code).toBe('auth_check');
    expect(r.checks[1].level).toBe('pass');
    expect(r.checks[1].message).toBe('认证成功：@clawdao_bot');
    expect(calls[0]).toBe('https://api.telegram.org/botT/getMe');
  });

  test('⭐ 缺 username ⇒ 用 "unknown"（Rust 的 unwrap_or）', async () => {
    mockFetch([{ json: { ok: true, result: {} } }]);
    const r = await imTestConnection({ config: { platform: 'telegram', token: 'T' } });
    expect(r.checks[1].message).toBe('认证成功：@unknown');
  });

  test('ok=false ⇒ 失败并带厂商的 description', async () => {
    mockFetch([{ json: { ok: false, description: 'Unauthorized' } }]);
    const r = await imTestConnection({ config: { platform: 'telegram', token: 'T' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].level).toBe('fail');
    expect(r.checks[1].message).toBe('认证失败：Unauthorized');
    expect(r.checks[1].suggestion).toBe('请检查 Bot Token 是否正确');
  });

  test('网络不通 ⇒ 文案是 HTTP request failed', async () => {
    const r = await imTestConnection({ config: { platform: 'telegram', token: 'T' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].message).toBe('认证失败：HTTP request failed: network down');
  });
});

describe('im_test_connection —— discord', () => {
  test('discriminator 为 "0" ⇒ 只返回用户名（不带 #0）', async () => {
    mockFetch([{ json: { username: 'claw', discriminator: '0' } }]);
    const r = await imTestConnection({ config: { platform: 'discord', token: 'D' } });
    expect(r.verdict).toBe('pass');
    expect(r.checks[1].message).toBe('认证成功：@claw');
  });

  test('discriminator 非 0 ⇒ username#discriminator', async () => {
    mockFetch([{ json: { username: 'claw', discriminator: '1234' } }]);
    const r = await imTestConnection({ config: { platform: 'discord', token: 'D' } });
    expect(r.checks[1].message).toBe('认证成功：@claw#1234');
  });

  test('⭐ 缺 discriminator ⇒ 兜底 "0000" ⇒ 拼成 username#0000', async () => {
    mockFetch([{ json: { username: 'claw' } }]);
    const r = await imTestConnection({ config: { platform: 'discord', token: 'D' } });
    expect(r.checks[1].message).toBe('认证成功：@claw#0000');
  });

  test('⭐ 非 2xx ⇒ 文案是 "Discord API error: {text}"（**不带状态码**）', async () => {
    mockFetch([{ status: 401, text: '{"message":"401: Unauthorized"}' }]);
    const r = await imTestConnection({ config: { platform: 'discord', token: 'D' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].message).toBe('认证失败：Discord API error: {"message":"401: Unauthorized"}');
    // ⭐ Rust 文案里**没有** `error (状态码):` 这种前缀
    expect(r.checks[1].message).not.toContain('error (');
  });

  test('请求头用 Authorization: Bot <token>', async () => {
    let seen: string | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen = (init?.headers as Record<string, string>)?.Authorization;
      return new Response(JSON.stringify({ username: 'x', discriminator: '0' }), { status: 200 });
    }) as typeof fetch;
    await imTestConnection({ config: { platform: 'discord', token: 'DTK' } });
    expect(seen).toBe('Bot DTK');
  });
});

describe('im_test_connection —— dingtalk', () => {
  test('⭐ 只提示走扫码配置，不发请求', async () => {
    const r = await imTestConnection({ config: { platform: 'dingtalk', token: 'x' } });
    expect(r.verdict).toBe('pass');
    expect(r.checks).toHaveLength(2);
    expect(r.checks[1].code).toBe('platform_check');
    expect(r.checks[1].level).toBe('info');
    expect(r.checks[1].message).toBe('钉钉连通性测试建议使用扫码配置');
    expect(r.checks[1].suggestion).toBe('点击「扫码配置钉钉」获取凭证');
    expect(calls).toHaveLength(0);
  });
});

describe('im_test_connection —— feishu', () => {
  const cfg = { platform: 'feishu', token: 'T', app_id: 'app1', api_secret: 'sec1' };

  test('认证成功 ⇒ 消息带 bot 名', async () => {
    mockFetch([
      { json: { code: 0, tenant_access_token: 'tt' } },
      { json: { code: 0, bot: { app_name: '我的机器人' } } },
    ]);
    const r = await imTestConnection({ config: cfg });
    expect(r.verdict).toBe('pass');
    expect(r.checks[1].message).toBe('飞书认证成功：我的机器人');
  });

  test('bot info 的 code 非 0 ⇒ 兜底「飞书机器人」', async () => {
    mockFetch([{ json: { code: 0, tenant_access_token: 'tt' } }, { json: { code: 999 } }]);
    const r = await imTestConnection({ config: cfg });
    expect(r.verdict).toBe('pass');
    expect(r.checks[1].message).toBe('飞书认证成功：飞书机器人');
  });

  test('⭐ bot info 拿不到 ⇒ **报错**（不是静默降级成默认名）', async () => {
    mockFetch([{ json: { code: 0, tenant_access_token: 'tt' } }, { status: 500, text: 'oops' }]);
    const r = await imTestConnection({ config: cfg });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].level).toBe('fail');
    expect(r.checks[1].message).toContain('飞书认证失败');
    expect(r.checks[1].suggestion).toBe('请检查 App ID 和 App Secret 是否正确');
  });

  test('token 未填 ⇒ 直接 missing_credentials（先于 app 凭证检查）', async () => {
    const r = await imTestConnection({
      config: { platform: 'feishu', app_id: 'app1', api_secret: 'sec1' },
    });
    expect(r.verdict).toBe('fail');
    expect(r.checks).toHaveLength(1);
    expect(r.checks[0].code).toBe('missing_credentials');
    expect(calls).toHaveLength(0);
  });

  test('app_id / api_secret 缺失 ⇒ missing_app_credentials', async () => {
    const r = await imTestConnection({ config: { platform: 'feishu', token: 'T' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].code).toBe('missing_app_credentials');
    expect(r.checks[1].message).toBe('飞书 App ID 或 App Secret 未填写');
    expect(calls).toHaveLength(0);
  });

  test('token 接口 code 非 0 ⇒ 失败并带厂商 msg', async () => {
    mockFetch([{ json: { code: 10003, msg: 'app not found' } }]);
    const r = await imTestConnection({ config: cfg });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].message).toBe('飞书认证失败：app not found');
  });
});

describe('im_test_connection —— 企业微信（wechat-work）', () => {
  test('⭐ platform 键是 wechat-work（不是 wecom）⇒ 走 credentials_valid 分支', async () => {
    const r = await imTestConnection({
      config: { platform: 'wechat-work', token: 'bot1', api_secret: 'sec' },
    });
    expect(r.verdict).toBe('pass');
    expect(r.checks).toHaveLength(2);
    expect(r.checks[1].code).toBe('credentials_valid');
    expect(r.checks[1].level).toBe('pass');
    expect(r.checks[1].message).toBe('企业微信凭证已填写');
    expect(r.checks[1].suggestion).toBe('启动 Gateway 后将自动连接 WebSocket');
    expect(calls).toHaveLength(0);
  });

  test('缺 Secret ⇒ missing_bot_credentials', async () => {
    const r = await imTestConnection({
      config: { platform: 'wechat-work', token: 'bot1' },
    });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].code).toBe('missing_bot_credentials');
    expect(r.checks[1].message).toBe('企业微信 Bot ID 或 Secret 未填写');
  });
});

describe('im_test_connection —— qq', () => {
  test('认证成功', async () => {
    mockFetch([{ json: { access_token: 'at', expires_in: 7200 } }]);
    const r = await imTestConnection({
      config: { platform: 'qq', token: 'secret', app_id: 'app1' },
    });
    expect(r.verdict).toBe('pass');
    expect(r.checks[1].message).toBe('QQ 认证成功');
  });

  test('⭐ 失败 ⇒ suggestion 是「请检查 App ID 和 Token 是否正确」', async () => {
    mockFetch([{ json: { message: 'invalid appid' } }]);
    const r = await imTestConnection({
      config: { platform: 'qq', token: 'secret', app_id: 'app1' },
    });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].message).toBe('QQ 认证失败：invalid appid');
    expect(r.checks[1].suggestion).toBe('请检查 App ID 和 Token 是否正确');
  });

  test('缺 app_id ⇒ missing_bot_credentials', async () => {
    const r = await imTestConnection({ config: { platform: 'qq', token: 'secret' } });
    expect(r.verdict).toBe('fail');
    expect(r.checks[1].code).toBe('missing_bot_credentials');
    expect(r.checks[1].message).toBe('QQ App ID 或 Token 未填写');
  });
});

describe('im_test_connection —— 未知平台', () => {
  test('⭐ verdict 是 warn（不是 pass）', async () => {
    const r = await imTestConnection({ config: { platform: 'popo', token: 'x' } });
    expect(r.verdict).toBe('warn');
    expect(r.checks[1].code).toBe('platform_check');
    expect(r.checks[1].level).toBe('info');
    expect(r.checks[1].message).toBe('popo 平台的连通性测试尚未实现');
    expect(r.checks[1].suggestion).toBeNull();
  });
});
