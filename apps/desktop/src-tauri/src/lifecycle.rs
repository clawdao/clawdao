/**
 * src/lifecycle.rs — Plan 045 (v1.0.29) graceful-close handshake.
 *
 * When the user clicks the window close button we can't immediately
 * kill the process — there might be in-flight chat tasks (CEO stream,
 * employee tool call, etc.) that the user expects to keep running.
 * The previous behaviour was: CloseRequested → straight to
 * `process_registry.kill_all()`, which silently dropped every prompt.
 *
 * The new flow:
 *
 *   user clicks X
 *      │
 *      ▼
 *   Rust on_window_event receives CloseRequested
 *      │  api.prevent_close()   // halt the OS-level close
 *      │  window.emit("app://close-requested", ())
 *      ▼
 *   Frontend (App.tsx handleCloseRequest) listens:
 *      │  chatTaskRegistry.activeCount() === 0
 *      │     → invoke('confirm_close_window', { allow: true })
 *      │  > 0
 *      │     → 弹确认对话框
 *      │       ├─ 用户取消
 *      │       │     → invoke('confirm_close_window', { allow: false })
 *      │       │       (下次 X 重新触发流程)
 *      │       ├─ 确认退出(任务后台继续)
 *      │       │     → invoke('confirm_close_window', { allow: true })
 *      │       └─ 停止所有任务并退出
 *      │             → abort 所有 task → invoke('confirm_close_window',
 *      │               { allow: true })
 *      ▼
 *   Rust confirm_close_window handler:
 *      │  allow=true  → window.destroy()   // bypasses CloseRequested
 *      │  allow=false → do nothing
 *      ▼
 *
 * `window.destroy()` (not `window.close()`) is the key: destroy skips
 * the CloseRequested round-trip, so we don't re-enter this handler
 * and infinite-loop.
 */
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::AppState;

/// 关闭确认的**兜底时长**（毫秒）。
///
/// ⭐ v1.0.34 / plan 085 W2 —— 旧实现**没有任何兜底**：`lib.rs` 无条件
/// `prevent_close()` + `emit("app://close-requested")`，只要前端没画出来
/// （React 崩溃 / 弹窗被更高层级遮罩吃掉 / 首启向导分支漏挂），
/// **窗口就永远关不掉**，只能强杀 —— 080 事故的现场。
///
/// ⇒ 到点按**最安全默认**走：「后台继续并退出」（不丢正在跑的工作）。
///   前端同时有一份同样的兜底（`lifecycle/close-fallback.ts` 的
///   `CLOSE_CONFIRM_FALLBACK_MS`）⇒ 两边必须**同值**（守卫做跨语言比对）。
pub const CLOSE_FALLBACK_TIMEOUT_MS: u64 = 10_000;

/// 关闭握手的「代次」：每次请求 / 每次回答都推进。
/// 兜底线程只在代次**没变**时动手 ⇒ 用户点了「取消」或回答晚到时
/// 不会被兜底误杀（旧 timer 自动作废）。
static CLOSE_HANDSHAKE_GEN: AtomicU64 = AtomicU64::new(0);

/// 兜底是否仍然有效（纯函数 ⇒ Rust 单测直接验，不用起 Tauri）。
pub fn fallback_is_current(expected: u64, current: u64) -> bool {
    expected == current
}

/// 开一次关闭握手并**武装兜底**：`CLOSE_FALLBACK_TIMEOUT_MS` 内没人回答
/// ⇒ 主线程销毁窗口（等价于用户选了「后台继续并退出」）。
///
/// 为什么必须有两端兜底：前端那份依赖 React 活着；React 崩了就没人生效
/// ⇒ Rust 这份是**最后一道**，它不需要渲染进程参与。
pub fn arm_close_fallback(app: AppHandle) {
    let my_gen = CLOSE_HANDSHAKE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(CLOSE_FALLBACK_TIMEOUT_MS));
        if !fallback_is_current(my_gen, CLOSE_HANDSHAKE_GEN.load(Ordering::SeqCst)) {
            return; // 前端已经回答（或又开了一次新的握手）
        }
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if !fallback_is_current(my_gen, CLOSE_HANDSHAKE_GEN.load(Ordering::SeqCst)) {
                return;
            }
            eprintln!(
                "[App] close handshake unanswered after {CLOSE_FALLBACK_TIMEOUT_MS}ms \
                 — falling back to 'background continue and exit'"
            );
            if let Some(window) = app_for_main.get_webview_window("main") {
                let _ = window.destroy();
            }
        });
    });
}

/// 前端答了（任何答案，含「取消」）⇒ 推进代次，让所有在途兜底作废。
fn mark_close_answered() {
    CLOSE_HANDSHAKE_GEN.fetch_add(1, Ordering::SeqCst);
}

