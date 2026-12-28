/**
 * IM 渠道 **扫码登录** 命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * 覆盖 6 个平台、12 条命令：
 * `dingtalk_qr_login_start/poll` · `feishu_qr_login_start/poll` ·
 * `popo_qr_login_start/poll` · `nim_qr_login_start/poll` ·
 * `wechat_qr_login_start/poll` · `wecom_qr_login_start/poll`
 *
 * ## 契约逐字对齐 Rust `commands/im.rs`
 *
 * ⭐ 这些结果 struct **都没有** `rename_all` ⇒ 字段是 **snake_case**
 *   （`device_code` / `expire_in` / `qr_url` / `app_key` / `ilink_bot_id`…）。
 *
 * ⭐ 各平台的「还在等 / 已完成 / 过期 / 出错」判定**各不相同**，
 *   逐条照搬（写错会让前端一直停在「等待扫码」）。
 *
 * ## ⚠️ 网络出口
 *
 * 这些命令会**直接访问第三方厂商的公网接口**（钉钉 / 飞书 / 网易 / 微信）。
 * sidecar 没有 SSRF 白名单的限制（那是 `proxy_http_request` 用的），
 * 因为这里的 URL 是**硬编码**的厂商端点 ⇒ 安全面与 Rust 侧相同。
 */

import { randomUUID } from 'crypto';

/* ------------------------------------------------------------------ 类型 */

/** Rust `DingTalkQrStartResult`（snake_case）。 */
export interface DingTalkQrStartResult {
  url: string;
  device_code: string;
  interval: number;
  expire_in: number;
}

/** Rust `DingTalkQrPollResult`（snake_case）。 */
export interface DingTalkQrPollResult {
  done: boolean;
  client_id: string | null;
  client_secret: string | null;
  status: string | null;
  error: string | null;
}

/** Rust `FeishuQrStartResult`（snake_case）。 */
export interface FeishuQrStartResult {
  url: string;
  device_code: string;
  interval: number;
  expire_in: number;
}

/** Rust `FeishuQrPollResult`（snake_case）。 */
export interface FeishuQrPollResult {
  done: boolean;
  app_id: string | null;
  app_secret: string | null;
  domain: string | null;
  status: string | null;
  error: string | null;
}

/** Rust `PopoQrStartResult`（snake_case）。 */
export interface PopoQrStartResult {
  qr_url: string;
  task_token: string;
  timeout_ms: number;
}

/** Rust `PopoQrPollResult`（snake_case）。 */
export interface PopoQrPollResult {
  done: boolean;
  app_key: string | null;
  app_secret: string | null;
  aes_key: string | null;
  status: string | null;
  error: string | null;
}

/** Rust `NimQrStartResult`（snake_case）。 */
export interface NimQrStartResult {
  uuid: string;
  qr_value: string;
  expires_in: number;
}

/** Rust `NimQrPollResult`（snake_case）。 */
export interface NimQrPollResult {
  done: boolean;
  app_key: string | null;
  account: string | null;
  token: string | null;
  status: string | null;
  error: string | null;
}

/** Rust `WechatQrStartResult`（snake_case）。 */
export interface WechatQrStartResult {
  qrcode: string;
  qrcode_url: string;
}

/** Rust `WechatQrPollResult`（snake_case）。 */
export interface WechatQrPollResult {
  done: boolean;
  status: string;
  token: string | null;
  ilink_bot_id: string | null;
  baseurl: string | null;
  error: string | null;
}

/** Rust `WecomQrStartResult`（snake_case）。 */
export interface WecomQrStartResult {
  auth_url: string;
  scode: string;
}

/** Rust `WecomQrPollResult`（snake_case）。 */
export interface WecomQrPollResult {
  status: string;
  bot_id: string | null;
  secret: string | null;
  error: string | null;
}

/* ------------------------------------------------------------- 内部工具 */

/** JSON 里的字符串字段（缺失 ⇒ null）。 */
function jstr(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : null;
}

