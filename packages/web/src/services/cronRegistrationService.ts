/**
 * services/cronRegistrationService.ts — Register scheduled tasks with the Pi Gateway cron service.
 *
 * When a scheduled task is created/updated/deleted in the Rust DB, this module
 * also registers/unregisters it with the Pi Gateway's in-memory cron scheduler.
 *
 * The Pi Gateway's cron service (cron-service.ts) polls for due tasks and
 * emits `cron:task:due` events via SSE. The frontend listens for these events
 * and enqueues tasks for real execution via processNextTask.
 *
 * ## Architecture
 *
 *   Frontend creates scheduled task → invoke('scheduled_task_create') → Rust DB
 *                                     ↓
 *                               registerCronJob() → POST /api/cron/register → Pi Gateway
 *                                                                              ↓
 *                                                                    cron-service polls
 *                                                                              ↓
 *                                                                    (`cron:task:due` SSE)
 *                                                                              ↓
 *   Frontend enqueues task → processNextTask → employee dispatch → real result
 *
 * ## Convention
 *
 * This follows the "优先使用后台Bun服务" principle — the Pi Gateway (Bun sidecar)
 * handles cron/scheduling, not the Rust scheduler. See AGENTS.md §后台Bun服务优先.
 */

// ⭐⭐⭐ v1.0.33 / fix-45 —— **必须走带凭据的通道**。
//
//   之前的实现用**裸 `fetch()`** 打 `/api/cron/*` ⇒ 请求里**没有 Authorization 头**。
//   ⇒ 桌面形态（Tauri webview ⇒ 跨源 `http://127.0.0.1:5291`）里
//     **会话 cookie 送不到**（`SameSite=Strict` + 跨站）⇒ gateway 的
//     `authMiddleware` 判「Missing Authorization header or session cookie」
//     ⇒ **401**。
//   ⇒ 实测症状（2026-10-30 用户截图）：devtools console 每 2 秒刷一条红色 401，
//     `/api/cron/pending` 与 `/api/memory/cron/pending` 各一条；
//     而 `/api/cron/register`（定时任务注册）同样静默失败 ⇒
//     **定时任务根本没进 gateway 的调度器**（不是「看起来坏了」，是真没通电）。
//
//   ⇒ 统一走 `fetchWithAuth`：桌面形态它带 Bearer（原生 IPC 取当前 gateway 的
//     token），浏览器形态它先建会话 cookie（同源自动带）。
import { fetchWithAuth } from './http/gatewayService';
// ⭐ v1.0.35 / plan 133 —— 执行参数与**会话输入框**共用同一份契约
//   （`ChatRuntimePrefs`）⇒ 定时任务与交互回合的语义**逐字段一致**（单一机制）。
import type { ChatRuntimePrefs } from './chat/types';

// ── Types ──────────────────────────────────────────────────────────────
//
// ⭐ plan 076 W1：base URL 收敛到 `getGatewayUrl()`（单一事实来源）——
//   同源时返回**相对路径**（空串），跨源时返回绝对地址。
// ⚠️ v1.0.33 / fix-45：base URL 现在由 `fetchWithAuth` 自己拼
//   （它内部就是 `getGatewayUrl()`）⇒ 这里**不再**单独维护一份
//   （两份 base 一旦漂移，就会出现「有的请求 404、有的 401」的鬼故事）。

export interface CronRegistrationRequest {
  taskId: string;
  name: string;
  content: string;
  triggerType: 'once' | 'interval' | 'cron';
  triggerConfig: Record<string, unknown>;
  assigneeId?: string | null;
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   *
   * 必须跟着注册一起进 gateway ⇒ 到点事件里带上它 ⇒ 派工时原样下发
   * ⇒ 无人值守的定时任务不再卡在「等一个没人能点的审批弹窗」。
   */
  runtimePrefs?: ChatRuntimePrefs;
}

interface CronApiResponse {
  success: boolean;
  nextRunAt?: string | null;
  existed?: boolean;
  error?: string;
}

// ── Helpers ────────────────────────────────────────────────────────────

