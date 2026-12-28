/**
 * services/fsScope.ts — v1.0.30 收尾
 *
 * 把「用户当前在用的那个目录」在运行时加进 `tauri-plugin-fs` 的 scope。
 *
 * 背景：`capabilities/default.json` 的 `fs:scope` 是**静态**白名单
 * （`$HOME/.clawdao` / `$HOME/ClawDao` / Documents / Desktop / Downloads）。
 * v1.0.30 W3-1 为了让 `.ssh` / `.aws` / `.gnupg` 的 deny 真正生效，把
 * `$HOME/**` 从 allow 里删掉了 —— 代价是**用户自己的项目目录全在白名单
 * 之外**。项目放在 `~/projects/...` 时，凡是走 `@tauri-apps/plugin-fs`
 * 的读盘都被 Tauri ACL 静默拒绝：
 *
 *   - 拖图片进输入框 → 附件 chip 静默不出现（2026-10-01 用户报的那个 bug）
 *   - 树里拖动文件移动位置 → 写入被拒
 *   - 应用详情读 README / `projectInspector` 探测 package.json → 读不到，
 *     误判「没有启动命令」，启动按钮变灰
 *
 * FileManager 自己的列目录 / 预览走 Rust command（不过 plugin-fs scope），
 * 所以症状是「树里看得见、拖出来就没了」，非常迷惑。
 *
 * 安全性：`Scope::is_allowed` 先判 forbidden 再判 allowed（tauri 2.11
 * `src/scope/fs.rs`），所以运行时 allow **不会**覆盖 `fs:scope.deny`
 * —— `$HOME/.ssh` / `.aws` / `.gnupg` 依旧不可达。Rust 侧另外挡掉了
 * 「把 home 根本身 / 文件系统根放进 scope」的调用。
 */
import { invoke } from './tauri';
import { useEffect } from 'react';

/** 已 allow 过的目录，进程内去重 —— 同一个项目反复切 tab 不重复发 invoke。 */
const allowed = new Set<string>();

function normalize(path: string): string {
  return path.replace(/[\\/]+$/, '') || path;
}

/** 文件的父目录。跨平台（Windows 的 `\` 也要认）。 */
export function parentDir(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (idx <= 0) return path;
  return path.slice(0, idx);
}

/**
 * 把目录（或单个文件所在的目录）加入 plugin-fs scope。
 *
 * best-effort：失败只 warn，不抛 —— scope 补不上时上层会看到 plugin-fs
 * 自己的报错，那条链路已经各自有 error 处理。反过来在这里抛异常只会把
 * 「预览/启动按钮」这些无关功能一起弄挂。
 */
export async function allowFsScope(path: string | null | undefined): Promise<void> {
  if (!path) return;
  const target = normalize(path);
  if (allowed.has(target)) return;
  allowed.add(target);
  try {
    await invoke('allow_fs_scope_directory', { path: target });
  } catch (err) {
    // 没 allow 上就从去重表里摘掉，下次还能重试。
    allowed.delete(target);
    console.warn('[fsScope] allow directory failed:', target, err);
  }
}

/** 批量：给一批文件/目录批量补 scope（内部按去重表收敛）。 */
export async function allowFsScopeForPaths(paths: Array<string | null | undefined>): Promise<void> {
  const dirs = new Set<string>();
  for (const p of paths) {
    if (!p) continue;
    dirs.add(normalize(p));
  }
  await Promise.all([...dirs].map((d) => allowFsScope(d)));
}

/**
 * 组件侧用法：`useFsScope(path)` —— 目录一换就补 scope。
 * 挂在这三条链路上就够了：FileManager 根目录（拖拽 / 预览 / 移动）、
 * 应用详情弹窗（README）、`projectInspector`（启动命令探测）。
 */
export function useFsScope(path: string | null | undefined): void {
  useEffect(() => {
    if (!path) return;
    void allowFsScope(path);
  }, [path]);
}