/** JSON 里的整数字段（缺失 ⇒ 默认值）。 */
function jint(v: unknown, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** POST JSON 并解析响应（错误信息**逐字照搬** Rust 的文案）。 */
async function postJson(
  url: string,
  body: unknown,
  failPrefix: string,
  parsePrefix: string,
): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`${failPrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`${parsePrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** POST 表单并解析响应。 */
async function postForm(
  url: string,
  body: string,
  failPrefix: string,
  parsePrefix: string,
): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch (err) {
    throw new Error(`${failPrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`${parsePrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** GET 并解析 JSON。 */
async function getJson(
  url: string,
  init: RequestInit | undefined,
  failPrefix: string,
  parsePrefix: string,
): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(url, init);
  } catch (err) {
    throw new Error(`${failPrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`${parsePrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/* ------------------------------------------------------------- 钉钉 */

const DINGTALK_BASE = 'https://oapi.dingtalk.com/app/registration';

/** `dingtalk_qr_login_start` —— 取钉钉扫码登录的二维码。 */
export async function dingtalkQrLoginStart(): Promise<DingTalkQrStartResult> {
  const initData = await postJson(
    `${DINGTALK_BASE}/init`,
    { source: 'DING_DWS_CLAW' },
    'DingTalk init request failed',
    'DingTalk init parse failed',
  );
  const nonce = jstr(initData.nonce);
  if (!nonce) throw new Error('Missing nonce in DingTalk init response');

  const beginData = await postJson(
    `${DINGTALK_BASE}/begin`,
    { nonce },
    'DingTalk begin request failed',
    'DingTalk begin parse failed',
  );
  const url = jstr(beginData.verification_uri_complete) ?? '';
  if (url.length === 0) throw new Error('DingTalk returned empty QR URL');

  return {
    url,
    device_code: jstr(beginData.device_code) ?? '',
    interval: jint(beginData.interval, 5),
    expire_in: jint(beginData.expires_in, 600),
  };
}

/** `dingtalk_qr_login_poll` —— 轮询钉钉扫码结果。 */
export async function dingtalkQrLoginPoll(
  args: Record<string, unknown>,
): Promise<DingTalkQrPollResult> {
  const deviceCode = String(args.deviceCode ?? '');
  const data = await postJson(
    `${DINGTALK_BASE}/poll`,
    { device_code: deviceCode },
    'DingTalk poll request failed',
    'DingTalk poll parse failed',
  );
  const status = jstr(data.status) ?? '';

  if (status === 'SUCCESS') {
    const clientId = jstr(data.client_id);
    const clientSecret = jstr(data.client_secret);
    if (clientId !== null && clientSecret !== null) {
      return { done: true, client_id: clientId, client_secret: clientSecret, status, error: null };
    }
    return {
      done: false,
      client_id: null,
      client_secret: null,
      status,
      error: 'Credentials incomplete in success response',
    };
  }
  if (status === 'EXPIRED') {
    return {
      done: false,
      client_id: null,
      client_secret: null,
      status,
      error: 'QR code expired, please try again',
    };
  }
  // WAITING / FAIL ⇒ 继续轮询
  return { done: false, client_id: null, client_secret: null, status, error: null };
}

/* ------------------------------------------------------------- 飞书 */

function feishuBase(isLark: boolean): string {
  return isLark ? 'https://accounts.larksuite.com' : 'https://accounts.feishu.cn';
}

/** `feishu_qr_login_start` —— 取飞书扫码登录的二维码。 */
export async function feishuQrLoginStart(
  args: Record<string, unknown>,
): Promise<FeishuQrStartResult> {
  const isLark = args.isLark === true;
  const base = feishuBase(isLark);

  const initData = await postForm(
    `${base}/oauth/v1/app/registration`,
    'action=init',
    'Feishu init request failed',
    'Feishu init parse failed',
  );
  const nonce = jstr(initData.nonce);
  if (!nonce) throw new Error('Missing nonce in Feishu init response');

  const beginData = await postForm(
    `${base}/oauth/v1/app/registration`,
    `action=begin&nonce=${nonce}&archetype=PersonalAgent&auth_method=client_secret&request_user_info=open_id`,
    'Feishu begin request failed',
    'Feishu begin parse failed',
  );
  const url = jstr(beginData.verification_uri_complete) ?? '';
  if (url.length === 0) throw new Error('Feishu returned empty QR URL');

  return {
    url,
    device_code: jstr(beginData.device_code) ?? '',
    interval: jint(beginData.interval, 5),
    expire_in: jint(beginData.expire_in, 300),
  };
}

/** `feishu_qr_login_poll` —— 轮询飞书扫码结果。 */
export async function feishuQrLoginPoll(
  args: Record<string, unknown>,
): Promise<FeishuQrPollResult> {
  const deviceCode = String(args.deviceCode ?? '');
  const isLark = args.isLark === true;
  const base = feishuBase(isLark);

  const data = await postForm(
    `${base}/oauth/v1/app/registration`,
    `action=poll&device_code=${deviceCode}`,
    'Feishu poll request failed',
    'Feishu poll parse failed',
  );

  const clientId = jstr(data.client_id);
  const clientSecret = jstr(data.client_secret);
  if (clientId !== null && clientSecret !== null) {
    const userInfo = (data.user_info ?? {}) as Record<string, unknown>;
    const brand = jstr(userInfo.tenant_brand);
    const domain = brand === 'lark' ? 'lark' : isLark ? 'lark' : 'feishu';
    return {
      done: true,
      app_id: clientId,
      app_secret: clientSecret,
      domain,
      status: 'SUCCESS',
      error: null,
    };
  }
  // 还在等
  return { done: false, app_id: null, app_secret: null, domain: null, status: 'WAITING', error: null };
}

/* ------------------------------------------------------------- POPO */

/** `popo_qr_login_start` —— POPO 的二维码 URL 是**本地拼**出来的（不发请求）。 */
export function popoQrLoginStart(): PopoQrStartResult {
  const taskToken = randomUUID();
  const qrUrl = `https://f2e.popo.netease.com/polymers/lobster-bot-h5/?pp_htb=1&pp_back_type=cross&taskToken=${taskToken}&timeout=600000`;
  return { qr_url: qrUrl, task_token: taskToken, timeout_ms: 600000 };
}

/** `popo_qr_login_poll` —— 轮询 POPO 扫码结果。 */
export async function popoQrLoginPoll(
  args: Record<string, unknown>,
): Promise<PopoQrPollResult> {
  const taskToken = String(args.taskToken ?? '');
  const data = await getJson(
    `https://open.popo.netease.com/open-apis/no-auth/openclaw/v1/polling?taskToken=${taskToken}`,
    undefined,
    'POPO poll request failed',
    'POPO poll parse failed',
  );
  const payload = (data.data ?? {}) as Record<string, unknown>;
  const result = (payload.result ?? null) as Record<string, unknown> | null;
  const status = jstr(payload.status);

  if (status === 'CREATED' && result !== null) {
    return {
      done: true,
      app_key: jstr(result.appKey),
      app_secret: jstr(result.appSecret),
      aes_key: jstr(result.aesKey),
      status,
      error: null,
    };
  }
  return { done: false, app_key: null, app_secret: null, aes_key: null, status, error: null };
}

/* ------------------------------------------------------------- NIM */

/** `nim_qr_login_start` —— 取网易云信的二维码。 */
export async function nimQrLoginStart(): Promise<NimQrStartResult> {
  const data = await postJson(
    'https://lbs.netease.im/lbs/getQrCode',
    {},
    'NIM QR start request failed',
    'NIM QR start parse failed',
  );
  return {
    uuid: jstr(data.uuid) ?? '',
    qr_value: jstr(data.qrValue) ?? '',
    expires_in: jint(data.expiresIn, 300),
  };
}

/** `nim_qr_login_poll` —— 轮询网易云信扫码结果。 */
export async function nimQrLoginPoll(args: Record<string, unknown>): Promise<NimQrPollResult> {
  const uuid = String(args.uuid ?? '');
  const data = await getJson(
    `https://lbs.netease.im/lbs/queryBindAiAccountByQrCode?qrCode=${uuid}`,
    undefined,
    'NIM QR poll request failed',
    'NIM QR poll parse failed',
  );
  const payload = (data.data ?? {}) as Record<string, unknown>;
  const bound = jint(payload.status, 0) === 1;

  if (bound) {
    return {
      done: true,
      app_key: jstr(payload.appKey),
      account: jstr(payload.imAccid),
      token: jstr(payload.imToken),
      status: 'BOUND',
      error: null,
    };
  }
  return { done: false, app_key: null, account: null, token: null, status: 'WAITING', error: null };
}

/* --------------------------------------------------------- 微信（iLink）*/

const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
const ILINK_APP_ID = 'bot';
const ILINK_CLIENT_VERSION = '131334';

function ilinkHeaders(): Record<string, string> {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': ILINK_CLIENT_VERSION,
  };
}

/** `wechat_qr_login_start` —— 取微信（iLink Bot API）的二维码。 */
export async function wechatQrLoginStart(): Promise<WechatQrStartResult> {
  const url = `${ILINK_BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`;
  const resp = await fetch(url, { headers: ilinkHeaders() });
  const text = await resp.text();

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `JSON parse failed: ${err instanceof Error ? err.message : String(err)} | body: ${text.slice(0, 200)}`,
    );
  }

  const ret = jint(data.ret, -1);
  if (ret !== 0) {
    throw new Error(`iLink QR start failed: ret=${ret}, msg=${jstr(data.msg) ?? 'unknown'}`);
  }

  const qrcode = jstr(data.qrcode) ?? '';
  const qrcodeUrl = jstr(data.qrcode_img_content) ?? jstr(data.qrcode_url) ?? '';
  if (qrcode.length === 0) {
    throw new Error(
      `iLink returned empty QR code. Available fields: ${JSON.stringify(Object.keys(data))}`,
    );
  }
  if (qrcodeUrl.length === 0) {
    throw new Error(
      `iLink returned empty QR URL. Available fields: ${JSON.stringify(Object.keys(data))}`,
    );
  }
  return { qrcode, qrcode_url: qrcodeUrl };
}

/** `wechat_qr_login_poll` —— 轮询微信扫码结果。 */
export async function wechatQrLoginPoll(
  args: Record<string, unknown>,
): Promise<WechatQrPollResult> {
  const qrcode = String(args.qrcode ?? '');
  const url = `${ILINK_BASE_URL}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  const resp = await fetch(url, { headers: ilinkHeaders() });
  if (!resp.ok) {
    throw new Error(`iLink QR poll HTTP error: ${resp.status}`);
  }
  const text = await resp.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`JSON parse failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const pollStatus = jstr(data.status) ?? 'wait';
  if (pollStatus === 'confirmed') {
    const token = jstr(data.bot_token) ?? jstr(data.token);
    const ilinkBotId = jstr(data.ilink_bot_id);
    const baseurl = jstr(data.baseurl);
    return { done: token !== null, status: pollStatus, token, ilink_bot_id: ilinkBotId, baseurl, error: null };
  }
  if (pollStatus === 'expired') {
    return {
      done: false,
      status: pollStatus,
      token: null,
      ilink_bot_id: null,
      baseurl: null,
      error: '二维码已过期',
    };
  }
  if (pollStatus === 'error') {
    return {
      done: false,
      status: pollStatus,
      token: null,
      ilink_bot_id: null,
      baseurl: null,
      error: jstr(data.message) ?? '轮询出错',
    };
  }
  // wait / scaned / scaned_but_redirect ⇒ 继续轮询
  return { done: false, status: pollStatus, token: null, ilink_bot_id: null, baseurl: null, error: null };
}

/* --------------------------------------------------------- 企业微信 */

const WECOM_QC_BASE = 'https://work.weixin.qq.com';

/** `wecom_qr_login_start` —— 取企业微信的二维码。 */
export async function wecomQrLoginStart(): Promise<WecomQrStartResult> {
  // ⭐ plat：macOS=0 / Windows=1 / Linux=2 / 其它=3（Rust 用 cfg! 判定）
  const plat =
    process.platform === 'darwin'
      ? '0'
      : process.platform === 'win32'
        ? '1'
        : process.platform === 'linux'
          ? '2'
          : '3';

  const data = await getJson(
    `${WECOM_QC_BASE}/ai/qc/generate?source=clawdao&plat=${plat}`,
    undefined,
    'HTTP request failed',
    'JSON parse failed',
  );
  const respData = (data.data ?? data) as Record<string, unknown>;
  const scode = jstr(respData.scode) ?? '';
  const authUrl = jstr(respData.auth_url) ?? '';
  if (scode.length === 0 || authUrl.length === 0) {
    throw new Error(`Failed to generate QR code: ${JSON.stringify(data)}`);
  }
  return { auth_url: authUrl, scode };
}

/** `wecom_qr_login_poll` —— 轮询企业微信扫码结果。 */
export async function wecomQrLoginPoll(
  args: Record<string, unknown>,
): Promise<WecomQrPollResult> {
  const scode = String(args.scode ?? '');
  const data = await getJson(
    `${WECOM_QC_BASE}/ai/qc/query_result?scode=${encodeURIComponent(scode)}`,
    undefined,
    'HTTP request failed',
    'JSON parse failed',
  );
  const respData = (data.data ?? data) as Record<string, unknown>;

  // ⭐ 先看 bot_info（botid + secret 齐了才算成功）
  const botInfo = respData.bot_info as Record<string, unknown> | undefined;
  if (botInfo) {
    const botId = jstr(botInfo.botid);
    const secret = jstr(botInfo.secret);
    if (botId !== null && secret !== null) {
      return { status: 'success', bot_id: botId, secret, error: null };
    }
  }

  const status = jstr(respData.status) ?? 'pending';
  if (status === 'expired' || status === 'error') {
    return { status, bot_id: null, secret: null, error: jstr(respData.errmsg) };
  }
  return { status: 'pending', bot_id: null, secret: null, error: null };
}
