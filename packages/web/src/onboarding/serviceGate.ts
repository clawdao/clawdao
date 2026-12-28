/**
 * onboarding/serviceGate —— **启动闸门**：本地服务没真正起来，就不放行。
 *
 * ## 它取代的是什么（v1.0.33 fix-33）
 *
 * fix-29 加了一块「正在等待本地服务」的**错误页**：后端拉不到组织时，
 * 渲染层不再误弹「创建组织」向导，而是显示那块页面 + 「重试」按钮。
 *
 * ⇒ 用户实测（2026-10-26）：**启动时弹出一个吓人的红色报错页**。
 * 而那件事的真相是 —— **sidecar 只是还在启动**（Rust 在后台线程 spawn，
 * 窗口不等它 ⇒ 渲染层 mount 时它常常还没 bind 端口）。
 *
 * ⭐⭐⭐ **根因不是「没等服务」，是「用错了通道问状态」**：
 *
 *   前端问状态走的是 `invoke('gateway_status')`
 *     ⇒ 那条命令在**路由表里是 gateway 托管**（sidecar 自己托管）
 *     ⇒ 渲染层把它改道成 **HTTP → 127.0.0.1:5291**
 *     ⇒ **服务没起来 ⇒ 这条 HTTP 必然连不上 ⇒ 抛错**
 *
 *   ⇒ 也就是说：**「问状态」这件事本身只在服务已经起来时才成立** ——
 *     典型的先有鸡还是先有蛋。`ensureGateway()` 里那个 15s 有界等待
 *     在这条路上**一次都没跑满**（第一轮 `getGatewayStatus()` 就抛了）。
 *
 * ⇒ **正确通道是原生 IPC**：`gateway_get_status` 是 Rust 内存里的状态
 *   （`TAURI_NATIVE_ONLY_COMMANDS` ⇒ 路由表**不会**把它改道成 HTTP）
 *   ⇒ 服务没起来时它照样答「stopped / starting / error + 真因」。
 *
 * ## 本模块的职责（纯逻辑，零 IO ⇒ 可行为级单测）
 *
 * 1. **轮询原生状态**，直到 `running`；
 * 2. 状态是 `stopped` / `error` 时（且过了启动宽限期）**主动拉起一次**
 *    —— 渲染层不再只能干等 Rust 的自动启动；
 * 3. 把每一轮的状态翻译成**一句人话**（给欢迎加载页显示）。
 *
 * ⚠️ **只在状态明确是 `stopped` / `error` 时才主动 start**：
 *   `unknown`（原生调用本身失败）时**不许**碰服务 —— 那可能是个**正在跑**
 *   的服务，只是这一次状态查询失败了 ⇒ 盲目 start 会把它杀掉。
 *
 * ## 为什么「主动 start」是安全的
 *
 * Rust 侧 `setup()` 已经在后台线程自动启动 sidecar（3 次重试），
 * 渲染层再 start 一次 ⇒ **两个 start 并发 ⇒ 可能 spawn 两个子进程**
 *   ⇒ 第二个抢不到端口 ⇒ 健康检查失败 ⇒ 它把**状态写成 error**
 *   ⇒ 覆盖掉第一个的 running ⇒ 前端永远等不到 ready。
 *
 * ⇒ 配套修法在 Rust 侧：`AgentServerService::start()` 加了**并发锁**
 *   （`start_lock`）⇒ 两次 start 串行 ⇒ 后到的那次看到
 *   「already running, reusing」⇒ 直接复用，不会双开。
 */

/** 本地服务状态（与 Rust `ServiceStatus` 的 camelCase 序列化一一对应）。 */
export type LocalServiceStatus = 'running' | 'starting' | 'stopped' | 'error' | 'unknown';

/** 一次状态查询的快照。 */
export interface LocalServiceSnapshot {
  status: LocalServiceStatus;
  /** Rust 侧写的**真因**（端口被占 / 健康检查失败 …）。 */
  error?: string | null;
  port?: number | null;
}

/** 这一轮闸门做了什么。 */
export type ServiceGateAction = 'ready' | 'starting' | 'waiting';

/** 每轮状态变化推给调用方（欢迎加载页据此改文案）。 */
export interface ServiceGateUpdate {
  /** 第几次轮询（从 1 起）。 */
  attempt: number;
  status: LocalServiceStatus;
  action: ServiceGateAction;
  /** 已知的服务侧真因（没有则 null）。 */
  error?: string | null;
  /** 给用户看的一句话。 */
  label: string;
  /** 建议的启动进度（0-100）。 */
  progress: number;
}

/** 闸门依赖（全部注入 ⇒ 可单测、可换实现）。 */
export interface ServiceGateDeps {
  /**
   * 查本地服务状态（**原生 IPC**：桌面端 `gateway_get_status`）。
   *
   * ⚠️ 必须走原生通道 —— HTTP 通道在服务没起来时必然失败（见文件头）。
   */
  getStatus: () => Promise<LocalServiceSnapshot>;
  /**
   * 拉起本地服务（**原生 IPC**：桌面端 `gateway_restart`）。
   *
   * 只在状态明确 `stopped` / `error` 时才会被调用。
   */
  start: () => Promise<{ success: boolean; error?: string | null }>;
  /** 每轮状态变化回调。 */
  onUpdate?: (update: ServiceGateUpdate) => void;
  /** 轮询间隔（毫秒）。 */
  pollMs?: number;
  /**
   * 启动宽限期（毫秒）：这段时间内**不主动 start**。
   *
   * 因为 Rust 的 `setup()` 已经在自动启动 sidecar 了 ⇒ 渲染层别跟它抢。
   */
  startGraceMs?: number;
  /** 最多主动 start 几次。 */
  maxStartAttempts?: number;
  /** 取消信号（组件卸载时用）。 */
  isCancelled?: () => boolean;
  /** 睡眠（注入 ⇒ 测试里不用真等）。 */
  sleep?: (ms: number) => Promise<void>;
  /** 时钟（注入 ⇒ 测试里不用真等）。 */
  now?: () => number;
}

