/**
 * services/memory/cronBridge.ts — Renderer-side handler for Pi Gateway's
 * internal memory crons (P0 #1 + P0 #2 review follow-ups).
 *
 * The actual cron firing happens in `src-tauri/resources/embedded/agent-server/src/memory-cron.ts`
 * (Bun sidecar). Those jobs can't directly touch the renderer's SQLite store
 * — they emit in-process bus events instead. This module subscribes to that
 * bus (via a short-poll drain of `/api/memory/cron/pending`) and dispatches
 * the work to the in-renderer memory services (consolidator, retention,
 * sessionHooks) which DO have IPC access.
 *
 * ## Why polling instead of SSE?
 *
 * The earlier implementation used `EventSource` against `/api/sse/:topic`.
 * Tauri ships WKWebView on macOS, which surfaces any long-lived HTTP
 * connection that the network layer later tears down as a red
 * "Failed to load resource: The network connection was lost" entry in
 * devtools — even when the stream itself is healthy. The auto-retry
 * reconnects a few seconds later, the network layer tears it down again,
 * and the cycle repeats forever, drowning the console.
 *
 * `services/cronRegistrationService.ts` already documented this same
 * issue and worked around it by short-polling `/api/cron/pending` on
 * a fixed cadence. This module mirrors that pattern: a single shared
 * 2-second poll loop drains the bus buffer for `clawdao:memory:cron`
 * and dispatches events to all subscribers. Multiple subscribers share
 * one underlying poller, so re-mounts, HMR, and React StrictMode
 * double-effects do not multiply the request rate.
 *
 * ## Subscription lifecycle
 *
 * Called once at app boot (from `App.tsx`) and never unsubscribed. If
 * the gateway is unreachable (web mode w/o sidecar), the poll loop
 * silently backs off — the memory system remains usable through manual
 * UI triggers.
 */

// ⭐⭐⭐ v1.0.33 / fix-45 —— **必须走带凭据的通道**。
//
//   旧实现用裸 `fetch()` ⇒ 没有 Authorization 头 ⇒ 桌面形态（跨源，
//   `SameSite=Strict` 的会话 cookie 送不到）⇒ **401**。
//   实测症状（2026-10-30 用户截图）：devtools 每 2 秒一条红色 401。
//   ⇒ 记忆侧的三个 cron（consolidate / evict / extract-sweep）**全部没跑过**。
import { fetchWithAuth } from '../http/gatewayService';

import { runDailyConsolidation } from './consolidator';
import { evictExpired } from './retention';
import { onSessionEnd } from './sessionHooks';
import type { LlmCredentials } from './llmCredentials';
import type { Session } from '../../store/sessionSlice';

// ⭐ plan 076 W1：base URL 收敛到 `getGatewayUrl()`（单一事实来源）——
//   同源时返回**相对路径**（空串），跨源时返回绝对地址。
// ⚠️ v1.0.33 / fix-45：base URL 现在由 `fetchWithAuth` 自己拼 ⇒ 这里不再单独维护。
const MEMORY_CRON_TOPIC = 'clawdao:memory:cron';

/**
 * Polling cadence for the bus-drain pump. 2s keeps worst-case dispatch
 * latency under 2s (imperceptible for background cron work) while
 * cutting request rate 12.5× from the previous 250ms cadence. The three
 * memory jobs fire at most every 30 minutes, so sub-second polling
 * added cost without user-visible benefit.
 */
const POLL_INTERVAL_MS = 2_000;

/** Backoff when the gateway is unreachable (web mode, startup race, etc). */
const POLL_BACKOFF_MS = 5_000;

/** Bus event shape — mirrors `busPublish(MEMORY_CRON_TOPIC, ...)` in memory-cron.ts. */
interface MemoryCronEvent {
  type:
    | 'memory:consolidate-daily'
    | 'memory:evict-expired'
    | 'memory:session-extract-sweep'
    | 'memory:dreaming-tick'
    | 'space:ai-organize-tick';
  timestamp: string;
}

type Listener = (event: MemoryCronEvent) => void;

interface SharedPump {
  subscribers: Set<Listener>;
  stopped: boolean;
  pump: Promise<void> | null;
}

let _shared: SharedPump | null = null;

/**
 * Module-level guard against double subscription. React StrictMode and Vite
 * HMR both re-run the App.tsx boot effect, and each call used to add another
 * listener to the shared pump — every cron event then fired the extraction /
 * consolidation work twice, which is one of the sources of the duplicated
 * rows the memories_v2 cleanup migration (Rust side) now has to fold.
 */
let _started = false;

