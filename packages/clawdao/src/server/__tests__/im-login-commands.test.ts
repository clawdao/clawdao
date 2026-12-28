/**
 * plan 076 W3 —— **IM 扫码登录族**（12 条命令）的守卫。
 *
 * ⭐ 用 **fetch 打桩**把每个平台的分支都测到（不依赖公网、不 flaky）：
 * - 钉钉：SUCCESS / 凭据不全 / EXPIRED / 等待中
 * - 飞书：拿到凭据 ⇒ done；没拿到 ⇒ WAITING；isLark ⇒ 换 base
 * - POPO：CREATED ⇒ done；否则继续轮询
 * - NIM：status==1 ⇒ BOUND；否则 WAITING
 * - 微信：confirmed / expired / error / 继续等
 * - 企业微信：bot_info 齐 ⇒ success；expired/error；否则 pending
 *
 * ⭐ 另外断言**错误文案**（照搬 Rust 的措辞）—— 前端会把它直接显示给用户。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import {
  dingtalkQrLoginStart,
  dingtalkQrLoginPoll,
  feishuQrLoginStart,
  feishuQrLoginPoll,
  popoQrLoginStart,
  popoQrLoginPoll,
  nimQrLoginStart,
  nimQrLoginPoll,
  wechatQrLoginStart,
  wechatQrLoginPoll,
  wecomQrLoginStart,
  wecomQrLoginPoll,
} from '../commands/im-login';

const realFetch = globalThis.fetch;

/** 让 fetch 返回一串预设响应（按调用顺序）。 */
function mockFetch(responses: Array<{ json?: unknown; text?: string; status?: number }>) {
  let i = 0;
  // ⭐ v1.0.35 —— 形参要跟 `fetch` 一致（`input` / `init`）⇒ 才算「无重叠」
  //   ⇒ 不必再靠 `as unknown as typeof fetch` 硬转。
  // ⭐ v1.0.35 —— 参数类型**取自 fetch 自己**（`Parameters<typeof fetch>`）
  //   ⇒ 不用手写 `RequestInfo`（本仓 tsconfig 的 lib 里没有这个全局名）。
  globalThis.fetch = (async (..._args: Parameters<typeof fetch>) => {
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    const status = r.status ?? 200;
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status });
  }) as typeof fetch;
}

