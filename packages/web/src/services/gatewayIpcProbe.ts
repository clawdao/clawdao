/**
 * gatewayIpcProbe —— **A12 的 IPC 自检探针**（plan 076 W6）。
 *
 * ## 为什么探针在**前端**而不是 Rust
 *
 * A12 要回答的问题是：「主窗口切到 gateway 托管的前端后，
 * **桌面端的原生能力还在不在**？」
 *
 * ⭐⭐⭐ 实测踩过的坑：**Rust → JS 的 `eval` 在本 app 里整体不可用**
 * （`eval` 与 `eval_with_callback` 都不生效 ⇒ wry 的
 * `pending_scripts` 队列把 callback 丢掉了，
 * 见 `wry-0.55.0/src/wkwebview/mod.rs:721` 与
 * `wry-0.55.0/src/wkwebview/navigation.rs:29`）。
 * ⇒ Rust 侧**没法主动问页面**，只能**等页面说话**。
 *
 * ⇒ 所以探针放进前端：**页面自己**把结论回报给 Rust。
 *
 * ## 探针回报什么（两件事，都必须成立才算通过）
 *
 * | # | 结论 | 怎么测 | 为什么必须测 |
 * |---|---|---|---|
 * | ① | **IPC 通道通** | `__TAURI_INTERNALS__.invoke('gateway_frontend_ipc_probe', …)` 能被 Rust 收到 | 页面在远程 origin 上能不能跟 Rust 说话 |
 * | ② | **ACL 放行核心插件命令** | 先 `invoke('plugin:app|version')`，成功才算放行 | ⭐ 本项目**没有** app 级 ACL manifest ⇒ Tauri 只对**插件命令**做 ACL 判定（`tauri-2.11.0/src/webview/mod.rs:1826`）⇒ 只测应用命令**证明不了**原生能力（弹窗 / 文件 / 打开路径）还在 |
 *
 * ## 为什么用 `__TAURI_INTERNALS__.invoke` 而不是 `services/tauri.ts` 的 `invoke`
 *
 * `services/tauri.ts` 的 `invoke` 会**按路由表**把命令改道到 gateway（HTTP）
 * ⇒ 用它测「IPC 通不通」是**自欺欺人**（测到的是 HTTP，不是 IPC）。
 * ⇒ 这里**必须**用底层原生出口。
 */

/** Rust 侧探针命令名（应用命令 ⇒ 不受 ACL 约束）。 */
const PROBE_COMMAND = 'gateway_frontend_ipc_probe';

/** 核心插件命令（受 ACL 约束 ⇒ 用它验「原生能力还在不在」）。 */
const ACL_PROBE_COMMAND = 'plugin:app|version';

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** ⭐ 回报一次探针结论。 */
async function report(origin: string, aclOk: boolean): Promise<void> {
  const it = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!it?.invoke) return;
  try {
    await it.invoke(PROBE_COMMAND, { origin, aclOk });
  } catch {
    // 回报失败（Rust 侧命令不存在 / IPC 已断）⇒ 忽略：
    // Rust 侧超时会自己回退，不会白屏。
  }
}

/**
 * ⭐ 启动一次 IPC 探针（幂等；每次页面加载都会跑）。
 *
 * ⭐ 只在**真的在 Tauri 里**时才发（浏览器形态没有 `__TAURI_INTERNALS__`）。
 */
export function runGatewayIpcProbe(): void {
  const it = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!it?.invoke) return;

  const origin = String(window.location?.origin ?? '');

  // ② 先打一次**核心插件命令**（受 ACL 约束）⇒ 它通了才说明原生能力还在。
  let aclProbe: Promise<unknown>;
  try {
    aclProbe = Promise.resolve(it.invoke(ACL_PROBE_COMMAND));
  } catch {
    aclProbe = Promise.reject(new Error('acl probe threw synchronously'));
  }

  aclProbe
    .then(() => report(origin, true))
    .catch(() => report(origin, false))
    // ⚠️ ① 的回报在 `report` 内部 ⇒ 无论 ① 成没成都已经回报了「IPC 通」
    //    （能走到 report 本身就说明 IPC 通道是通的）。
    .catch(() => undefined);
}