/**
 * Make sure the Pi Gateway sidecar is up before we try to talk to it.
 *
 * Tauri 2's WKWebView on macOS surfaces a fetch that fails because the
 * port is not yet listening as a CORS error ("Fetch API cannot load ...
 * due to access control checks") — the network layer never even gets
 * a chance to distinguish "refused" from "rejected by CORS". App.tsx
 * kicks off the sidecar in a useEffect, so for the first ~200-500 ms
 * after boot the port may not be listening. Awaiting `ensureGateway`
 * closes that window — it is idempotent and returns immediately if the
 * gateway is already running.
 */
async function ensureSidecar(): Promise<void> {
  try {
    const { ensureGateway } = await import('./http/gatewayService');
    await ensureGateway();
  } catch (err) {
    // If we can't even talk to Tauri (web mode, Tauri not loaded), let
    // the caller's try/catch handle the eventual fetch failure.
    console.debug('[CronRegistration] ensureGateway threw (non-critical):', err);
  }
}

// ── Public API ─────────────────────────────────────────────────────────

/**
 * Register a new scheduled task with the Pi Gateway cron service.
 * Should be called AFTER creating the task in the Rust DB.
 */
export async function registerCronJob(
  registration: CronRegistrationRequest,
): Promise<boolean> {
  await ensureSidecar();
  try {
    const res = await fetchWithAuth('/api/cron/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(registration),
      timeoutMs: 3_000,
    });
    if (!res.ok) {
      console.warn('[CronRegistration] Failed to register cron job:', res.status, await res.text().catch(() => ''));
      return false;
    }
    const data = await res.json() as CronApiResponse;
    console.log('[CronRegistration] Registered:', registration.name, 'nextRun:', data.nextRunAt);
    return data.success;
  } catch (err) {
    // Pi Gateway not available (web mode without sidecar, or not started yet)
    console.debug('[CronRegistration] Could not reach Agent服务 (non-critical):', err);
    return false;
  }
}

/**
 * Unregister a cron job from the Pi Gateway.
 * Should be called AFTER deleting the task from the Rust DB.
 */
export async function unregisterCronJob(taskId: string): Promise<boolean> {
  await ensureSidecar();
  try {
    const res = await fetchWithAuth(`/api/cron/unregister/${encodeURIComponent(taskId)}`, {
      method: 'POST',
      timeoutMs: 3_000,
    });
    if (!res.ok) return false;
    const data = await res.json() as CronApiResponse;
    return data.success;
  } catch {
    console.debug('[CronRegistration] Could not reach Pi Gateway for unregister (non-critical)');
    return false;
  }
}

/**
 * List all cron jobs currently registered in the Pi Gateway's in-memory
 * cron service. Used by resyncCronRegistrations to detect stale entries
 * that exist in Pi Gateway but not in the DB (leftovers from a buggy
 * delete that didn't call unregisterCronJob).
 */
export async function listRegisteredCronJobs(): Promise<Array<{ taskId: string; name: string }>> {
  try {
    const res = await fetchWithAuth('/api/cron/status', {
      timeoutMs: 3_000,
    });
    if (!res.ok) return [];
    const data = await res.json() as { jobs: Array<{ taskId: string; name: string }> };
    return data.jobs || [];
  } catch {
    console.debug('[CronRegistration] Could not reach Agent服务 for listing (non-critical)');
    return [];
  }
}

/**
 * Update an existing cron job registration.
 * Should be called AFTER updating the task in the Rust DB.
 */
export async function updateCronJob(
  registration: CronRegistrationRequest,
): Promise<boolean> {
  await ensureSidecar();
  try {
    const res = await fetchWithAuth('/api/cron/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(registration),
      timeoutMs: 3_000,
    });
    if (!res.ok) {
      console.warn('[CronRegistration] Failed to update cron job:', res.status);
      return false;
    }
    const data = await res.json() as CronApiResponse;
    return data.success;
  } catch {
    console.debug('[CronRegistration] Could not reach Agent服务 for update (non-critical)');
    return false;
  }
}

// ── Singleton cron:task:due pump ───────────────────────────────────────
// Multiple call sites (agentRouter, useEffect retries, Vite HMR) would
// each open their own long-lived stream if this were a plain factory.
// Share a single polling loop across all subscribers so we never have
// more than one request in flight.
//
// We poll /api/cron/pending rather than hold an SSE connection open:
// WKWebView (Tauri's macOS webview) reports any long-lived fetch — even
// a healthy one — as a red "Failed to load resource: The network
// connection was lost" when the network layer later tears it down, and
// every rebuild of the React tree under HMR was producing three or
// more of those errors per page load. A short-poll finishes cleanly
// and is invisible to the devtools network panel.

