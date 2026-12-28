/**
 * ⭐⭐⭐ v1.0.34 / plan 119 —— **打账号服务（limschain.com）只许走 sidecar 代理**。
 *
 * ## 这条闸门钉的是什么
 *
 * 2026-11-13 用户实测（Windows 桌面端，截图 + devtools console）：
 *
 * ```
 * Access to fetch at 'https://limschain.com/api/v1/balance' from origin
 *   'http://tauri.localhost' has been blocked by CORS policy:
 *   No 'Access-Control-Allow-Origin' header is present on the requested resource.
 * limschain.com/api/v1/balance:1  Failed to load resource: net::ERR_FAILED
 * ```
 *
 * 界面表现：**「余额读取失败：无法连接到账号服务（Failed to fetch）」** +
 * 「用量加载失败，没查出来」⇒ 而账号中心顶部还写着「已连接」。
 *
 * ### 根因（**不是**「网络不通」，是架构上就不该这么打）
 *
 * 桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在
 * `https://limschain.com` ⇒ **跨源**；而这些请求带 `Authorization` 头 ⇒
 * **不是 CORS 安全名单内的简单请求** ⇒ 浏览器**必须**先发 `OPTIONS` 预检 ⇒
 * 账号服务（另一个仓）不回 `Access-Control-Allow-Origin` ⇒ **预检就挂了，
 * 真实请求压根没发出去** ⇒ 客户端只看到 `TypeError: Failed to fetch`。
 *
 * ⇒ 客户端唯一能做的（也是本仓的既有范式）是：**让请求从 sidecar 出网**
 *   （sidecar 是服务器 ⇒ 不受同源策略约束）。
 *
 * ### 为什么要有这条闸门（而不是修完就算了）
 *
 * 同一个错**还会再犯**：仓里当时有**四份逐字相同**的 `proxyFetch` 副本
 * （`accountBridge` / `officialSiteBridge` / `issueClient` / `ideasApi`）⇒
 * 改一处忘三处 ⇒ **新写的调用点（余额 / 用量 / 模型目录）又用了裸 fetch**
 * ⇒ 2026-11-13 又复发一次。
 *
 * ⇒ 这条闸门把「打账号服务」收敛到**一条通道**：
 *   `services/http/accountFetch.ts`（唯一出口）。
 *
 * ## ⭐⭐ 为什么必须**先剥注释**再扫（fix-39 的 M5 教训，本仓第四次）
 *
 * 判据是「读源码」⇒ 注释里出现的 `fetch(...)` 会被当成代码读出来
 * ⇒ 守卫恒绿、变异直接漏过。
 * ⇒ 这里**必须**复用 `test-utils/stripSourceComments`（仓内**唯一**那份实现）。
 *
 * ## ⚠️ 这条闸门的**已知边界**
 *
 * · 只看**字面量 / 直接调用**：`fetch(someVariable)` 这种动态 URL **扫不到**
 *   ⇒ 动态 URL 的调用点必须**人工**保证走 `accountFetch`。
 * · 只覆盖 `packages/web`（前端）；sidecar 侧有自己的路由守卫。
 *
 * @module services/http/__tests__/noRawAccountFetch
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const SRC_ROOT = join(__dirname, '..', '..', '..');
const PKG_ROOT = join(SRC_ROOT, '..');

/** ⭐ 唯一出口（打账号服务的**唯一**实现）。 */
const SINGLE_EXIT = 'src/services/http/accountFetch.ts';

/**
 * ⭐ 「这是账号服务的 URL」的判据。
 *
 * 覆盖三种写法：
 * · `getAccountBaseUrl()` / `getGatewayApiRoot()`（本仓的两个根）
 * · 字面量 `limschain.com`（dev 之外的线上域名）
 * · `/api/v1/...`（账号服务的数据面路径前缀）
 */
const ACCOUNT_URL_MARKERS = [
  'getAccountBaseUrl',
  'getGatewayApiRoot',
  'limschain.com',
];

/** 测试文件不算「生产调用点」。 */
function isTestFile(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.(ts|tsx)$/.test(rel);
}

