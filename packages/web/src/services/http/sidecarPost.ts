/**
 * sidecarPost.ts — v1.0.33：短 POST 的 **IPC 通道**（v1.0.34 / plan 082 修好了它的**前提**）。
 *
 * ## 为什么要这条通道
 *
 * 渲染进程的 `fetch` 和 SSE 长连接**共用 WKWebView 的每主机连接池**
 * （6 条上限）。每个 session topic 的 SSE 常驻一条；6 个 topic 就把池
 * 占满，之后 `fetch` 不是失败，而是**排队等一个永远不来的 socket** ——
 * 不报错、不超时、Promise 永不 settle。
 *
 * 受害的恰好是 sidecar **正在阻塞等待**的那几条：
 *   - `POST /api/approval/:id`：审批决定送不到 → sidecar 60s 后
 *     fail-closed 拦下工具 → 用户看到「审批超时」。
 *   - `POST /api/ask-user-question/answer`：用户答案送不到 → 弹窗
 *     停在 0s，「提交」点了没反应。
 *   - `POST /api/cancel`：用户的「停止」送不到 → LLM 继续烧 token。
 *   - `POST /api/desktop-command/result`：建员工 / 装应用的回填送不到
 *     → 用户点了「确认」，sidecar 5 分钟后才报「桌面端未响应」。
 *
 * Rust 侧（`gateway_post`）有自己独立的连接池，SSE 挤不到它。
 * 与 plan 067 把长 prompt 搬到 IPC 是同一个思路。
 *
 * ## ⭐⭐⭐ v1.0.34 / plan 082 —— 这条通道曾经**名存实亡**
 *
 * plan 076 W3/W4 把业务命令搬进 sidecar 注册表 ⇒ `gateway_post` 也进了
 * 前端的「gateway 托管」路由表 ⇒ `invoke('gateway_post')` 落进
 * `webInvoke` 的**浏览器 fetch** ⇒ **第一段没有绕开**（只多绕一跳）
 * ⇒ 连接池占满时照样排队等一个永远不来的 socket。
 *
 * ⇒ 修法（两层）：
 *   ① **根**：生成器 `scripts/gen-gateway-commands.mjs` 加 denylist ⇒
 *      `gateway_post` / `gateway_prompt` **永不进**路由表；
 *   ② **叶**：本文件**显式**用 `invokeNative()`（绕开路由表直打原生 IPC）
 *      ⇒ 即使路由表哪天又漂了，这条通道也不会退回去。
 *
 * ⚠️ 前提（改了 denylist 就会失效）：Rust 侧必须有同名命令
 *   （`apps/desktop/src-tauri/src/commands/gateway.rs` 的 `gateway_post`）。
 *
 * ## 降级
 *
 * IPC 不可用（老版本桌面端 / web dev 模式）时回落到直连 fetch，
 * 并**带上限**——宁可报错，也不能挂死。
 */
import { invokeNative } from '@/services/tauri';
import { fetchWithAuth } from './gatewayService';
import { withTimeout } from './sidecarTimeout';

export interface SidecarPostResult {
  ok: boolean;
  status: number;
  body?: string;
  error?: string;
}

/** IPC 通道的默认上限。都是短请求，20s 足够宽裕。 */
export const SIDECAR_POST_TIMEOUT_MS = 20_000;

export async function postSidecarJson(
  path: string,
  body: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<SidecarPostResult> {
  const timeoutMs = opts.timeoutMs ?? SIDECAR_POST_TIMEOUT_MS;
  const payload = JSON.stringify(body ?? {});

  try {
    // ⭐⭐ v1.0.34 / plan 082 —— **原生 IPC**（`invokeNative` 绕开路由表）。
    //
    // ⚠️ 为什么不用 `invoke()`：路由表若哪天又把 `gateway_post` 收进去，
    //   `invoke` 就会落回浏览器的 fetch ⇒ 这条通道**名存实亡**且无报错
    //   （plan 082 §0.4 的现场）。⇒ 这里**显式**走原生出口。
    const envelope = await withTimeout(
      invokeNative<string>('gateway_post', { path, body: payload }),
      timeoutMs,
      `gateway_post ${path}`,
    );
    const parsed = JSON.parse(envelope) as { status?: number; body?: string };
    const status = typeof parsed.status === 'number' ? parsed.status : 0;
    return { ok: status >= 200 && status < 300, status, body: parsed.body };
  } catch (err) {
    // 老桌面端没有这个命令 / web 模式没有 Tauri —— 回落直连。
    // 这里**不**把 IPC 的失败当成业务失败：直连还能再试一次。
    console.warn('[sidecarPost] gateway_post unavailable, falling back to fetch:', err);
  }

  try {
    const res = await fetchWithAuth(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      timeoutMs,
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