beforeEach(() => {
  // 默认：所有请求都失败（用于验证错误文案）
  globalThis.fetch = (async (..._args: Parameters<typeof fetch>): Promise<Response> => {
    throw new Error('network down');
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('IM 扫码登录 —— 钉钉', () => {
  test('start：init → begin，返回二维码', async () => {
    mockFetch([
      { json: { nonce: 'n1' } },
      { json: { verification_uri_complete: 'https://qr/1', device_code: 'dc1', interval: 3, expires_in: 120 } },
    ]);
    const r = await dingtalkQrLoginStart();
    expect(r.url).toBe('https://qr/1');
    expect(r.device_code).toBe('dc1');
    expect(r.interval).toBe(3);
    expect(r.expire_in).toBe(120);
  });

  test('⭐ start：URL 为空 ⇒ 报错（文案照搬）', async () => {
    mockFetch([{ json: { nonce: 'n1' } }, { json: { device_code: 'dc' } }]);
    await expect(dingtalkQrLoginStart()).rejects.toThrow('DingTalk returned empty QR URL');
  });

  test('⭐ poll：SUCCESS 但凭据不全 ⇒ done=false + 错误', async () => {
    mockFetch([{ json: { status: 'SUCCESS', client_id: 'x' } }]);
    const r = await dingtalkQrLoginPoll({ deviceCode: 'dc' });
    expect(r.done).toBe(false);
    expect(r.error).toBe('Credentials incomplete in success response');
  });

  test('poll：SUCCESS + 凭据齐 ⇒ done=true', async () => {
    mockFetch([{ json: { status: 'SUCCESS', client_id: 'cid', client_secret: 'sec' } }]);
    const r = await dingtalkQrLoginPoll({ deviceCode: 'dc' });
    expect(r.done).toBe(true);
    expect(r.client_id).toBe('cid');
    expect(r.client_secret).toBe('sec');
    expect(r.status).toBe('SUCCESS');
  });

  test('poll：EXPIRED ⇒ 过期文案', async () => {
    mockFetch([{ json: { status: 'EXPIRED' } }]);
    const r = await dingtalkQrLoginPoll({ deviceCode: 'dc' });
    expect(r.done).toBe(false);
    expect(r.error).toBe('QR code expired, please try again');
  });

  test('poll：WAITING ⇒ 继续轮询（无 error）', async () => {
    mockFetch([{ json: { status: 'WAITING' } }]);
    const r = await dingtalkQrLoginPoll({ deviceCode: 'dc' });
    expect(r.done).toBe(false);
    expect(r.error).toBeNull();
  });

  test('⭐ 网络失败 ⇒ 错误文案带上原因', async () => {
    await expect(dingtalkQrLoginStart()).rejects.toThrow('DingTalk init request failed');
  });
});

describe('IM 扫码登录 —— 飞书', () => {
  test('poll：拿到凭据 ⇒ done + domain', async () => {
    mockFetch([{ json: { client_id: 'app1', client_secret: 'sec1' } }]);
    const r = await feishuQrLoginPoll({ deviceCode: 'dc', isLark: false });
    expect(r.done).toBe(true);
    expect(r.app_id).toBe('app1');
    expect(r.domain).toBe('feishu');
    expect(r.status).toBe('SUCCESS');
  });

  test('⭐ poll：isLark ⇒ domain=lark', async () => {
    mockFetch([{ json: { client_id: 'app1', client_secret: 'sec1' } }]);
    const r = await feishuQrLoginPoll({ deviceCode: 'dc', isLark: true });
    expect(r.domain).toBe('lark');
  });

  test('poll：没拿到凭据 ⇒ WAITING', async () => {
    mockFetch([{ json: {} }]);
    const r = await feishuQrLoginPoll({ deviceCode: 'dc', isLark: false });
    expect(r.done).toBe(false);
    expect(r.status).toBe('WAITING');
    expect(r.error).toBeNull();
  });

  test('start：init → begin', async () => {
    mockFetch([
      { json: { nonce: 'n' } },
      { json: { verification_uri_complete: 'https://fs/1', device_code: 'dc', interval: 4 } },
    ]);
    const r = await feishuQrLoginStart({ isLark: false });
    expect(r.url).toBe('https://fs/1');
    expect(r.interval).toBe(4);
    expect(r.expire_in).toBe(300); // 默认值
  });
});

describe('IM 扫码登录 —— POPO', () => {
  test('⭐ start：**不发请求**（URL 本地拼）', () => {
    const r = popoQrLoginStart();
    expect(r.qr_url).toContain('taskToken=');
    expect(r.timeout_ms).toBe(600000);
    expect(r.task_token.length).toBeGreaterThan(10);
  });

  test('poll：CREATED ⇒ done + 三个凭据', async () => {
    mockFetch([
      {
        json: {
          data: {
            status: 'CREATED',
            result: { appKey: 'ak', appSecret: 'as', aesKey: 'ae' },
          },
        },
      },
    ]);
    const r = await popoQrLoginPoll({ taskToken: 'tt' });
    expect(r.done).toBe(true);
    expect(r.app_key).toBe('ak');
    expect(r.app_secret).toBe('as');
    expect(r.aes_key).toBe('ae');
  });

  test('poll：还没好 ⇒ 继续轮询', async () => {
    mockFetch([{ json: { data: { status: 'PENDING' } } }]);
    const r = await popoQrLoginPoll({ taskToken: 'tt' });
    expect(r.done).toBe(false);
    expect(r.status).toBe('PENDING');
  });
});

describe('IM 扫码登录 —— NIM', () => {
  test('start：返回 uuid + qrValue', async () => {
    mockFetch([{ json: { uuid: 'u1', qrValue: 'qv', expiresIn: 600 } }]);
    const r = await nimQrLoginStart();
    expect(r.uuid).toBe('u1');
    expect(r.qr_value).toBe('qv');
    expect(r.expires_in).toBe(600);
  });

  test('poll：status==1 ⇒ BOUND', async () => {
    mockFetch([
      { json: { data: { status: 1, appKey: 'ak', imAccid: 'acc', imToken: 'tk' } } },
    ]);
    const r = await nimQrLoginPoll({ uuid: 'u1' });
    expect(r.done).toBe(true);
    expect(r.status).toBe('BOUND');
    expect(r.account).toBe('acc');
    expect(r.token).toBe('tk');
  });

  test('poll：未绑定 ⇒ WAITING', async () => {
    mockFetch([{ json: { data: { status: 0 } } }]);
    const r = await nimQrLoginPoll({ uuid: 'u1' });
    expect(r.done).toBe(false);
    expect(r.status).toBe('WAITING');
  });
});

describe('IM 扫码登录 —— 微信（iLink）', () => {
  test('start：返回 qrcode + qrcode_url', async () => {
    mockFetch([{ json: { ret: 0, qrcode: 'qc', qrcode_img_content: 'https://wx/qr.png' } }]);
    const r = await wechatQrLoginStart();
    expect(r.qrcode).toBe('qc');
    expect(r.qrcode_url).toBe('https://wx/qr.png');
  });

  test('⭐ start：ret != 0 ⇒ 报错（带 ret 与 msg）', async () => {
    mockFetch([{ json: { ret: 5, msg: 'busy' } }]);
    await expect(wechatQrLoginStart()).rejects.toThrow(/iLink QR start failed: ret=5, msg=busy/);
  });

  test('poll：confirmed ⇒ done（有 token 才行）', async () => {
    mockFetch([{ json: { status: 'confirmed', bot_token: 'tk', ilink_bot_id: 'bid', baseurl: 'https://b' } }]);
    const r = await wechatQrLoginPoll({ qrcode: 'qc' });
    expect(r.done).toBe(true);
    expect(r.token).toBe('tk');
    expect(r.ilink_bot_id).toBe('bid');
    expect(r.baseurl).toBe('https://b');
  });

  test('poll：expired ⇒ 中文过期文案', async () => {
    mockFetch([{ json: { status: 'expired' } }]);
    const r = await wechatQrLoginPoll({ qrcode: 'qc' });
    expect(r.done).toBe(false);
    expect(r.error).toBe('二维码已过期');
  });

  test('poll：error ⇒ 取 message', async () => {
    mockFetch([{ json: { status: 'error', message: '炸了' } }]);
    const r = await wechatQrLoginPoll({ qrcode: 'qc' });
    expect(r.error).toBe('炸了');
  });

  test('poll：其它状态 ⇒ 继续等', async () => {
    mockFetch([{ json: { status: 'wait' } }]);
    const r = await wechatQrLoginPoll({ qrcode: 'qc' });
    expect(r.done).toBe(false);
    expect(r.error).toBeNull();
    expect(r.status).toBe('wait');
  });
});

describe('IM 扫码登录 —— 企业微信', () => {
  test('start：返回 auth_url + scode', async () => {
    mockFetch([{ json: { data: { scode: 'sc', auth_url: 'https://wecom/auth' } } }]);
    const r = await wecomQrLoginStart();
    expect(r.scode).toBe('sc');
    expect(r.auth_url).toBe('https://wecom/auth');
  });

  test('start：字段缺失 ⇒ 报错', async () => {
    mockFetch([{ json: { data: {} } }]);
    await expect(wecomQrLoginStart()).rejects.toThrow(/Failed to generate QR code/);
  });

  test('poll：bot_info 齐 ⇒ success', async () => {
    mockFetch([{ json: { data: { bot_info: { botid: 'b1', secret: 's1' } } } }]);
    const r = await wecomQrLoginPoll({ scode: 'sc' });
    expect(r.status).toBe('success');
    expect(r.bot_id).toBe('b1');
    expect(r.secret).toBe('s1');
  });

  test('poll：expired ⇒ 带 errmsg', async () => {
    mockFetch([{ json: { data: { status: 'expired', errmsg: '超时' } } }]);
    const r = await wecomQrLoginPoll({ scode: 'sc' });
    expect(r.status).toBe('expired');
    expect(r.error).toBe('超时');
  });

  test('poll：其它 ⇒ pending', async () => {
    mockFetch([{ json: { data: { status: 'waiting' } } }]);
    const r = await wecomQrLoginPoll({ scode: 'sc' });
    expect(r.status).toBe('pending');
    expect(r.error).toBeNull();
  });
});
