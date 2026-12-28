# ADR-042: 跨平台 Per-Project Sandbox

> **状态**: 🚧 草案（2026-09-11 起草，v1.0.30 W4）
> **作者**: Claude Code
> **承接**: plan 058 W4 / 22 风险点之 19 (ProjectRuntime 进程组) + 6 (P0 必修)
> **范围**: v1.0.30 W4，与 v1.0.30 同步 ship

---

## 0. 背景

`project_runtime.rs::shell_command(command).spawn()` 当前直接 `sh -c "<任意字符串>"` 起 sidecar / 用户项目子进程。W2 R-1 (plan 060) 加了 shell injection 校验（拒绝 `;`/换行/`` ` ``/`$()`），但校验通过后**仍然裸跑**：

- 子进程没 process group 限制 — `kill(child.pid)` 不杀孙进程
- 没 CPU/内存/文件大小 rlimit — fork bomb 可吃掉整个 host
- 没 file descriptor 限制 — 穷举 `/proc/<pid>/fd` 可泄露
- 没网络 namespace 隔离 — 项目 A 的子进程能访问项目 B 的 127.0.0.1 端口

W4 目标：**所有 project 启动的子进程都进 sandbox**，三个平台统一接口 + dev 强制 bypass 开关。

---

## 1. 设计原则

1. **不发明新东西**（ponytail rung 2）：优先用 OS 原生 sandbox 机制，不引第三方 crate
2. **dev 友好**：bypass 开关（`CLAWDAO_SANDBOX_BYPASS=1`）让 dev 模式可以挂 debugger / 看 strace
3. **fail-closed**：sandbox 配置出错 → 拒绝启动（不让裸跑）
4. **三平台接口统一**：trait 一致，per-platform impl 各自实现 OS 原生机制
5. **w7 audit 兼容**：每次 sandbox 应用 + bypass 都写 audit log

---

## 2. 接口设计

```rust
// apps/desktop/src-tauri/src/core/sandbox/per_project.rs

/// v1.0.30 W4 — PerProjectSandbox 是 project 子进程的统一包装接口。
/// 三个平台各有一个 impl，dev 模式下走 BypassSandbox。
pub trait PerProjectSandbox: Send + Sync {
    /// 在 spawn 之前对 Command 施加 sandbox（pre-exec hook）。
    /// `project_path` 是子进程的 cwd，用于派生 fs scope。
    /// 返回 `Ok(())` 表示 sandbox 已就绪；返回 `Err` 表示配置错误
    /// 或 OS 拒绝（fail-closed）。
    fn apply(&self, cmd: &mut Command, project_path: &str) -> Result<(), String>;

    /// 用于 audit log + 调试输出。
    fn name(&self) -> &'static str;
}