/**
 * Polling cadence for the bus-drain pump. 2s keeps worst-case dispatch
 * latency under 2s (imperceptible for user-scheduled task execution)
 * while keeping request rate low. User-scheduled crons fire at hourly
 * or longer intervals in the common case, so sub-second polling adds
 * cost without user-visible benefit.
 */
const POLL_INTERVAL_MS = 2_000;

/** Backoff when the gateway is unreachable (web mode, startup race, etc). */
const POLL_BACKOFF_MS = 5_000;

type CronDueEvent = {
  taskId: string;
  name: string;
  content: string;
  assigneeId?: string | null;
  triggerType: string;
  dueAt: string;
};

type CronDueListener = (event: CronDueEvent) => void;

interface SharedPump {
  subscribers: Set<CronDueListener>;
  stopped: boolean;
  pump: Promise<void> | null;
}

let _shared: SharedPump | null = null;

function ensureSharedPump(): SharedPump {
  if (_shared) return _shared;

  const shared: SharedPump = {
    subscribers: new Set(),
    stopped: false,
    pump: null,
  };

  shared.pump = (async () => {
    let cursorSince: string | null = null;

    // ── pre-flight: wait for Pi Gateway ──────────────────────────────
    // Don't enter the main poll loop until the sidecar is reachable.
    // In desktop (Tauri) mode this calls gateway_status via Tauri
    // invoke, which does NOT go through the browser HTTP stack — no
    // "Failed to load resource" error in devtools when the sidecar
    // hasn't started yet.
    while (!shared.stopped) {
      try {
        const { getGatewayStatus } = await import('./http/gatewayService');
        const status = await getGatewayStatus();
        if (status.status === 'running') break;
      } catch {
        // Gateway status check failed — Tauri not available (web mode)
        // or HTTP health check rejected.  Back off and retry.
      }
      if (shared.stopped) return;
      await new Promise((r) => setTimeout(r, POLL_BACKOFF_MS));
    }

    while (!shared.stopped) {
      try {
        const params = new URLSearchParams();
        if (cursorSince) params.set('since', cursorSince);
        const res = await fetchWithAuth(`/api/cron/pending?${params.toString()}`, {
          headers: { Accept: 'application/json' },
          // ⚠️ 必须有界（fix-45）：裸 fetch 的旧实现**没有任何超时** ⇒
          //   一次挂死的响应会让整个 pump 停摆（定时任务永远不再触发），
          //   而且外层的 `catch` 也救不了（它根本没返回）。
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, POLL_BACKOFF_MS));
          continue;
        }
        const data = await res.json() as { events?: CronDueEvent[]; nextSince?: string | null };
        cursorSince = data.nextSince ?? cursorSince;
        if (Array.isArray(data.events)) {
          for (const event of data.events) {
            for (const sub of shared.subscribers) {
              try { sub(event); } catch (err) {
                console.error('[CronRegistration] subscriber threw:', err);
              }
            }
          }
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      } catch {
        if (shared.stopped) return;
        await new Promise((r) => setTimeout(r, POLL_BACKOFF_MS));
      }
    }
  })();

  _shared = shared;
  return shared;
}

/**
 * Listen for `cron:task:due` events from the Pi Gateway.
 *
 * Implementation note: we use a shared short-poll rather than
 * EventSource or SSE. Tauri ships WKWebView on macOS, which surfaces
 * any long-lived fetch (or EventSource) that the network layer later
 * tears down as a red "Failed to load resource" entry in the dev
 * console, even when the stream itself is healthy. A polling loop on
 * a 2-second cadence closes each request cleanly and stays invisible
 * to the devtools network panel.
 *
 * Multiple subscribers share one underlying poller (see `_shared`
 * above), so re-mounts, HMR, and React StrictMode double-effects do
 * not multiply the request rate.
 *
 * In the desktop app, these events are ALSO emitted by the Rust
 * scheduler (task:scheduled:due), so the frontend deduplicates by
 * taskId.
 *
 * @param onDue Callback fired for each due task.
 * @returns An unsubscribe function.
 */
export function listenForCronDueEvents(onDue: CronDueListener): () => void {
  const shared = ensureSharedPump();
  shared.subscribers.add(onDue);
  return () => {
    shared.subscribers.delete(onDue);
  };
}
