/**
 * commands/host-info.ts —— 「宿主环境信息」命令族（v1.0.33 fix-16）。
 *
 * ## 为什么这一族要单独存在
 *
 * 这 4 条命令**在 Rust 侧一直都有**，但 **sidecar 一直没实现** ⇒
 * 浏览器形态下 gateway 对它们回 **501** ⇒ 前端 `services/tauri.ts` 的
 * `webInvoke()` 在 web 模式里**没有原生 IPC 可回退**，于是把内部哨兵
 * `{__fallbackToNative:true, status, detail}` **当返回值吐了出去**。
 *
 * ⭐ 最致命的一条是 `get_clawdao_home`：
 *   `services/workspace.ts#getWorkspacePath()` 拿它当「工作区根目录」，
 *   而 `getWorkspacePath()` **不校验返回类型** ⇒ 对象被当成路径塞进
 *   redux 的 `rootPath` ⇒ `RootFolderSelector` 直接渲染 `{rootPath}`
 *   ⇒ **React error #31（Objects are not valid as a React child）**
 *   ⇒ 整个「空间」页面白屏（用户实测，2026-10-23）。
 *
 * ## 这一族的口径（**逐字对齐 Rust**）
 *
 * | 命令 | Rust 实现 | sidecar 实现 |
 * |---|---|---|
 * | `get_clawdao_home` | `core/paths.rs::clawdao_home()` | `paths.ts::getClawdaoHome()` |
 * | `get_clawdao_config_home` | `core/paths.rs::clawdao_config_home()` | `paths.ts::getClawdaoConfigHome()` |
 * | `get_app_version` | `commands/system.rs`（`CARGO_PKG_VERSION`） | 读包根 `package.json` 的 `version` |
 * | `get_system_info` | `commands/system.rs`（`{os, arch}`） | `process.platform` / `process.arch` 归一 |
 *
 * ⚠️ `get_app_version` 的版本号：Rust 取的是 Tauri 应用的 `Cargo.toml` 版本，
 *   sidecar 取的是 `@clawdao/clawdao` 的 `package.json` 版本 ——
 *   两者由 `scripts/sync-version.mjs` **强制同版本**，所以口径一致。
 */

import { getClawdaoConfigHome, getClawdaoHome } from '../paths';
import { getPackageVersion } from '../../package-info';

/** Rust `core::paths::get_clawdao_home` —— 用户数据根（`~/ClawDao`，可用 `CLAWDAO_HOME` 覆盖）。 */
export function getClawdaoHomeCommand(): string {
  return getClawdaoHome();
}

/** Rust `core::paths::get_clawdao_config_home` —— 系统配置根（`~/.clawdao`）。 */
export function getClawdaoConfigHomeCommand(): string {
  return getClawdaoConfigHome();
}

/**
 * Rust `commands::system::get_app_version` —— 当前应用版本号。
 *
 * ⭐ 读**包根**的 `package.json`（`resolvePackageRoot()` 按 `manifest.json` 向上找
 * ⇒ 源码形态 / bundle 形态 / npm 安装形态三种都对）。
 *
 * ⭐ **唯一实现**在 `src/package-info.ts::getPackageVersion()` —— CLI 也走它
 * ⇒ 「库版本」只有一个出处，代码与库版本不可能出现偏差
 * （CLI 曾把版本号写死成 `'1.0.34'`，v1.0.35~v1.0.37 都没更新）。
 */
export function getAppVersion(): string {
  return getPackageVersion();
}

/** Rust `commands::system::SystemInfo` 的逐字镜像（camelCase 字段名）。 */
export interface SystemInfo {
  os: string;
  arch: string;
}

/**
 * Rust `commands::system::get_system_info` —— `{os, arch}`。
 *
 * ⭐ 值域与 Rust 对齐（前端 `ModelTab` 按 `'macos' / 'windows' / 'aarch64'` 判断）：
 *   - os  ：`windows` / `macos` / `linux`（Node 的 `win32` / `darwin` 要翻译）
 *   - arch：`x86_64` / `aarch64` / `x86`（Node 的 `x64` / `arm64` / `ia32` 要翻译）
 */
export function getSystemInfo(): SystemInfo {
  const os =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
  const arch =
    process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : process.arch === 'ia32' ? 'x86' : process.arch;
  return { os, arch };
}