function walk(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** 从 `fetch(` 往后取一段窗口，用来判断它打的是哪个端点。 */
function windowAfter(src: string, at: number): string {
  return src.slice(at, at + 240);
}

/** 这个窗口里有没有「账号服务的味道」。 */
function mentionsAccountService(windowText: string): boolean {
  return ACCOUNT_URL_MARKERS.some((m) => windowText.includes(m));
}

interface Violation {
  file: string;
  line: number;
  text: string;
}

function scan(): Violation[] {
  const violations: Violation[] = [];
  for (const file of walk(SRC_ROOT)) {
    const rel = relative(PKG_ROOT, file).split(sep).join('/');
    if (isTestFile(rel)) continue;
    // ⭐ 唯一出口自己当然要调代理（它是出口，不是违规）。
    if (rel === SINGLE_EXIT) continue;

    const src = stripSourceComments(readFileSync(file, 'utf8'));
    const lines = src.split('\n');
    let idx = src.indexOf('fetch(');
    while (idx !== -1) {
      // 排除 `prefetch(` / `Prefetch(` 之类（`fetch(` 前面紧跟字母）。
      const before = idx > 0 ? src[idx - 1] : '';
      if (!/[A-Za-z0-9_$]/.test(before)) {
        const windowText = windowAfter(src, idx);
        if (mentionsAccountService(windowText)) {
          const lineNo = src.slice(0, idx).split('\n').length;
          violations.push({
            file: rel,
            line: lineNo,
            text: lines[lineNo - 1]?.trim() ?? '',
          });
        }
      }
      idx = src.indexOf('fetch(', idx + 1);
    }
  }
  return violations;
}

/**
 * 找出所有**既提到账号服务、又自己调代理**的文件。
 *
 * ⭐ 判据：`'proxy_http_request'` 与账号服务标记**同时**出现在一个文件里。
 *   ⇒ 用来钉住「账号服务的代理调用点只有唯一出口那一处」
 *   （本仓曾有**四份**逐字相同的 proxyFetch 副本 ⇒ 改一处忘三处
 *   ⇒ 新写的调用点又裸 fetch ⇒ 2026-11-13 真机复发）。
 */
function accountProxyCallSites(): string[] {
  const out: string[] = [];
  for (const file of walk(SRC_ROOT)) {
    const rel = relative(PKG_ROOT, file).split(sep).join('/');
    if (isTestFile(rel)) continue;
    const src = stripSourceComments(readFileSync(file, 'utf8'));
    if (!mentionsAccountService(src)) continue;
    if (src.includes("'proxy_http_request'")) out.push(rel);
  }
  return out;
}

describe('v1.0.34 / plan 119 —— 打账号服务只许走 sidecar 代理（绕开 CORS）', () => {
  it('① ⭐⭐ 没有裸 fetch 打账号服务', () => {
    const violations = scan();
    const report = violations
      .map((v) => `   ${v.file}:${v.line}  →  ${v.text}`)
      .join('\n');
    expect(
      violations,
      `发现 ${violations.length} 处裸 fetch 打账号服务：\n${report}\n\n` +
        '桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在 ' +
        '`https://limschain.com` ⇒ 跨源；带 `Authorization` 头 ⇒ 必须先过 CORS ' +
        '预检 ⇒ 账号服务不回 `Access-Control-Allow-Origin` ⇒ **预检就挂了，' +
        '真实请求压根没发出去**（界面只看到「Failed to fetch」）。\n' +
        '修法：改用 `services/http/accountFetch.ts`（sidecar 代理 ⇒ ' +
        '出网的是服务器 ⇒ 不受同源策略约束）。',
    ).toEqual([]);
  });

  it('② ⭐⭐ 除了唯一出口，不许有别的文件既打账号服务又自己调代理', () => {
    // ⭐ 这条钉的是「**一份实现**」：本仓曾有四份逐字相同的 proxyFetch 副本
    //   ⇒ 改一处忘三处 ⇒ 新写的调用点又裸 fetch ⇒ 2026-11-13 真机复发。
    // ⇒ 账号服务的传输语义（超时 / 错误文案 / 状态码）只住在唯一出口。
    const sites = [...new Set(accountProxyCallSites())];
    expect(
      sites,
      `这些文件既提到账号服务、又自己调代理 ⇒ 传输语义会有第二份：\n${sites.join('\n')}\n` +
        `请改用唯一出口 ${SINGLE_EXIT}（accountFetch）。`,
    ).toEqual([]);
  });

  it('③ ⭐ 守卫本身是活的：判据抓得住一个真实的裸 fetch 样例', () => {
    // ⭐⭐ 「量具必须证明它抓得住 bug」（本仓纪律）。
    const fake = [
      "import { getAccountBaseUrl } from '../ddnHubConfig';",
      'export async function bad() {',
      '  const res = await fetch(`${getAccountBaseUrl()}/api/v1/balance`, {',
      "    headers: { Authorization: 'Bearer x' },",
      '  });',
      '  return res.json();',
      '}',
    ].join('\n');
    const at = fake.indexOf('fetch(');
    expect(at).toBeGreaterThan(-1);
    expect(mentionsAccountService(windowAfter(fake, at))).toBe(true);
  });

  it('④ ⭐ 外网 / 非账号服务的请求不许被误判（守卫不能变成噪音）', () => {
    for (const external of [
      'fetch(`https://openrouter.ai/api/v1/models`)',
      'fetch(`${ollamaRoot}/api/tags`)',
      'fetch(`${getGatewayUrl()}/api/sessions`)',
      "fetch('/registry/agents/index.json')",
    ]) {
      const at = external.indexOf('fetch(');
      expect(
        mentionsAccountService(windowAfter(external, at)),
        `${external} 被当成了账号服务请求 ⇒ 守卫会变成噪音`,
      ).toBe(false);
    }
  });

  it('⑤ ⭐ 唯一出口**真的**走代理（出口本身不许变成裸 fetch）', () => {
    const src = stripSourceComments(
      readFileSync(join(PKG_ROOT, SINGLE_EXIT), 'utf8'),
    );
    expect(src, '唯一出口必须调 `proxy_http_request`').toContain("'proxy_http_request'");
    expect(src, '唯一出口必须用本地端点注入点（dev 模式可能指向本机）').toContain(
      'withLocalEndpoint(',
    );
  });
});
