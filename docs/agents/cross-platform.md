# ClawDao 跨平台禁止清单（分册）

> ⭐ 从 `AGENTS.md` 拆出（2026-11-17）。**常驻层在 `AGENTS.md`；本册按需读。**
>
> ## 为什么拆
>
> `AGENTS.md` 曾膨胀到 **366KB / 232,801 字符**，而 Pi SDK 会把项目上下文文件
> **全文**注入 `system.sections.project_context`（`resource-loader.js` 的
> `loadContextFileFromDir()` 是 `readFileSync` 全文，**无任何长度上限**）
> ⇒ **每个新会话一开门就自带约 11 万 token 的固定前缀**
> ⇒ 真机实测（2026-11-17）：全新员工会话（仅 1 条 user 消息）首轮
> `usage.input = 114,893` tokens ⇒ 一次性占满 128k 窗口的 89.8%
> ⇒ 用户报「我这是开启的新会话，怎么出现上下文达到上限？」。
>
> ⭐ 压缩救不了：SDK 压缩排除 system 消息（`compaction.js:51`）、压缩条目把
> `systemMessage` 原样复制回去（`session-manager.js:895`）、ClawDao 护栏把前缀当
> `protectedPrefix` 永不裁剪（`sdk-context-budget.ts:383`）
> ⇒ 「新建会话 / 点压缩」只是重新灌一遍同样的前缀 ⇒ 必然重现。

> ## 何时读本册
>
> - **碰 build / 打包 / 进程 / 路径 / 图标时必读**
> - 写 `scripts/*.mjs`、Rust 命令、`tauri.conf.json` 前
>
> ## 与既有机制的关系
>
> - ⚠️ **「三平台审查」的权威流程在
>   [`docs/coding-standards.md` §13](../../docs/coding-standards.md)（§13.1 原则 /
>   §13.2 影响面代码范围 / §13.3 强制 5 步 / §13.4 PR 模板 / §13.5 串版事故复盘）。
>   **本册不复制那份流程**（同一机制只留一份真值），只保留**本仓独有**的
>   JS / Rust / Tauri 三层禁止清单 + Windows 进程模型 + 图标嵌入规范。

---

**正面操作**：每改一个文件，用 `git diff --stat` 确认范围，grep `apps/desktop/src` 看是否有 reference，列出受影响的平台路径，dry-run / 实跑 / per-arch 显式 `--triples` 都跑一遍，把结果填到 commit message。

### JavaScript / Node.js 层规范

| 场景 | 禁止 | 正确做法 |
|------|------|----------|
| Shell 命令 | `lsof`、`xargs`、`kill -9`、`sleep`、`which` 等 Unix 专用命令 | 用 Node.js 脚本（`scripts/*.mjs`）封装平台判断逻辑 |
| 环境变量 | `VITE_MODE=web vite`（Unix `KEY=val` 语法） | 使用 `cross-env VITE_MODE=web vite` |
| 路径分隔符 | 硬编码 `/` 或 `\\` | 使用 `node:path` 的 `join()` / `resolve()` |
| 进程查找 | `lsof -ti :PORT` | Windows: `netstat -ano \| findstr :PORT` + `taskkill /F /PID {pid}` |
| 包管理器提示 | 只写 `curl \| bash` 安装方式 | 根据 `process.platform` 分别提示 PowerShell / curl |

### Rust 后端层规范

| 场景 | 禁止 | 正确做法 |
|------|------|----------|
| Unix 命令 | `Command::new("which")`、`Command::new("lsof")`、`Command::new("kill")` | Windows 使用 `where`、`netstat` + `taskkill`；或统一用条件编译 `#[cfg(target_os = "windows")]` |
| 用户目录 | `std::env::var("HOME")` | 使用 `dirs::home_dir()`（跨平台） |
| PATH 分隔符 | `split(':')` | `split(if cfg!(windows) { ';' } else { ':' })` |
| Symlink | `std::os::unix::fs::symlink` 裸调用 | 条件编译 `#[cfg(unix)]`，Windows 使用 `fs_extra::dir::copy` 或跳过 |
| 依赖配置 | 把通用 crate 放到 `[target.'cfg(target_os = "macos")'.dependencies]` | 通用依赖放 `[dependencies]`，仅平台专属 crate（如 `cocoa`）放 `[target]` |

### Tauri 配置层规范

| 场景 | 禁止 | 正确做法 |
|------|------|----------|
| `beforeDevCommand` | 写 Unix 管道命令（如 `lsof \| xargs kill`） | 调用跨平台 Node.js 脚本，或直接 `yarn dev` |
| `beforeDevCommand` 进程模型 | `execSync` 同步阻塞长时间运行进程 | `spawn` + 保持父进程存活，或使用 `yarn` pre/post hooks |

### Windows 进程模型陷阱（重要）

Tauri 的 `beforeDevCommand` 在 Windows 上由 `cmd.exe` 执行。以下行为会导致 spurious exit code 1：

1. **`execSync('yarn dev')`** 在 Windows 上不稳定，`cmd.exe` 进程组信号传播会导致父进程被误判为失败。
2. **Detached child + `stdio: 'inherit'`**：console handle 共享导致信号传播。
3. **`taskkill /F` 后立即 spawn**：旧进程可能仍在 `TIME_WAIT` 状态，需要 1-3 秒冷却。

**正确模式**：`spawn(process.execPath, [viteBin], { stdio: 'pipe', detached: true, windowsHide: true })` + pipe drain + `SIGBREAK` 忽略。

### 图标资源嵌入规范

- **不要**手动添加 `embed-resource` crate 或写 `.rc` 文件。
- `tauri-build` 已经自动处理：读取 `tauri.conf.json` 中的 `icon` 列表，编译时嵌入对应平台的资源。
- Windows 任务栏图标从 **exe PE 资源节**读取，`cargo clean` 后重新编译可解决缓存导致的图标 revert。