/// 按平台 pick 实现 + 读 dev bypass env var。
pub fn pick_sandbox() -> Box<dyn PerProjectSandbox> {
    if std::env::var("CLAWDAO_SANDBOX_BYPASS").as_deref() == Ok("1") {
        eprintln!("[sandbox] CLAWDAO_SANDBOX_BYPASS=1 — dev bypass active");
        return Box::new(BypassSandbox);
    }
    #[cfg(target_os = "macos")]  return Box::new(MacosSandbox::default());
    #[cfg(target_os = "linux")]  return Box::new(LinuxSandbox::default());
    #[cfg(target_os = "windows")] return Box::new(WindowsSandbox::default());
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    compile_error!("PerProjectSandbox: unsupported target OS");
}
```

---

## 3. Per-platform 实现

### 3.1 macOS (当前 dev 平台)

- **进程组**：`CommandExt::pre_exec` 里 `setsid()` — child 自己的 session leader，`kill(-pid, SIGTERM)` 杀整组
- **资源限制**：`setrlimit(RLIMIT_CPU/RLIMIT_AS/RLIMIT_NOFILE/RLIMIT_FSIZE)`
- **Seatbelt**（`sandbox-exec` 替代品）：`/usr/lib/sandbox/sbx-exec` 私有二进制，写 `.sb` profile，**仅 macOS 10.x 有效**（Monterey+ 已删）
- **App Sandbox entitlements**：对 .app bundle 有效，sidecar 进程无效

> **务实选择**：macOS 只做进程组 + rlimit。Seatbelt profile 留给 v1.0.32（需要时用 sandbox_init 私有 API）。

### 3.2 Linux

- **seccomp**：`prctl(PR_SET_NO_NEW_PRIVS)` + `seccomp(SECCOMP_SET_MODE_FILTER, ...)` + BPF 程序
- **namespace**：`unshare(CLONE_NEWNS|CLONE_NEWPID|CLONE_NEWNET)` — 隔离 mount/pid/net
- **rlimit**：同 macOS

> **dev 必读**：seccomp 一旦施加不可逆（fail-closed）。dev 模式必须用 `CLAWDAO_SANDBOX_BYPASS=1` 或在 BPF 程序里留 hook。

### 3.3 Windows

- **Job Object**：`CreateJobObject` + `SetInformationJobObject(JobObjectExtendedLimitInformation, ...)`：
  - `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` — Job handle 关时杀进程
  - `JOB_OBJECT_LIMIT_BREAKAWAY_OK` — 允许子进程脱离（默认禁）
  - `JOB_OBJECT_LIMIT_PROCESS_MEMORY` / `JOB_OBJECT_LIMIT_JOB_MEMORY`
- **进程组**：用 Job Object 替代（Windows 没有 process group 原生概念）
- **rlimit**：`SetProcessWorkingSetSize` + Job Object 内存限制

> **Windows 注意事项**：WMI 父进程检测 / debugger attach / 自启动服务都受 Job Object 影响。dev 模式 bypass。

---

## 4. dev 强制 bypass 开关

```bash
# 三种方式（任一即可）
CLAWDAO_SANDBOX_BYPASS=1 ./clawdao
# 或
export CLAWDAO_SANDBOX_BYPASS=1
./clawdao
# 或在 build 时
cargo build --features sandbox-bypass  # 编译期硬编码
```

每次 bypass 启动：
- 写一条 audit log（Bypassed 状态 + actor="dev" + reason="CLAWDAO_SANDBOX_BYPASS=1"）
- 启动时 stderr 打印醒目的 ⚠ 警告
- 状态栏 AppRightDock 显示 "sandbox: bypass" 红色 chip

> **关键**：bypass 不是默认路径。生产用户不会设这个 env var；只有 dev / 调试需要。

---

## 5. 集成点

`project_runtime.rs::start()` (line 169 附近)：

```rust
let mut cmd = shell_command(command);
cmd.current_dir(path).stdin(...).stdout(...);
crate::core::sandbox::per_project::pick_sandbox()
    .apply(&mut cmd, path)?;  // <-- W4 新增
let child = cmd.spawn()?;
```

`services/embedded.rs` 侧车启动**不**走 sandbox（侧车是 ClawDao 自己控制的 Bun/Python 进程，信任边界内）—— W4 只 wrap project 子进程。

---

## 6. 完工标准 (W4)

- [ ] `core/sandbox/per_project.rs` 三个平台 impl 存在（macOS 真实 + Linux/Windows 真实或 stub + 明确 TODO）
- [ ] `CLAWDAO_SANDBOX_BYPASS=1` 走 BypassSandbox + 写 audit
- [ ] `project_runtime::start` 调 `pick_sandbox().apply(&mut cmd, path)`
- [ ] Rust 单测覆盖：trait dispatch、bypass 路径、rlimit 数值正确性
- [ ] macOS 实跑：`yarn dev` 启动后能在 Activity Monitor 看到子进程 group ID = 自身 PID
- [ ] Linux 真实 seccomp 验证（WSL2 / 真机 + `strace -f`）
- [ ] Windows Job Object 验证（Win VM + Process Explorer 看 Job 标签）
- [ ] 失败模式：sandbox 配置错误时项目启动被拒（不裸跑）

---

## 7. 后续

- v1.0.32：seccomp 完整 BPF 套件 + namespace 隔离
- v1.0.32：macOS `sandbox_init` 私有 API（如果 Apple 重新开放）
- v1.0.33：网络隔离（per-project netns）

---

## 8. 与既有文档的关系

- 承接 plan 058 W4 + 22 风险点之 6/19（P0 必修）
- 跟 plan 056 W6 共享 infra（PolicyEngine / AuditLog）— bypass 走 audit log
- 跟 plan 060 W2 互补 — W2 拦恶意字符串，W4 拦**合法字符串的越权行为**

---

> **决策时刻**: 2026-09-11 起草，等用户拍板
