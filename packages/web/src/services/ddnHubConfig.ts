/**
 * DDN-Hub 配置 - ClawDao 桌面端通过 WebView 调用 ddn-hub 市场时使用
 *
 * 配置项：
 * - baseUrl: ddn-hub mobile 域名（H5/RN 通过此 URL 访问）
 * - token: 当前 ClawDao 用户对应的 ddn-hub JWT
 *
 * 默认值：
 * - 开发环境: http://localhost:7001 (Egg.js server)
 * - 生产环境: https://m.limschain.com
 */

const DEFAULT_DEV_BASE_URL = 'http://localhost:7001';
const DEFAULT_PROD_BASE_URL = 'https://m.limschain.com';
// ponytail: accountBridge 兜底（用户没设 VITE_DDN_HUB_BASE_URL 时的安全 fallback）
// 不是真正的来源 — 真正的来源在仓库根 .env.example 的 VITE_DDN_HUB_BASE_URL
// dev → 本地 ddn-hub 后端；prod → 觉知岛主站
const DEFAULT_DEV_ACCOUNT_BASE_URL = 'http://localhost:7001';
const DEFAULT_PROD_ACCOUNT_BASE_URL = 'https://limschain.com';

// 桌面端 WebView 默认指向 ddn-hub admin (Umi) — /marketplace 公开页所在。
// 与 mobile Taro 区分，admin 端有完整桌面级样式，可直接嵌入 ClawDao 主窗口。
const DEFAULT_DEV_ADMIN_BASE_URL = 'http://localhost:8000';
const DEFAULT_PROD_ADMIN_BASE_URL = 'https://www.limschain.com';

let cachedBaseUrl: string | null = null;
let cachedAdminBaseUrl: string | null = null;

export function getDdnHubBaseUrl(): string {
  if (cachedBaseUrl) return cachedBaseUrl;
  // 优先读 localStorage 覆盖
  try {
    const fromStorage = typeof localStorage !== 'undefined'
      ? localStorage.getItem('ddnHubBaseUrl')
      : null;
    if (fromStorage) {
      cachedBaseUrl = fromStorage;
      return cachedBaseUrl;
    }
  } catch (e) {
    // ignore
  }
  // Vite 构建期内联 env（前端代码可见）；非 Vite 场景退回 process.env
  const viteBase = (import.meta as any).env?.VITE_DDN_HUB_BASE_URL || '';
  const envBase = viteBase || (typeof process !== 'undefined' && (process as any)?.env?.DDN_HUB_BASE_URL) || '';
  if (envBase) {
    cachedBaseUrl = envBase;
    return cachedBaseUrl;
  }
  cachedBaseUrl = import.meta.env?.PROD ? DEFAULT_PROD_BASE_URL : DEFAULT_DEV_BASE_URL;
  return cachedBaseUrl;
}

export function setDdnHubBaseUrl(url: string): void {
  cachedBaseUrl = url;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('ddnHubBaseUrl', url);
    }
  } catch (e) {
    // ignore
  }
}

/**
 * ddn-hub admin (Umi) 域名 — 桌面端 WebView 直接嵌入公开 /marketplace 时使用
 * （mobile Taro 不带桌面级样式，admin 端的风格更适配 ClawDao 主窗口）。
 * - 开发: http://localhost:8000
 * - 生产: https://www.limschain.com
 */
export function getDdnHubAdminBaseUrl(): string {
  if (cachedAdminBaseUrl) return cachedAdminBaseUrl;
  try {
    const fromStorage = typeof localStorage !== 'undefined'
      ? localStorage.getItem('ddnHubAdminBaseUrl')
      : null;
    if (fromStorage) {
      cachedAdminBaseUrl = fromStorage;
      return cachedAdminBaseUrl;
    }
  } catch (e) {
    // ignore
  }
  // ponytail: VITE_* 允许开发者在 dev 模式下打线上地址（验证线上市场数据）
  const viteBase = (import.meta as any).env?.VITE_DDN_HUB_ADMIN_BASE_URL || '';
  const envBase = viteBase || (typeof process !== 'undefined' && (process as any)?.env?.DDN_HUB_ADMIN_BASE_URL) || '';
  if (envBase) {
    cachedAdminBaseUrl = envBase;
    return cachedAdminBaseUrl;
  }
  cachedAdminBaseUrl = import.meta.env?.PROD
    ? DEFAULT_PROD_ADMIN_BASE_URL
    : DEFAULT_DEV_ADMIN_BASE_URL;
  return cachedAdminBaseUrl;
}

