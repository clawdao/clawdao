/**
 * services/scriptRunner.ts — Pi-AI Programming Infrastructure
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md
 *
 * Renderer-side client for invoking server-side scripts via the Pi Gateway.
 * This is the only sanctioned way for renderer code to invoke a `.mjs`
 * script — direct `import` / `spawn` / `child_process` is forbidden.
 *
 * ## Why
 *
 * The Pi-AI programming model dictates that LLM-driven logic should live in
 * SKILL.md + .mjs scripts, not be hardcoded in TypeScript. Scripts run inside
 * the Pi Gateway (Bun sidecar), where they can:
 *   - Call `/api/llm/chat` to invoke any configured LLM provider
 *   - Share the same auth + lifecycle as the rest of the gateway
 *   - Be hot-swapped without rebuilding the Tauri app
 *
 * ## Mode 1 (Pi Gateway-backed) — default
 *
 * The renderer POSTs to `/api/scripts/run` with { name, input }; the gateway
 * dispatches to a registered script and returns the JSON result. Auth piggy-
 * backs on the existing `PI_GATEWAY_TOKEN` mechanism.
 *
 * ## Mode 2 (Tauri Shell) — not implemented yet
 *
 * Reserved for the case where a script needs process isolation (e.g.
 * untrusted code). Will be added when the first such use-case appears.
 *
 * ## API
 *
 *   await scriptRunner.run('memory-extract', { sessionId, messages })
 *
 * Returns a ScriptOutput<T> — never throws on script-side errors; instead
 * surfaces them via `success: false` so callers can compose `.catch` only
 * for transport-level failures.
 */

import { getGatewayUrl } from './http/gatewayBase';
// ⭐⭐⭐ v1.0.33 / fix-45 —— 凭证统一由 `fetchWithAuth` 处理
//   （桌面形态带 Bearer / 浏览器形态先建会话 cookie）。
import { fetchWithAuth } from './http/gatewayService';

// ⭐ plan 076 W1：base URL 收敛到 `getGatewayUrl()`（单一事实来源）——
//   同源时返回**相对路径**（空串），跨源时返回绝对地址。
const defaultPiGatewayBase = (): string => getGatewayUrl();
/**
 * 脚本调用默认超时。
 *
 * 记忆类脚本（daily-consolidate / memory-extract / dreaming-*）走本地 LLM
 * 时，ollama 27B 处理几十条记忆的真实耗时实测 > 2min；30s 会让合并/抽取
 * 必然超时。这里给 5min 兜底，同时 `run()` 会把 timeoutMs 一并 POST 给后端
 * （`/api/scripts/run` 的 runScript 默认也是 30s，必须同步放宽）。
 * 纯规则脚本毫秒级返回，不受影响。
 */
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

export type ScriptInput = Record<string, unknown>;

export interface ScriptOutput<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  durationMs: number;
}

interface ScriptRunOptions {
  /** Override the default request timeout (default: 30s). */
  timeoutMs?: number;
  /** Override the Pi Gateway base URL (default: http://127.0.0.1:5291). */
  baseUrl?: string;
  /**
   * 显式 Bearer 凭证。
   *
   * ⚠️ 绝大多数调用方**不要**传 —— 留空即可（`fetchWithAuth` 会按形态
   *   自动选对通道）。只有在「调用方自己管凭证」时才显式指定。
   */
  token?: string;
}

function resolveBaseUrl(opts: ScriptRunOptions): string {
  return opts.baseUrl ?? defaultPiGatewayBase();
}

class ScriptRunnerClient {
  /**
   * Invoke a registered script with the given JSON-serializable input.
   * Never throws on script-side errors — those come back as `{ success: false, error }`.
   * Only HTTP/network failures throw.
   */
  async run<TInput extends ScriptInput, TOutput = unknown>(
    name: string,
    input: TInput,
    options: ScriptRunOptions = {},
  ): Promise<ScriptOutput<TOutput>> {
    const start = performance.now();
    const baseUrl = resolveBaseUrl(options);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    try {
      // ⭐⭐⭐ v1.0.33 / fix-45 —— 走**带凭据的通道**（`fetchWithAuth`）。
      //
      //   旧实现用裸 `fetch()` + 自己解析 token：
      //   · 桌面形态靠 `resolveToken()` 读 localStorage —— 那是**可能过期/被污染**
      //     的副本（`plan 076 W3` 之后 `gateway_status` 不再回 token）；
      //   · 浏览器形态压根**没有** token ⇒ 请求裸奔 ⇒ `/api/scripts/run`
      //     （`authMiddleware` 保护）⇒ **401** ⇒ 记忆抽取 / 合并 / 梦境反思
      //     **整条链静默失效**（调用方只看到 `success:false`）。
      //
      //   ⇒ 统一走 `fetchWithAuth`：桌面形态它带 Bearer（原生 IPC 取当前
      //     gateway 的真 token），浏览器形态它先建会话 cookie（同源自动带）。
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      // 调用方显式给了 token ⇒ 放进 headers（`fetchWithAuth` 最后展开 headers
      // ⇒ 显式值优先于它自己解析出来的那个）。
      if (options.token) headers.Authorization = `Bearer ${options.token}`;

      const response = await fetchWithAuth(`${baseUrl}/api/scripts/run`, {
        method: 'POST',
        headers,
        // ⭐ timeoutMs 必须同时发给后端：后端 `/api/scripts/run` 的
        //   `runScript(..., { timeoutMs })` 默认 30s，而调用方（记忆抽取 /
        //   合并 / 梦境）用本地 LLM 常常超过 30s。过去这里只带 name/input，
        //   调用方传的 timeoutMs 只作用于**前端 fetch**，后端仍按 30s 砍断
        //   ⇒ 报 `Script timed out after 30000ms`，前端再长也没用。
        body: JSON.stringify({ name, input, timeoutMs }),
        timeoutMs,
      });

      const text = await response.text();
      let payload: ScriptOutput<TOutput>;
      try {
        payload = JSON.parse(text);
      } catch {
        return {
          success: false,
          error: `non-JSON response: ${text.slice(0, 200)}`,
          durationMs: Math.round(performance.now() - start),
        };
      }

      if (!response.ok && payload.success !== false) {
        // Server didn't shape its error properly — wrap it.
        return {
          success: false,
          error: `HTTP ${response.status}: ${payload.error ?? text.slice(0, 200)}`,
          durationMs: Math.round(performance.now() - start),
        };
      }

      return {
        ...payload,
        durationMs: payload.durationMs ?? Math.round(performance.now() - start),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // ⚠️ `fetchWithAuth` 的超时抛的是 `SidecarTimeoutError`（name='TimeoutError'），
      //   不是 `AbortError` ⇒ 两个名字都要认，否则超时会被当成普通失败。
      const isTimeout =
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
        /timed out/i.test(message);
      return {
        success: false,
        error: isTimeout ? `Script timed out after ${timeoutMs}ms` : message,
        durationMs: Math.round(performance.now() - start),
      };
    }
  }

  /** Check whether the Pi Gateway is reachable. Used for graceful degradation. */
  async isAvailable(options: ScriptRunOptions = {}): Promise<boolean> {
    try {
      const baseUrl = resolveBaseUrl(options);
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

export const scriptRunner = new ScriptRunnerClient();
export type { ScriptRunOptions };
