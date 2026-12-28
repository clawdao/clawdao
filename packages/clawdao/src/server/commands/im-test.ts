/**
 * `im_test_connection` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/im.rs`（`im_test_connection`）
 *
 * ⭐ `IMChannelConfig` / `IMConnectivityCheck` / `IMConnectivityTestResult`
 *   **都没有** `rename_all` ⇒ 字段是 **snake_case**
 *   （`api_secret` / `app_id` / `tested_at` / …）。
 *   ⭐ 注意区分两套规则：**命令参数名是 camelCase**（Tauri 的规则），
 *   但 **struct 内部的字段**按 struct 自己的 serde 属性 ⇒ 这里仍是 snake_case。
 *
 * ## 检查流程（照搬 Rust）
 *
 * 1. ⭐ **先看凭证在不在**：`token` 为空 ⇒ 直接 fail（不再发任何网络请求）。
 * 2. 再按平台做**各自的**认证检查：
 *    - telegram / discord / feishu / qq ⇒ 真发 HTTP 验证
 *    - dingtalk ⇒ **只提示走扫码配置**
 *    - wechat-work（企业微信）⇒ **只确认凭证已填**（真连由 Gateway 的 WebSocket 负责）
 * 3. 每次检查产出一条 `{ code, level, message, suggestion }`。
 *
 * ⚠️ 这条命令会**把用户的 token 发给第三方厂商**（和 Rust 侧一样）。
 */

/* ------------------------------------------------------------------ 类型 */

/** Rust `IMChannelConfig`（snake_case）。 */
export interface IMChannelConfig {
  platform: string;
  token?: string | null;
  api_secret?: string | null;
  app_id?: string | null;
  webhook_url?: string | null;
  base_url?: string | null;
  channel_id?: string | null;
  groups?: string[] | null;
  username?: string | null;
  auto_reply?: boolean | null;
  auto_post?: boolean | null;
  mention_trigger?: boolean | null;
}

/** Rust `IMConnectivityCheck`（snake_case）。 */
export interface IMConnectivityCheck {
  code: string;
  level: string;
  message: string;
  suggestion: string | null;
}

/** Rust `IMConnectivityTestResult`（snake_case）。 */
export interface IMConnectivityTestResult {
  platform: string;
  tested_at: number;
  verdict: string;
  checks: IMConnectivityCheck[];
}

/* ------------------------------------------------------------- 内部工具 */

/** 构造一条检查结果（字段顺序与 Rust struct 一致）。 */
function check(
  code: string,
  level: string,
  message: string,
  suggestion: string | null = null,
): IMConnectivityCheck {
  return { code, level, message, suggestion };
}

/** 发请求 + 解析 JSON（错误文案照搬 Rust 的 `map_err`）。 */
async function fetchJson(
  url: string,
  init: RequestInit,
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

/** Rust `test_telegram_connection`。 */
async function testTelegramConnection(token: string): Promise<string> {
  const json = await fetchJson(
    `https://api.telegram.org/bot${token}/getMe`,
    { method: 'GET' },
    'HTTP request failed',
    'JSON parse failed',
  );
  if (json.ok === true) {
    const result = (json.result ?? {}) as Record<string, unknown>;
    // ⭐ Rust 是 `unwrap_or("unknown")` ⇒ 缺字段时**不是**空串。
    return String(result.username ?? 'unknown');
  }
  throw new Error(String(json.description ?? 'Unknown Telegram error'));
}

/** Rust `test_discord_connection`。 */
async function testDiscordConnection(token: string): Promise<string> {
  let resp: Response;
  try {
    resp = await fetch('https://discord.com/api/v10/users/@me', {
      method: 'GET',
      headers: { Authorization: `Bot ${token}` },
    });
  } catch (err) {
    throw new Error(
      `HTTP request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!resp.ok) {
    // ⭐ Rust 的文案是 `Discord API error: {text}` —— **不带状态码**，
    //   且 **不截断**（前端会原样显示给用户）。
    const text = await resp.text().catch(() => '');
    throw new Error(`Discord API error: ${text}`);
  }
  let json: Record<string, unknown>;
  try {
    json = (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`JSON parse failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const username = String(json.username ?? 'unknown');
  const discriminator = String(json.discriminator ?? '0000');
  // ⭐ Rust：`discriminator == "0"` ⇒ 只返回用户名（Discord 新账号不再有 #0 后缀）。
  if (discriminator === '0') return username;
  return `${username}#${discriminator}`;
}

/** Rust `test_feishu_connection`。 */
async function testFeishuConnection(appId: string, appSecret: string): Promise<string> {
  const json = await fetchJson(
    'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    },
    'HTTP request failed',
    'JSON parse failed',
  );
  if (Number(json.code) === 0) {
    const token = String(json.tenant_access_token ?? '');
    // ⭐ Rust 用 `?` ⇒ bot 信息拿不到是**错误**（不是"降级成默认名"）。
    const botJson = await fetchJson(
      'https://open.feishu.cn/open-apis/bot/v3/info',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      'Bot info request failed',
      'Bot info parse failed',
    );
    if (Number(botJson.code) === 0) {
      const bot = (botJson.bot ?? {}) as Record<string, unknown>;
      return String(bot.app_name ?? '飞书机器人');
    }
    return '飞书机器人';
  }
  throw new Error(String(json.msg ?? 'Unknown Feishu error'));
}

/** Rust `test_qq_connection`。 */
async function testQqConnection(appId: string, token: string): Promise<string> {
  const json = await fetchJson(
    'https://bots.qq.com/app/getAppAccessToken',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId, clientSecret: token }),
    },
    'HTTP request failed',
    'JSON parse failed',
  );
  if (typeof json.access_token === 'string') return '认证成功';
  if (typeof json.message === 'string') throw new Error(json.message);
  throw new Error('Unknown QQ Bot error');
}

