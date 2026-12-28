/**
 * `command-diagnostics.ts` —— v1.0.39 / plan 186 W4：
 * **「这条命令到底怎么了」的诊断口径**（唯一实现）。
 *
 * ⭐ v1.0.39 / plan 189 —— 从 `routes/` 提升到 `server/`：路由守卫 ⑥
 *   禁止 `routes/` 内的同层相对引用（`from './`），同层 helper 一律放 `server/`。
 *
 * ## 为什么需要它（真机事故 2026-12-11）
 *
 *   前端报：`[tauri/web] Command "employee_update" timed out after 20000ms
 *   (sidecar 无响应或连接池被占满)`，而 **sidecar 侧什么都查不到** ——
 *   因为 `POST /api/tauri/:cmd` **只在失败时打日志**，成功时是**静默**的。
 *
 *   ⇒ 「请求根本没到 sidecar」与「到了、sidecar 也干了、只有渲染进程没收到响应」
 *     **无法区分** ⇒ 排查只能靠猜。
 *
 *   本次最终靠两件事定性（都可复现）：
 *     ① 同一条命令用 curl 直打 sidecar ⇒ **15ms** 返回 200；
 *     ② 渲染进程（msedgewebview2）对 `127.0.0.1:5291` 的连接数采样 ⇒
 *        **3 条 Established（= SSE 预算）+ 8 条 TimeWait** ⇒
 *        浏览器每主机 6 条的连接池被**常驻 SSE + 长回合**占满 ⇒
 *        新的请求在 Chromium 内部排队等 socket ⇒ **写落库了，界面却说「保存失败」**。
 *
 * ## 这里的职责边界
 *
 *   本模块只**产出诊断文案**（纯函数 ⇒ 可单测）；
 *   「什么时候打日志」由路由决定（`tauri-proxy.ts`）。
 *
 * @module command-diagnostics
 */

/**
 * ⭐ **慢命令的告警阈值**（毫秒）。
 *
 * 取 2s：sidecar 托管的绝大多数命令都是本地 DB 读写（实测 15~60ms）⇒
 * 2s 已经算「异常」而不是「忙」⇒ 只在真有问题时才打日志。
 */
export const SLOW_COMMAND_MS = 2_000;

/** 一次命令执行的可观测事实。 */
export interface CommandObservation {
  /** 客户端在命令执行期间**断开**（fetch 被超时 / abort 掐掉）。 */
  clientGone: boolean;
  /** 命令执行耗时（毫秒）。 */
  elapsedMs: number;
}

/**
 * 产出这条命令的诊断行；**没有值得说的事**时返回 `null`（⇒ 不打日志）。
 *
 * ⭐ 优先级：**客户端断开 > 慢** —— 前者是本类故障的**指纹**
 *   （请求到了、sidecar 干了，只有渲染进程没收到响应）。
 */
export function describeCommandObservation(
  cmd: string,
  observation: CommandObservation,
): string | null {
  const { clientGone, elapsedMs } = observation;
  if (clientGone) {
    return (
      `[gateway] command "${cmd}" client disconnected after ${elapsedMs}ms ` +
      '(请求已到达 sidecar，客户端先放弃了 —— 多半是渲染进程连接池被占满)'
    );
  }
  if (elapsedMs >= SLOW_COMMAND_MS) {
    return `[gateway] command "${cmd}" took ${elapsedMs}ms`;
  }
  return null;
}
