/**
 * `gateway_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## ⭐ 架构变化：sidecar **就是** gateway
 *
 * 迁移前这些命令是「**Rust 侧**的 gateway 服务」的代理；迁移后 **sidecar 自己**
 * 就是那个 gateway ⇒ 命令从「代理别人」变成「**代理自己**」。
 *
 * ⭐⭐ **v1.0.33 fix-21**：命令前缀由 `pi_gateway_*` 改为 `gateway_*` ——
 * `pi_` 是**已登记的废弃旧名**（见 entity-naming-dictionary §3.45），
 * 不带任何语义 ⇒ 违反「不能出现组件或功能名称」⇒ 收敛。
 * （命令**行为**逐字未变，只有名字变了。）
 *
 * | 命令 | 迁移前 | 迁移后 |
 * |---|---|---|
 * | `gateway_start` | 启动 Rust 管理的服务进程 | ⭐ **已在运行**（浏览器形态下 sidecar 就是它） |
 * | `gateway_get_token` | 取服务 token | ⭐⭐ **归「Tauri 原生能力」**（Rust `GatewayService::get_token()`）⇒ **TS 侧不再实现**（2026-10-22：前端为拿 token 去拿 token ⇒ **自依赖死循环** ⇒ 桌面端白屏 / 浏览器端 OOM）
 * | `gateway_prompt` | 长任务代理（绕开 WKWebView 的 fetch 上限） | ⭐ 同样的代理，但目标是**自己** |
 * | `gateway_post` | 短请求代理（绕开 SSE 抢占连接池） | ⭐ 同上 |
 * | `gateway_stop` / `restart` | 停/重启服务进程 | ⭐ **无对应物**（浏览器形态下会把自己杀掉）⇒ 归「Tauri 原生能力」 |
 *
 * ## ⭐ 两个代理的**路径白名单**必须逐字照搬（否则就是「 confused deputy」）
 *
 * - `gateway_prompt`：只允许 `/api/employee/<id>/prompt`。
 * - `gateway_post`：只允许 `/api/ask-user-question/answer`、`/api/cancel`、
 *   `/api/approval/:id`（id 不能含 `/` `?` `#`，且 `gate` 不是 id）。
 */

import { getAuthToken } from '../auth';
import { PROD_GATEWAY_PORT } from '../../shared/gateway-ports';
import { CLAWDAO_HTTP_LONG_TIMEOUT_MS } from '../../shared/http-timeout';

/* ------------------------------------------------------------------ 类型 */

/** `gateway_status` 的形状（前端按 `{ status: 'running' }` 判活）。 */
export interface GatewayInfo {
  status: string;
  port: number;
  hostname: string;
}

/* ------------------------------------------------------------- 内部工具 */

/** 自己所在的地址（sidecar 就是 gateway ⇒ 代理目标是自己）。 */
function selfBaseUrl(): string {
  const port = Number(process.env.PORT ?? PROD_GATEWAY_PORT);
  const host = process.env.HOSTNAME ?? '127.0.0.1';
  return `http://${host}:${port}`;
}

/**
 * ⭐ Rust `is_allowed_proxy_path` 的逐字镜像（`gateway_post` 的白名单）。
 */
export function isAllowedProxyPath(path: string): boolean {
  // 用户的「回答」—— 决策点。
  if (path === '/api/ask-user-question/answer') return true;
  // plan 159 — 用户的「选择目标组织」—— 同样是决策点（精确匹配）。
  if (path === '/api/select-org/answer') return true;
  // 用户的「停止」。
  if (path === '/api/cancel') return true;
  // ⭐ v1.0.34 / plan 082 W3 —— **桌面命令回填**（建员工 / 装应用）。
  //
  // ⚠️ 精确匹配（**不是前缀**）⇒ 不会变成 confused deputy。
  // ⚠️ 这条也是**阻塞型**的：sidecar 那边 `desktop-command.ts` 等 **30s**、
  //   `install-app.ts` 等 **5 分钟** ⇒ 连接池占满时，用户点了「确认」
  //   而 sidecar 永远收不到 ⇒ 5 分钟后报「桌面端 300000ms 内未响应」。
  if (path === '/api/desktop-command/result') return true;
  // 渲染层对**受限工具**（bash / write / edit）的裁决。
  if (path.startsWith('/api/approval/')) {
    const id = path.slice('/api/approval/'.length);
    // `gate` 是静态兄弟路由（GET /api/approval/gate），不是 approval id。
    if (id === 'gate') return false;
    return id.length > 0 && !id.includes('/') && !id.includes('?') && !id.includes('#');
  }
  return false;
}