/* ------------------------------------------------------------ 命令实现 */

/** `im_test_connection` —— 测某个 IM 渠道的连通性（不落库）。 */
export async function imTestConnection(
  args: Record<string, unknown>,
): Promise<IMConnectivityTestResult> {
  const config = (args.config ?? {}) as IMChannelConfig;
  const platform = String(config.platform ?? '');
  const checks: IMConnectivityCheck[] = [];
  let verdict = 'pass';
  const testedAt = Math.floor(Date.now() / 1000);

  // ① 凭证是否填写（Rust：`token.as_ref().map(|s| !s.is_empty()).unwrap_or(false)`）
  const hasToken = !!(config.token && config.token.length > 0);
  if (!hasToken) {
    checks.push(
      check('missing_credentials', 'fail', `${platform} 未配置 Token/API Key`, '请在配置中填写平台凭证'),
    );
    verdict = 'fail';
  } else {
    checks.push(check('credentials_present', 'pass', '凭证已填写'));
  }

  // ② 平台各自的认证检查（仅在凭证齐全时进行）
  if (verdict !== 'fail') {
    switch (platform) {
      case 'telegram': {
        try {
          const username = await testTelegramConnection(String(config.token));
          checks.push(check('auth_check', 'pass', `认证成功：@${username}`));
        } catch (err) {
          checks.push(
            check(
              'auth_check',
              'fail',
              `认证失败：${err instanceof Error ? err.message : String(err)}`,
              '请检查 Bot Token 是否正确',
            ),
          );
          verdict = 'fail';
        }
        break;
      }
      case 'discord': {
        try {
          const username = await testDiscordConnection(String(config.token));
          checks.push(check('auth_check', 'pass', `认证成功：@${username}`));
        } catch (err) {
          checks.push(
            check(
              'auth_check',
              'fail',
              `认证失败：${err instanceof Error ? err.message : String(err)}`,
              '请检查 Bot Token 是否正确',
            ),
          );
          verdict = 'fail';
        }
        break;
      }
      case 'dingtalk': {
        // ⭐ 钉钉只**提示走扫码配置**（Rust 侧同样不发请求）。
        checks.push(
          check(
            'platform_check',
            'info',
            '钉钉连通性测试建议使用扫码配置',
            '点击「扫码配置钉钉」获取凭证',
          ),
        );
        break;
      }
      case 'feishu': {
        const appId = String(config.app_id ?? '');
        const apiSecret = String(config.api_secret ?? '');
        if (appId.length === 0 || apiSecret.length === 0) {
          checks.push(
            check(
              'missing_app_credentials',
              'fail',
              '飞书 App ID 或 App Secret 未填写',
              '点击「扫码配置飞书」获取凭证',
            ),
          );
          verdict = 'fail';
        } else {
          try {
            const botName = await testFeishuConnection(appId, apiSecret);
            checks.push(check('auth_check', 'pass', `飞书认证成功：${botName}`));
          } catch (err) {
            checks.push(
              check(
                'auth_check',
                'fail',
                `飞书认证失败：${err instanceof Error ? err.message : String(err)}`,
                '请检查 App ID 和 App Secret 是否正确',
              ),
            );
            verdict = 'fail';
          }
        }
        break;
      }
      case 'wechat-work': {
        // ⭐ 企业微信只确认「凭证已填写」（真连由 Gateway 的 WebSocket 负责）。
        const botId = String(config.token ?? '');
        const secret = String(config.api_secret ?? '');
        if (botId.length === 0 || secret.length === 0) {
          checks.push(
            check(
              'missing_bot_credentials',
              'fail',
              '企业微信 Bot ID 或 Secret 未填写',
              '点击「扫码配置企业微信」获取凭证',
            ),
          );
          verdict = 'fail';
        } else {
          checks.push(
            check(
              'credentials_valid',
              'pass',
              '企业微信凭证已填写',
              '启动 Gateway 后将自动连接 WebSocket',
            ),
          );
        }
        break;
      }
      case 'qq': {
        const appId = String(config.app_id ?? '');
        const token = String(config.token ?? '');
        if (appId.length === 0 || token.length === 0) {
          checks.push(
            check(
              'missing_bot_credentials',
              'fail',
              'QQ App ID 或 Token 未填写',
              '请填写 QQ Bot 凭证',
            ),
          );
          verdict = 'fail';
        } else {
          try {
            await testQqConnection(appId, token);
            checks.push(check('auth_check', 'pass', 'QQ 认证成功'));
          } catch (err) {
            checks.push(
              check(
                'auth_check',
                'fail',
                `QQ 认证失败：${err instanceof Error ? err.message : String(err)}`,
                '请检查 App ID 和 Token 是否正确',
              ),
            );
            verdict = 'fail';
          }
        }
        break;
      }
      default: {
        // ⭐ Rust 的兜底分支把 verdict 置为 **warn**（不是 pass）。
        checks.push(
          check('platform_check', 'info', `${platform} 平台的连通性测试尚未实现`),
        );
        verdict = 'warn';
        break;
      }
    }
  }

  return { platform, tested_at: testedAt, verdict, checks };
}
