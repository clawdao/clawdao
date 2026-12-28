/**
 * 项目发现与安装服务
 *
 * ponytail: PR-D 收窄 — 仅保留「URL/git clone 安装」能力。
 *   - 远程搜索 / 演示数据 / 模板浏览都已迁到 DDN-Hub Marketplace（DiscoverTab）
 *   - 此处只保留安装目录约定（getDefaultProjectsDir / 常量）
 *
 * 2026-08-22 — installRemoteProject（dialog.ask 原生确认 + 同步 clone）已删除：
 * 「从 URL 导入」改走 CEO 委派安装任务（services/appInstallTask.ts），
 * 与发现页「安装」共用确认弹窗 + taskQueue 链路，不再在 UI 线程同步执行。
 */

import type { RemoteProject } from '../types';

/** 默认项目 Registry URL */
export const DEFAULT_REGISTRY_URL = 'https://registry.clawdao.app/v1/projects';

/** 默认项目安装根目录 */
export const DEFAULT_PROJECTS_DIR_NAME = 'ClawDao';

/** 空白应用 / 项目的默认存放子目录（避免污染 ClawDao 根目录） */
export const PROJECTS_SUBDIR = 'projects';

/**
 * 获取系统默认的项目安装根目录
 * 在用户家目录下的 ClawDao/projects 文件夹（跨平台由 join 处理分隔符）
 *
 * ⭐ v1.0.33 fix-15 —— **两种形态同一个来源**：
 *   以前这里只走 `@tauri-apps/api/path` 的 `homeDir()` —— 那是 Tauri 原生插件，
 *   浏览器形态直接抛错 ⇒ 默认路径恒为空 ⇒「创建应用」弹窗打开即残废
 *   （实测：路径框显示 `/应用名称`，因为 path 变量是空串）。
 *   现在统一走 `getUserHomeDirectory()`：桌面端仍是原生 homeDir()，
 *   浏览器端由 gateway 的 `home_directory` 回答（sidecar 与浏览器**同机**）。
 */
export async function getDefaultProjectsDir(): Promise<string> {
  const { getUserHomeDirectory, joinDirectoryPath } = await import(
    '../../../services/fs/directoryPicker'
  );
  const home = await getUserHomeDirectory();
  return joinDirectoryPath(home, DEFAULT_PROJECTS_DIR_NAME, PROJECTS_SUBDIR);
}

/**
 * 「新建空白应用」的默认落盘路径 = `<默认项目目录>/<名字>`。
 *
 * ⭐⭐⭐ v1.0.33 fix-17 —— 这条路径以前在**两个文件里各写了一份**
 *   （`components/SessionPanel/NewProjectMenu.tsx` 与
 *   `components/common/CreateProjectMenu.tsx`），而且两处都：
 *
 *   ① 用 `@tauri-apps/api/path` 的 `join()` —— **Tauri 原生插件**
 *      ⇒ 浏览器形态直接抛错 ⇒「新建空白应用」在浏览器里必挂；
 *   ② 硬拼 `/` ⇒ Windows 上得到 `C:\Users\...\ClawDao\projects/名字`
 *      —— 与「创建应用」弹窗里显示的路径**不一致**（用户实测截图②）。
 *
 * ⇒ 现在**只有这一个出口**：与 `getDefaultProjectsDir()` 同源，
 *   分隔符由 `joinDirectoryPath()` 按基路径形态决定
 *   （Windows ⇒ `\`，POSIX ⇒ `/`）。
 */
export async function getBlankProjectPath(name: string): Promise<string> {
  const { joinDirectoryPath } = await import('../../../services/fs/directoryPicker');
  const base = await getDefaultProjectsDir();
  return joinDirectoryPath(base, name.trim().replace(/\s+/g, '-'));
}

/**
 * ponytail: 已废弃 — 旧「模板」Tab 使用，已并入 DDN-Hub Marketplace。
 *   保留类型导出避免外部导入报错，调用方会触发 no-op。
 */
export type { RemoteProject };