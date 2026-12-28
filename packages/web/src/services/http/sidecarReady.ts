/**
 * `services/http/sidecarReady.ts` —— **sidecar 就绪闸门**（v1.0.34 / plan 119）。
 *
 * ── 那个 bug 长什么样（2026-11-13 用户实测，Windows 桌面端 console）──────
 *
 * ```
 * 127.0.0.1:5291/api/tauri/detect_legacy_data:1  Failed to load resource: net::ERR_CONNECTION_REFUSED
 * 127.0.0.1:5291/api/health:1                  Failed to load resource: net::ERR_CONNECTION_REFUSED
 * 127.0.0.1:5291/api/tauri/audit_record:1      Failed to load resource: net::ERR_CONNECTION_REFUSED
 * 127.0.0.1:5291/api/tauri/gateway_start:1     Failed to load resource: net::ERR_CONNECTION_REFUSED
 * 127.0.0.1:5291/api/tauri/gateway_status:1    Failed to load resource: net::ERR_CONNECTION_REFUSED
 * 127.0.0.1:5291/api/tauri/get_clawdao_home:1  Failed to load resource: net::ERR_CONNECTION_REFUSED
 * ```
 *
 * ── 根因：**渲染层比 sidecar 先跑起来了** ─────────────────────────────────
 *
 * · Rust 在 `setup()` 的**后台线程**里拉起 sidecar（`lib.rs` 的
 *   「Agent Server auto-start」线程，带 3 次重试）；
 * · 主窗口**同时**在加载前端 ⇒ 渲染层的 mount 立刻打一串 `/api/tauri/*`；
 * · sidecar 还没 bind 端口 ⇒ **每一个都连接被拒**。
 *
 * ⇒ 这不是「偶发网络抖动」，是**每一次冷启动必现的结构性竞态** ⇒
 *   而每一处的失败都是**静默的**：旧数据探测没跑、审计事件丢了、
 *   工作区路径没取到、状态芯片显示「离线」。
 *
 * ── 为什么不能靠「重试」解决 ─────────────────────────────────────────────
 *
 * `gateway_start` / `gateway_status` 这两条**恰恰是 sidecar 没起来时最需要**的命令 ——
 * 而它们按路由表走 HTTP ⇒ **sidecar 没起来 ⇒ 命令送不到 ⇒ 永远起不来**
 * （先有鸡还是先有蛋）。⇒ 生命周期命令必须走**原生 IPC**
 * （`gateway_start` 已进生成器的 `GATEWAY_ROUTING_DENYLIST`），
 * 而**业务**命令则需要**等 sidecar 就绪** —— 那就是本模块。
 *
 * ── 本模块的做法 ─────────────────────────────────────────────────────────
 *
 * · **就绪探针 = 原生 `gateway_get_status`** —— 它问的是 **Rust**
 *   （sidecar 的真正主人），**不依赖 sidecar 自己** ⇒ 探针永远可用；
 * · 探到 `running` ⇒ 放行；探到 `error` ⇒ **立刻**带着 Rust 写的**真因**失败
 *   （例如「端口被别的进程占着」），而不是干等；
 * · 探到 `starting` / 启动窗口内的 `stopped` ⇒ **等**（这正是竞态窗口）；
 * · **问不到状态**（浏览器形态 / 老桌面端 / 测试环境）⇒ **放行** ——
 *   闸门的作用是**躲开竞态**，不是**拦请求**（真失败仍由请求自己报）。
 *
 * ⭐ 闸门**共享**：并发的一串调用共用同一个 Promise ⇒ 只探一次、只等一次。
 *
 * @module services/http/sidecarReady
 */

/** 首次就绪（冷启动）时最多等多久。 */
export const SIDECAR_READY_TIMEOUT_MS = 20_000;
/** 已经就绪过又掉线时，只给一个短窗口（别让 UI 干等 20 秒）。 */
const SIDECAR_RECHECK_TIMEOUT_MS = 3_000;
/** 探针间隔。 */
const SIDECAR_READY_POLL_MS = 300;

/**
 * ⭐ **启动窗口**：页面加载后的这段时间内，`stopped` 仍算「正在启动」
 * （Rust 的自动拉起线程可能还没跑到 `start()`）。
 *
 * 窗口之外还看到 `stopped` ⇒ **没人会拉起它** ⇒ 等下去只是干等 ⇒ 快速失败。
 */
const BOOT_WINDOW_MS = 30_000;

export interface NativeServiceStatus {
  /** `stopped | starting | running | error`。 */
  status?: string;
  /** Rust 侧写的**真因**（例如「端口被别的进程占着」）。 */
  error?: string | null;
  port?: number;
  hostname?: string;
  pid?: number | null;
  token?: string | null;
  startedAt?: string | null;
}

/** 底层原生出口（**不走** `invoke()` 的路由表 —— 那条路要 HTTP 到 sidecar）。 */
function nativeInvoke(): ((cmd: string) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const it = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<unknown> };
  }).__TAURI_INTERNALS__;
  return it && typeof it.invoke === 'function' ? it.invoke.bind(it) : null;
}