/** ⭐ `gateway_prompt` 的路径白名单。 */
function isAllowedPromptPath(path: string): boolean {
  return path.startsWith('/api/employee/') && path.endsWith('/prompt');
}

/** 带自己 token 的 POST。 */
async function postSelf(
  path: string,
  body: string,
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${selfBaseUrl()}${path}`, {
    method: 'POST',
    headers,
    body,
    // ⭐⭐⭐ **必须**显式给 `timeout`（Bun 的 socket 空闲超时）。
    //
    // 不给 ⇒ 吃 Bun 1.4.2 的 **360 秒**默认值 ⇒ 一个跑得久的 AI 回合
    // 会被自己的代理在 6 分钟处砍断，抛
    // `TimeoutError: The operation timed out.`（用户看到的是
    // 「gateway_prompt: request failed: The operation timed out.」）。
    //
    // ⚠️⚠️ **加 `AbortSignal.timeout()` 没有用** —— 实测（Bun 1.4.2，
    // 服务端延迟 400s）：`signal: AbortSignal.timeout(900_000)` **仍然**
    // 在 360134ms 挂掉 ⇒ 空闲超时与整体截止是**两套独立机制**，
    // signal 管不到空闲超时。⇒ 只有 `timeout` 这个旋钮能抬掉它。
    //
    // 详见 `src/shared/http-timeout.ts` 的头注（含完整实测表）。
    timeout: CLAWDAO_HTTP_LONG_TIMEOUT_MS,
  } as RequestInit & { timeout: number });
  const text = await resp.text();
  return { status: resp.status, text };
}

/* ------------------------------------------------------------ 命令实现 */

/** `gateway_start` —— ⭐ 浏览器形态下 sidecar **就是** gateway ⇒ 已在运行。 */
export function gatewayStart(): GatewayInfo {
  return gatewayStatus();
}

/** `gateway_status` —— 网关状态。 */
export function gatewayStatus(): GatewayInfo {
  return {
    status: 'running',
    // ⭐ 报**真实**监听端口（Rust 注入的 `PORT`）⇒ 前端据此纠正自己的兜底默认值
    //   （dev 形态 ⇒ 5292，prod ⇒ 5291）。
    port: Number(process.env.PORT ?? PROD_GATEWAY_PORT),
    hostname: process.env.HOSTNAME ?? '127.0.0.1',
  };
}

/**
 * `gateway_prompt` —— 长任务代理（绕开浏览器 fetch 的时长上限）。
 *
 * ⭐ 只允许 `/api/employee/<id>/prompt`；非 2xx ⇒ `Gateway error: {status} — {text}`。
 */
export async function gatewayPrompt(args: Record<string, unknown>): Promise<string> {
  const path = String(args.path ?? '');
  const body = String(args.body ?? '');
  if (!isAllowedPromptPath(path)) {
    throw new Error(`gateway_prompt: path not allowed: ${path}`);
  }
  let resp: { status: number; text: string };
  try {
    resp = await postSelf(path, body);
  } catch (err) {
    throw new Error(
      `gateway_prompt: request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`Gateway error: ${resp.status} — ${resp.text}`);
  }
  return resp.text;
}

/**
 * `gateway_post` —— 短请求代理（绕开 SSE 占满的连接池）。
 *
 * ⭐ 返回 **JSON 信封** `{"status": <http status>, "body": "<text>"}`
 *   （调用方要靠 status 区分「已过期」(404) 与真失败）。
 */
export async function gatewayPost(args: Record<string, unknown>): Promise<string> {
  const path = String(args.path ?? '');
  const body = String(args.body ?? '');
  if (!isAllowedProxyPath(path)) {
    throw new Error(`gateway_post: path not allowed: ${path}`);
  }
  let resp: { status: number; text: string };
  try {
    resp = await postSelf(path, body);
  } catch (err) {
    throw new Error(
      `gateway_post: request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return JSON.stringify({ status: resp.status, body: resp.text });
}