/// ⭐ v1.0.41 follow-up（2026-12-27 隔离实证）—— 退出时子进程清理的**唯一实现**。
///
/// ## 为什么需要它（真机取证，不是推测）
///
/// 旧代码把清理只挂在 `WindowEvent::Destroyed` 上，但 **macOS 的 Cmd+Q /
/// quit Apple event 走 NSApp terminate**：tao 的 `windowShouldClose:` 恒返回
/// NO（只发 CloseRequested）⇒ terminate 期间窗口**不会真正关闭** ⇒
/// `windowWillClose:` / `Destroyed` **永不触发** ⇒ 唯一到达的退出事件是
/// `RunEvent::Exit`（tao `LoopDestroyed`，见 tauri-runtime-wry 映射）。
/// 隔离实验（错开端口 5391 + 临时数据目录）实证：quit event 后主进程退出，
/// server-runtime 与 agent-server sidecar **双双孤儿化**（ppid=1），日志零清理。
/// SIGTERM 路径同理只跑了 `registry.kill_all()`，漏掉 sidecar（它的 Child
/// 在 GatewayService 内部的 process_lock 里，不在 registry）。
///
/// ⇒ 四条退出路径（Destroyed / confirm_close_window / RunEvent::Exit /
///   unix 信号 + Windows Ctrl+C）**全部收敛到本函数**（单一机制，§10）。
///
/// ## 幂等（多路径先后触发必须安全）
///
/// `kill_all` 清空登记表 ⇒ 再调返回 0；`GatewayService::stop` 用
/// `process_lock.take()` ⇒ 再调是 no-op；agent_runtime 两个 kill_all 同理。
/// 返回首次杀掉的进程数（供日志与守卫测试断言）。
pub fn shutdown_child_processes(
    registry: &crate::process_registry::ProcessRegistry,
    agent_runtime: &crate::agent_runtime::AgentRuntime,
    gateway: &crate::commands::gateway::GatewayService,
) -> usize {
    let killed = registry.kill_all();
    agent_runtime.kill_all_local_services();
    agent_runtime.kill_all_agents();
    // sidecar 的 Child 不在 registry 里 ⇒ 必须显式 stop（幂等）。
    let _ = gateway.stop();
    killed
}

/// Arguments for `confirm_close_window`. The frontend invokes this
/// command after the user picks "取消" / "确认退出" / "停止并退出"
/// in the close-confirmation dialog.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmCloseArgs {
    /// `true`  → user accepted the close (with or without stopping tasks).
    /// `false` → user cancelled; the window stays open.
    pub allow: bool,
    /// `true`  → frontend already called abort() on every chat task before
    ///            confirming. The Rust side just needs to clean up children.
    /// `false` → tasks keep running in the background; they survive the
    ///            close (the sidecar persists events to SQLite via the
    ///            `bus-event-log.ts` overflow log, so reconnecting picks
    ///            up where we left off).
    /// `None`  → equivalent to `false`. The Rust side doesn't need to
    ///            distinguish; this is purely informational for future
    ///            logging / hooks.
    #[serde(default)]
    pub stop_tasks: Option<bool>,
}