export function setDdnHubAdminBaseUrl(url: string): void {
  cachedAdminBaseUrl = url;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('ddnHubAdminBaseUrl', url);
    }
  } catch (e) {
    // ignore
  }
}

/**
 * 从**调用方自己持有的** account 对象里取 ddn-hub 鉴权 token。
 *
 * ⚠️ `account` 现在是**必填**，这是刻意的。
 *
 * 原来的实现有一个 `localStorage['ddnHubToken']` 回落，注释写着「兼容旧版」。
 * 但全仓搜索下来，**从来没有任何一处写入过这个键** —— 它是一条纯死路。
 * 而 4 个调用点里有 4 个用的是无参形式，于是全部静默拿到空串：
 *   - 官方算力 `/v1/models`、`/v1/balance`、`/v1/usage`（plan 065）
 *   - marketplace 独立开窗 `openDdnHubMarketplaceWindow`
 * 症状是「请求发出去了但没有 Authorization」→ 服务端 401 → 客户端
 * 把它翻译成「未登录」。不抛异常、不打警告，是最难定位的一类缺陷。
 *
 * 桌面端真正的凭证在 Tauri `store.bin` 的 `auth_state.ddnHub.authToken`，
 * 要读它请用 `accountBridge.getDdnHubSessionToken()`（ADR-045：
 * 凭证只有一处保管）。把参数改成必填，是为了让下一个无参调用
 * **在编译期就失败**，而不是在运行时悄悄失效。
 */
export function getDdnHubAuthToken(account: { token?: string; accessToken?: string } | null): string {
  if (account?.token) return account.token;
  return account?.accessToken || '';
}

/**
 * ddn-hub 主站 API base URL（账号体系 / 扫码登录 / 个人中心）
 * 与 DdnHubMarketplaceView 用的 mobile H5 URL 分开：
 * - dev: http://localhost:7001
 * - prod: https://limschain.com
 * 优先级：localStorage → VITE_DDN_HUB_BASE_URL → dev/prod 默认
 */
export function getAccountBaseUrl(): string {
  try {
    const fromStorage = typeof localStorage !== 'undefined'
      ? localStorage.getItem('ddnHubAccountBaseUrl')
      : null;
    if (fromStorage) return fromStorage.replace(/\/+$/, '');
  } catch (e) {
    // ignore
  }
  const viteBase = (import.meta as any).env?.VITE_DDN_HUB_BASE_URL || '';
  const envBase = viteBase || (typeof process !== 'undefined' && (process as any)?.env?.DDN_HUB_BASE_URL) || '';
  if (envBase) return envBase.replace(/\/+$/, '');
  return import.meta.env?.PROD
    ? DEFAULT_PROD_ACCOUNT_BASE_URL
    : DEFAULT_DEV_ACCOUNT_BASE_URL;
}

/**
 * ⭐ v1.0.40 / plan 196 P1-5 —— **购买页路径**（全仓唯一一份）。
 *
 * ── 为什么必须是常量而不是各处写 URL ─────────────────────────────────────
 * 2026-12-18 用户实测：「续费」跳的是**官网首页** `https://limschain.com`
 * —— 首页上没有任何可买的东西，用户只能原路返回。
 * 而购买页（算力 / 会员双页签 + 微信 / 支付宝 + 订单轮询）**早就存在**：
 * `https://www.limschain.com/pricing`（ddn-hub `website/src/pages/Billing/Pricing`）。
 *
 * ⚠️ 路径口径（2026-12-18 读 ddn-hub 源码确认，不是猜的）：
 *   · 路由是 `/pricing`（`/prices` 是它的 redirect 别名）；
 *   · 默认页签就是 **「充值算力」**（`useState<'compute'|'membership'>('compute')`），
 *     不需要 `?scene=` 之类的参数 —— 页面没有从 URL 读 scene。
 * ⇒ 客户端只需把人送到 `/pricing`。
 */
export const DDN_HUB_PURCHASE_PATH = '/pricing';

/**
 * 购买页完整 URL。
 *
 * 基址用 `getDdnHubAdminBaseUrl()`（生产 `https://www.limschain.com`）——
 * 购买页在 **website**（Umi）而不是 API 根上，用 `getAccountBaseUrl()`
 * （`https://limschain.com`，无 www）在生产上会落到**另一个站点**。
 */
export function getDdnHubPurchaseUrl(): string {
  return `${getDdnHubAdminBaseUrl().replace(/\/+$/, '')}${DDN_HUB_PURCHASE_PATH}`;
}