function ensureSharedPump(): SharedPump {
  if (_shared) return _shared;

  const shared: SharedPump = {
    subscribers: new Set(),
    stopped: false,
    pump: null,
  };

  shared.pump = (async () => {
    let cursorSince = 0;

    // ── pre-flight: wait for Pi Gateway ──────────────────────────────
    // Don't enter the main poll loop until the sidecar is reachable.
    // In desktop (Tauri) mode this calls gateway_status via Tauri
    // invoke, which does NOT go through the browser HTTP stack — no
    // "Failed to load resource" error in devtools when the sidecar
    // hasn't started yet.
    while (!shared.stopped) {
      try {
        const { getGatewayStatus } = await import('../http/gatewayService');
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
        params.set('topic', MEMORY_CRON_TOPIC);
        params.set('since', String(cursorSince));
        const res = await fetchWithAuth(`/api/memory/cron/pending?${params.toString()}`, {
          headers: { Accept: 'application/json' },
          // ⚠️ 必须有界（fix-45）：挂死的响应会让整个 pump 停摆。
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, POLL_BACKOFF_MS));
          continue;
        }
        const data = await res.json() as { events?: MemoryCronEvent[]; nextSince?: number };
        if (typeof data.nextSince === 'number') {
          cursorSince = data.nextSince;
        }
        if (Array.isArray(data.events)) {
          for (const event of data.events) {
            for (const sub of shared.subscribers) {
              try { sub(event); } catch (err) {
                console.error('[memory-cron-bridge] subscriber threw:', err);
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
 * Start listening for memory-cron triggers from the Pi Gateway. Idempotent —
 * repeat calls after the first are ignored (module-level `_started` guard),
 * so StrictMode double-effects and HMR re-runs cannot double-subscribe.
 * The bridge stays alive for the lifetime of the renderer; call
 * `stopMemoryCronBridge()` at teardown.
 *
 * The `getSessions` callback is read each time a sweep fires so the
 * bridge always sees the latest Redux state without needing a hard
 * dependency on the store.
 *
 * `getCredentials` resolves the LLM provider/model/apiKey for the extraction
 * + consolidation scripts (same rule as the manual session-end path — see
 * services/memory/llmCredentials.ts). Without it the scripts would run
 * against their hardcoded Anthropic default and silently no-op when the user
 * hasn't configured that provider. Optional so existing callers/tests that
 * only pass `getSessions` keep working.
 */
export function startMemoryCronBridge(
  getSessions: () => Session[],
  getCredentials?: () => LlmCredentials | null,
  // ⭐ v1.0.34 / plan 080 —— sweep **成功提取一单后记账**的回调。
  //
  //   旧实现从不更新 `lastExtractedAt`（注释声称 App.tsx 会补 —— **实测是假的**，
  //   那里只有一句 `void markSessionExtracted;`）⇒ 每个 tick 把所有 idle 会话
  //   **重复提取一遍** ⇒ 真机控制台 ENOENT ×744 的一半就是从这儿来的
  //   （另一半是打包后 skill.md 路径错，见 plan 080 §2）。
  //   本模块刻意不 import Redux store ⇒ 用回调把「记账」交给持有 dispatch 的一方。
  onExtracted?: (sessionId: string) => void,
): void {
  if (_started) return; // StrictMode / HMR double-invoke guard — see above.
  _started = true;
  const shared = ensureSharedPump();
  const listener: Listener = (event) => {
    handleEvent(event, getSessions, getCredentials, onExtracted).catch((err) =>
      console.warn('[memory-cron-bridge] handler failed:', event?.type, err),
    );
  };
  shared.subscribers.add(listener);
}

/** Stop the shared poll loop. Used during teardown / hot reload. */
export async function stopMemoryCronBridge(): Promise<void> {
  _started = false;
  if (!_shared) return;
  _shared.stopped = true;
  _shared.subscribers.clear();
  // The poll loop exits on its own when it next wakes from the 250ms
  // sleep; awaiting the pump promise gives callers a deterministic
  // "no more dispatches after this resolves" guarantee.
  try { await _shared.pump; } catch { /* swallow */ }
  _shared = null;
}

// ── handlers ───────────────────────────────────────────────────────────────

// Exported for the cronBridge dispatch integration test — production wiring
// only reaches this through the shared pump subscriber.
export async function handleEvent(
  event: MemoryCronEvent,
  getSessions: () => Session[],
  getCredentials?: () => LlmCredentials | null,
  onExtracted?: (sessionId: string) => void,
): Promise<void> {
  switch (event.type) {
    case 'memory:consolidate-daily':
      await runDailyConsolidation(getCredentials?.() ?? {});
      return;
    case 'memory:evict-expired':
      await evictExpired();
      return;
    case 'memory:session-extract-sweep':
      await runSessionExtractSweep(getSessions, getCredentials, onExtracted);
      return;
    case 'memory:dreaming-tick': {
      // v1.0.28 Dreaming U2：orchestrator 自持 shouldRun 门（频率设置 +
      // 上次运行时间）；这里只透传 LLM 凭证解析器，供 REM/Deep 阶段的
      // skipped 原因判定（无凭证 → 'no_llm_credentials'）。
      const { runDreaming } = await import('./dreaming/orchestrator');
      await runDreaming({ resolveLlm: () => getCredentials?.() ?? null });
      return;
    }
    case 'space:ai-organize-tick': {
      // ⭐ v1.0.38 / plan 166 W2-6 —— 空间 L4 AI 整理的唤醒（同 dreaming-tick 的分工）：
      // **频率门在 sidecar**（`space_ai_due`），凭据在渲染侧 ⇒ 这里只负责「due 就跑」。
      // ⚠️ 代价：应用关闭时不会跑（bus 是进程内的），下次打开后的下一个 tick 补跑。
      const resolveLlm = () => getCredentials?.() ?? null;

      // ⭐ v1.0.38 / plan 166 W2-3 —— L2 轻量分类**先跑**（默认关；服务端判「开着且有候选」）。
      //   顺序有讲究：L2 先跑 ⇒ 这一次 L4 就能用上刚写好的缓存摘要；
      //   串行 await ⇒ 两层不会同时打模型（省 token，也避免两处单飞互相踩）。
      const { maybeRunSpaceAiClassify } = await import('../space/spaceAiClassify');
      await maybeRunSpaceAiClassify({ resolveLlm });

      // ⭐ v1.0.38 / plan 166 §4.29（S3）—— 定时整理改走**后台派工**：
      //   due 才派给整理员（不弹窗）；跑完 sidecar 往 CEO 会话落一条摘要回报。
      const { maybeDispatchSpaceAiOrganize } = await import('../space/spaceAiDispatch');
      await maybeDispatchSpaceAiOrganize();
      return;
    }
  }
}

/**
 * P0 #1 branch C: scan all sessions, run extraction on the ones that have new
 * content since their last extraction AND have been idle for >= 30 minutes.
 *
 * Idle is computed from the last message's timestamp, not from any UI focus
 * signal — true conversational ending. 30 minutes was picked to align with
 * the sweep cadence: a session idle for 30 minutes will get extracted on the
 * next sweep, regardless of which sweep happens first.
 */
const SWEEP_IDLE_MS = 30 * 60 * 1000;

async function runSessionExtractSweep(
  getSessions: () => Session[],
  getCredentials?: () => LlmCredentials | null,
  onExtracted?: (sessionId: string) => void,
): Promise<void> {
  const sessions = getSessions();
  const now = Date.now();
  for (const session of sessions) {
    if (session.messages.length === 0) continue;
    const lastMessage = session.messages.at(-1);
    if (!lastMessage) continue;
    const lastMessageTs = Date.parse(lastMessage.timestamp);
    if (!Number.isFinite(lastMessageTs)) continue;
    const idleMs = now - lastMessageTs;
    if (idleMs < SWEEP_IDLE_MS) continue;

    const lastExtractedTs = session.lastExtractedAt ? Date.parse(session.lastExtractedAt) : 0;
    if (lastExtractedTs >= lastMessageTs) continue; // up to date

    try {
      const messages = session.messages
        .filter((m) => m.role === 'user' || m.role === 'agent' || m.role === 'system')
        .map((m) => ({
          role: (m.role === 'agent' ? 'assistant' : m.role) as 'user' | 'assistant' | 'system',
          content: m.content,
        }));
      if (messages.length === 0) continue;
      await onSessionEnd(
        {
          sessionId: session.id,
          agentId: session.agentIds[0] ?? null,
          title: session.title,
          knowledgeBaseIds: session.knowledgeBaseIds,
        },
        messages,
        // LLM credentials for the memory-extract script — without these the
        // script's no-credentials guard skips the LLM pass and only quick
        // regex rules run, so automated extraction learned almost nothing.
        getCredentials?.() ?? {},
      );
      // ⭐ v1.0.34 / plan 080 —— **成功一单就记账**（否则下一个 tick 会
      //   把同一个 idle 会话再提一遍，永远不收敛）。记账动作本身属于 Redux
      //   （`markSessionExtracted`），本模块不 import store ⇒ 走回调。
      //   ⚠️ 只在**没抛错**的分支记账：失败的会话保持原样，下一轮重试。
      try {
        onExtracted?.(session.id);
      } catch (hookErr) {
        console.warn('[memory-cron-bridge] onExtracted threw for', session.id, hookErr);
      }
    } catch (err) {
      console.warn('[memory-cron-bridge] sweep extract failed for', session.id, err);
    }
  }
}
