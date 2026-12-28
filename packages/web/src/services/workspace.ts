/**
 * Workspace path utilities — v1.0.25-pi Plan 28 Stage 4
 * (v1.0.31-pi rename: `~/workspace/` → `~/ClawDao/`).
 *
 * Tool artifacts (voices, videos, images) are stored directly under
 * the ClawDao user data root (default `~/ClawDao/`, or
 * `$CLAWDAO_HOME`). The base is resolved by Rust (`core/paths.rs`),
 * not by this module — we delegate via the `get_clawdao_home` Tauri
 * command so the renderer agrees with the Rust bootstrap.
 *
 * `WORKSPACE_ROOT` is kept as a fallback literal only — production
 * code MUST resolve the path via `getWorkspacePath()` so env
 * overrides are honored. The exported constant exists for tests and
 * for code that genuinely needs to inspect the configured root
 * without invoking Tauri.
 */

export const WORKSPACE_ROOT = '~/ClawDao';

export async function getWorkspacePath(): Promise<string> {
  // Resolve via the Rust side so env overrides are honored and the
  // path is always absolute and platform-correct.
  const { invoke } = await import('@/services/tauri');
  const resolved = await invoke<string>('get_clawdao_home');
  // ⭐⭐⭐ v1.0.33 fix-16 —— **必须校验返回类型**。
  //
  // 以前这里直接把 invoke 的结果当路径用。实测（2026-10-23 用户反馈）：
  // 浏览器形态下 `get_clawdao_home` 在 gateway 侧还没实现（回 501）⇒
  // invoke 返回了一个**对象**（内部控制流哨兵）⇒ 它被当成「工作区根目录」
  // 存进 redux 的 `rootPath` ⇒ 渲染 `{rootPath}` ⇒ **React error #31**
  // ⇒ 整个「空间」页面白屏。
  //
  // ⇒ 这里**只接受字符串**；拿到别的东西一律抛错（调用方有 catch），
  //   宁可「没有工作区」，也不要一个会污染全局状态的对象。
  if (typeof resolved !== 'string' || resolved.length === 0) {
    throw new Error(
      `get_clawdao_home returned a non-string value (${typeof resolved}) — ` +
        `refusing to use it as a workspace path.`,
    );
  }
  return resolved;
}

export async function getVoicesDir(): Promise<string> {
  const { join } = await import('@tauri-apps/api/path');
  return join(await getWorkspacePath(), 'voices');
}

export async function getVideosDir(): Promise<string> {
  const { join } = await import('@tauri-apps/api/path');
  return join(await getWorkspacePath(), 'videos');
}

export async function getImagesDir(): Promise<string> {
  const { join } = await import('@tauri-apps/api/path');
  return join(await getWorkspacePath(), 'images');
}

export async function ensureWorkspaceDirs(): Promise<void> {
  const { invoke } = await import('@/services/tauri');
  await invoke('ensure_directory', { path: await getVoicesDir() });
  await invoke('ensure_directory', { path: await getVideosDir() });
  await invoke('ensure_directory', { path: await getImagesDir() });
}