/// Tauri command the frontend calls to finalise a close handshake
/// that was started by the `app://close-requested` event.
///
/// Why a separate command (instead of an event back to Rust):
///   - Commands are awaitable from the frontend, so the dialog click
///     handler can resolve on the Rust reply and clean up its own
///     state (e.g. clear pending confirm dialog).
///   - The Rust side gets a strongly-typed `ConfirmCloseArgs` rather
///     than parsing a free-form event payload.
#[tauri::command]
pub async fn confirm_close_window(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    args: ConfirmCloseArgs,
) -> Result<(), String> {
    // ⭐ v1.0.34 / plan 085 W2 —— 用户**回答了**（哪怕是「取消」）⇒ 兜底作废。
    //   否则前端点了「取消」，10s 后 Rust 兜底照样把窗口关掉（那是真 bug）。
    mark_close_answered();

    if !args.allow {
        // User chose "取消". Leave the window open; the next X click
        // will re-trigger CloseRequested and we ask again. (We could
        // remember "user already answered once" to avoid pestering,
        // but the explicit-confirm policy is the v1.0.29 design —
        // a user who wants to leave should always be one click away
        // from cancelling).
        return Ok(());
    }

    // User confirmed close. Mirror the existing on_window_event
    // cleanup so children don't outlive the process: kill registered
    // processes, agent-runtime services, project runtime, Pi
    // gateway. We run the same path regardless of `stop_tasks` —
    // the frontend has already issued abort() to chat tasks if the
    // user picked "停止所有任务并退出", and the in-process chat
    // registry (`chatTaskRegistry`) is just data, not a process.
    if let Some(state) = app.try_state::<AppState>() {
        shutdown_child_processes(&state.process_registry, &state.agent_runtime, &state.gateway);
    }

    // destroy() skips the CloseRequested handler, which is the only
    // reason we don't recurse forever. close() would re-enter this
    // path because the close handshake uses prevent_close() above.
    //
    // Note: `_state` is held so the borrow checker is happy with the
    // AppState usage above; we don't actually need it after this
    // point but Rust doesn't know that.
    let _ = state;
    window
        .destroy()
        .map_err(|e| format!("failed to destroy window: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{fallback_is_current, shutdown_child_processes, CLOSE_FALLBACK_TIMEOUT_MS};

    /// 跨平台「长睡」子进程（unix: sleep / windows: timeout）——
    /// 守卫测试用它验证清理真的杀掉了登记过的 Child。
    fn spawn_sleeper() -> std::process::Child {
        #[cfg(unix)]
        {
            std::process::Command::new("sleep")
                .arg("30")
                .spawn()
                .expect("spawn sleep")
        }
        #[cfg(windows)]
        {
            std::process::Command::new("cmd")
                .args(["/C", "timeout", "/t", "30", "/nobreak"])
                .spawn()
                .expect("spawn timeout")
        }
    }

    /// ⭐ 核心守卫：清理函数**真的杀掉**登记过的子进程，且**幂等**
    /// （Destroyed / confirm / RunEvent::Exit / 信号多路径先后触发必须安全）。
    #[test]
    fn shutdown_kills_registered_children_and_is_idempotent() {
        let registry = std::sync::Arc::new(crate::process_registry::ProcessRegistry::new());
        let runtime = crate::agent_runtime::AgentRuntime::with_registry(registry.clone());
        let gateway = crate::commands::gateway::GatewayService::from_resource_dir(None);
        let child = spawn_sleeper();
        registry.register(
            "test-sleeper",
            crate::process_registry::ProcessKind::Other,
            None,
            "sleep".to_string(),
            vec!["30".to_string()],
            child,
        );

        // 第一次：杀掉 1 个；未 start 过的 gateway.stop() 必须是 Ok（no-op）。
        assert_eq!(shutdown_child_processes(&registry, &runtime, &gateway), 1);
        // 第二次：登记表已空 ⇒ 0，且不 panic（幂等）。
        assert_eq!(shutdown_child_processes(&registry, &runtime, &gateway), 0);
    }

    /// 剥注释（保留字符串字面量）—— 守卫只匹配真实代码，不被注释骗绿。
    fn strip_comments(src: &str) -> String {
        let mut out = String::new();
        let mut chars = src.chars().peekable();
        let mut in_str = false;
        let mut in_char = false;
        let mut escaped = false;
        while let Some(c) = chars.next() {
            if in_str || in_char {
                out.push(c);
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if (in_str && c == '"') || (in_char && c == '\'') {
                    in_str = false;
                    in_char = false;
                }
                continue;
            }
            match c {
                '"' => {
                    in_str = true;
                    out.push(c);
                }
                '\'' => {
                    // 区分字符字面量与生命周期标注（'a）：后者不进入 char 状态。
                    if chars.peek().map_or(false, |n| *n != '\\' && *n != '\'') {
                        out.push(c);
                    } else {
                        in_char = true;
                        out.push(c);
                    }
                }
                '/' if chars.peek() == Some(&'/') => {
                    for c2 in chars.by_ref() {
                        if c2 == '\n' {
                            out.push('\n');
                            break;
                        }
                    }
                }
                '/' if chars.peek() == Some(&'*') => {
                    chars.next();
                    let mut prev = '\0';
                    for c2 in chars.by_ref() {
                        if prev == '*' && c2 == '/' {
                            break;
                        }
                        prev = c2;
                    }
                    out.push(' ');
                }
                _ => out.push(c),
            }
        }
        out
    }

    /// ⭐ 接线守卫（现读真文件 + 剥注释）：lib.rs 的 **RunEvent::Exit** 分支
    /// 与**两个信号分支**都必须调用统一清理函数 —— 防止回退到
    /// 「清理只挂 Destroyed」的旧形态（那正是 Cmd+Q 孤儿化的根因）。
    #[test]
    fn exit_paths_in_lib_rs_all_wire_shutdown() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs");
        let src = std::fs::read_to_string(path).expect("read lib.rs");
        let code = strip_comments(&src);
        assert!(
            code.contains("tauri::RunEvent::Exit = event"),
            "lib.rs 必须有 RunEvent::Exit 分支（macOS Cmd+Q 不经过 Destroyed）"
        );
        // Destroyed + RunEvent::Exit + unix signal + windows ctrl_c = 4 处。
        assert!(
            code.matches("lifecycle::shutdown_child_processes").count() >= 4,
            "lib.rs 的 4 条退出路径都必须调用 lifecycle::shutdown_child_processes"
        );
    }

    /// 兜底时长必须与前端那份**同值**（前端守卫会读本文件做跨语言比对；
    /// 这里再钉一次「改了这里会有人发现」）。
    #[test]
    fn fallback_timeout_is_ten_seconds() {
        assert_eq!(CLOSE_FALLBACK_TIMEOUT_MS, 10_000);
    }

    /// ⭐ 核心不变量：**代次变了 ⇒ 兜底作废**。
    /// 用户点了「取消」/ 回答晚到 / 又点了一次 X —— 都必须让旧 timer 闭嘴，
    /// 否则「取消」10s 后窗口照样被关掉（那才是新引入的 bug）。
    #[test]
    fn fallback_is_invalidated_once_the_handshake_advances() {
        assert!(fallback_is_current(3, 3));
        assert!(!fallback_is_current(3, 4));
        assert!(!fallback_is_current(3, 2));
    }
}