/** 闸门结果。 */
export interface ServiceGateResult {
  /** 服务是否已就绪。 */
  ready: boolean;
  /** 轮询轮数。 */
  attempts: number;
  /** 最后一次已知的服务侧真因。 */
  error?: string | null;
}

/** 默认轮询间隔：800ms —— 肉眼无感，又不至于把 IPC 打爆。 */
export const DEFAULT_POLL_MS = 800;

/**
 * 默认启动宽限期：12s。
 *
 * Rust 侧 `setup()` 的自动启动是「3 次外层重试 × 3s 间隔」，
 * 每次 `start()` 内部还有健康检查（最长 10s）+ 2s 重试延迟。
 * ⇒ 宽限期给到 12s：正常情况下 Rust 已经自己起好了，
 *   渲染层只在它**确实没成功**时才接手。
 */
export const DEFAULT_START_GRACE_MS = 12_000;

/** 默认最多主动拉起次数：2 次（拉起本身也可能失败，别无限重来）。 */
export const DEFAULT_MAX_START_ATTEMPTS = 2;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** 把异常压成一行人话。 */
function describeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err.trim();
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** 每一轮的人话文案（欢迎加载页直接显示）。 */
export function describeServiceStatus(
  status: LocalServiceStatus,
  error?: string | null,
): string {
  switch (status) {
    case 'running':
      return '本地服务已就绪';
    case 'starting':
      return '正在启动本地服务…';
    case 'stopped':
      return '正在启动本地服务…';
    case 'error':
      return error
        ? `本地服务启动失败：${error}`
        : '本地服务启动失败，正在重试…';
    default:
      return '正在检测本地服务…';
  }
}

/**
 * ⭐ **启动闸门** —— 等本地服务真正起来。
 *
 * 语义：
 * - `running` ⇒ 立刻 resolve（`ready: true`）；
 * - `starting` ⇒ 继续等（**不**插手，Rust 正在起）；
 * - `stopped` / `error` ⇒ 过了宽限期就**主动拉起一次**（最多 N 次）；
 * - `unknown`（状态查询本身失败）⇒ 只等，**绝不碰服务**。
 *
 * ⚠️ 只有 `isCancelled()` 为真时才会提前返回（`ready: false`）——
 *   正常路径上它**一直等到服务起来**（启动失败也不放弃，只是继续重试）。
 */
export async function waitForLocalService(
  deps: ServiceGateDeps,
): Promise<ServiceGateResult> {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const startGraceMs = deps.startGraceMs ?? DEFAULT_START_GRACE_MS;
  const maxStartAttempts = deps.maxStartAttempts ?? DEFAULT_MAX_START_ATTEMPTS;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());

  const startedAt = now();
  let attempts = 0;
  let startAttempts = 0;
  let lastError: string | null = null;

  for (;;) {
    if (deps.isCancelled?.()) {
      return { ready: false, attempts, error: lastError };
    }

    attempts += 1;

    // ── 1. 查状态 ───────────────────────────────────────────────────
    let snapshot: LocalServiceSnapshot;
    try {
      snapshot = await deps.getStatus();
    } catch (err) {
      // ⚠️ 查不到状态 ≠ 服务没起来 ⇒ 记下来，继续等，**不碰服务**。
      snapshot = { status: 'unknown', error: describeError(err) };
    }

    const status: LocalServiceStatus = snapshot?.status ?? 'unknown';
    if (snapshot?.error) lastError = snapshot.error;

    // ── 2. 就绪 ⇒ 放行 ──────────────────────────────────────────────
    if (status === 'running') {
      deps.onUpdate?.({
        attempt: attempts,
        status,
        action: 'ready',
        error: lastError,
        label: describeServiceStatus('running'),
        progress: 100,
      });
      return { ready: true, attempts, error: lastError };
    }

    // ── 3. 明确没起来 ⇒ （过宽限期后）主动拉起一次 ─────────────────
    const canStart =
      (status === 'stopped' || status === 'error') &&
      startAttempts < maxStartAttempts &&
      now() - startedAt >= startGraceMs;

    if (canStart) {
      startAttempts += 1;
      deps.onUpdate?.({
        attempt: attempts,
        status,
        action: 'starting',
        error: lastError,
        label: '正在启动本地服务…',
        progress: 40,
      });
      try {
        const result = await deps.start();
        if (!result?.success && result?.error) {
          lastError = result.error;
        }
      } catch (err) {
        lastError = describeError(err);
      }
    }

    // ── 4. 继续等 ───────────────────────────────────────────────────
    deps.onUpdate?.({
      attempt: attempts,
      status,
      action: 'waiting',
      error: lastError,
      label: describeServiceStatus(status, lastError),
      progress: 30,
    });

    await sleep(pollMs);
  }
}