/**
 * ⭐⭐⭐ 桌面形态：**本地服务（sidecar）的权威状态** —— 问 **Rust**。
 *
 * ⭐ 为什么它比 HTTP 探针可靠：它问的是**生命周期的真正主人**（Rust 管着
 *   进程与端口）⇒ **不依赖 sidecar 自己** ⇒ sidecar 还没起来 / 挂了 /
 *   起不来（端口被占）时，它都答得上来 ⇒ 而 HTTP 探针在那三种情况下
 *   只会得到「连接被拒」。
 *
 * ⚠️ 走**底层原生出口**（`window.__TAURI_INTERNALS__.invoke`）——
 *   与 `services/tauri.ts` 的 `getWebAuthToken()` 同一个做法 ⇒
 *   不经过 `invoke()` 的路由表。
 *
 * @returns 原生状态；**问不到**时返回 `null`（浏览器形态 / 老桌面端 / 测试环境）。
 */
export async function getLocalServiceStatus(): Promise<NativeServiceStatus | null> {
  const invoke = nativeInvoke();
  if (!invoke) return null;
  try {
    const info = await invoke('gateway_get_status');
    if (info && typeof info === 'object') {
      const rec = info as Record<string, unknown>;
      const status = typeof rec.status === 'string' ? rec.status : undefined;
      // ⭐ 答不出**状态** ⇒ 就算「没答」（不是半个对象）⇒ 调用方按
      //   「问不到」处理（放行 / 保留原始错误），而不是拿到一个半成品。
      if (!status) return null;
      return {
        status,
        error: typeof rec.error === 'string' ? rec.error : null,
        port: typeof rec.port === 'number' ? rec.port : undefined,
        hostname: typeof rec.hostname === 'string' ? rec.hostname : undefined,
        pid: typeof rec.pid === 'number' ? rec.pid : null,
        token: typeof rec.token === 'string' ? rec.token : null,
        startedAt: typeof rec.startedAt === 'string' ? rec.startedAt : null,
      };
    }
  } catch {
    // 问不到就当没有 ⇒ 调用方保留原始错误
  }
  return null;
}

type SidecarProbeState = 'ready' | 'pending' | 'failed' | 'unknown';

export interface SidecarReadiness {
  ready: boolean;
  /** 失败原因（Rust 侧写的真因 / 探针看到的状态）。 */
  reason?: string;
}

let _readyGate: Promise<SidecarReadiness> | null = null;
/** 本次页面生命周期内，sidecar **曾经**就绪过吗？ */
let _everReady = false;
const _bootWindowEnd = Date.now() + BOOT_WINDOW_MS;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 探一次 sidecar 的就绪状态（**只问原生**）。 */
async function probeSidecar(): Promise<{ state: SidecarProbeState; reason?: string }> {
  const local = await getLocalServiceStatus();
  if (!local?.status) {
    // 问不到 ⇒ 不知道 ⇒ 放行（浏览器形态 / 老桌面端 / 测试环境）。
    return { state: 'unknown' };
  }
  if (local.status === 'running') return { state: 'ready' };
  if (local.status === 'error') {
    return { state: 'failed', reason: local.error || '本地服务（sidecar）启动失败' };
  }
  if (local.status === 'stopped' && Date.now() >= _bootWindowEnd) {
    // 启动窗口之外还停着 ⇒ 没人会拉起它（Rust 的自动拉起只在启动时跑一次）。
    return { state: 'failed', reason: '本地服务（sidecar）没有在运行' };
  }
  // starting / 启动窗口内的 stopped ⇒ 还在启动窗口里 ⇒ 等。
  return { state: 'pending' };
}

/** 等到就绪（或拿到失败原因）。 */
async function waitForSidecarReady(): Promise<SidecarReadiness> {
  const deadline = Date.now() + (_everReady ? SIDECAR_RECHECK_TIMEOUT_MS : SIDECAR_READY_TIMEOUT_MS);
  for (;;) {
    const probe = await probeSidecar();
    if (probe.state === 'ready') {
      _everReady = true;
      return { ready: true };
    }
    if (probe.state === 'failed') {
      return { ready: false, reason: probe.reason };
    }
    if (probe.state === 'unknown') {
      // 问不到 ⇒ 不拦（让请求自己给出真实错误）。
      return { ready: true };
    }
    if (Date.now() >= deadline) {
      return { ready: false, reason: '本地服务（sidecar）在等待窗口内没有就绪' };
    }
    await sleep(SIDECAR_READY_POLL_MS);
  }
}

/**
 * 共享的就绪闸门。
 *
 * ⭐ 并发的一串调用**共用同一个 Promise** ⇒ 只探一次、只等一次。
 * ⭐ 失败时**不缓存** ⇒ 下一次调用会重新探（sidecar 可能刚被拉起来）。
 */
export function ensureSidecarReady(): Promise<SidecarReadiness> {
  if (!_readyGate) {
    const gate = waitForSidecarReady();
    _readyGate = gate;
    gate.then((r) => {
      if (!r.ready && _readyGate === gate) _readyGate = null;
    });
  }
  return _readyGate;
}

/**
 * ⭐ 作废就绪闸门（连接层失败时调用）。
 *
 * 场景：sidecar 刚掉了 ⇒ 闸门缓存着「曾经就绪」⇒ 下一次调用要**重新探**，
 * 而不是拿着一份过期的「就绪」继续发请求。
 */
export function invalidateSidecarReady(): void {
  _readyGate = null;
}
