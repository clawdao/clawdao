/**
 * revealInDock —— 「在右侧 Dock 里定位一个文件」的共享逻辑。
 *
 * 2026-09-16 — 起因（用户批注）：点消息里的产物 chip 后，Dock 打开了、
 * 文件也在目录树里，但**预览区还是"选择一个文件以预览"**。原因是
 * CurrentAppTab / SpaceTab 的 pendingOpen 消费者只 dispatch 了
 * `setCurrentPath`（把**文件路径**当目录去导航），从没 dispatch
 * `setPreviewFile` —— `pending.reveal === 'preview'` 这个字段根本没人读。
 *
 * 现在两个 tab 共用这里的两个纯函数：
 *   - `parentDirOf`   → 进入文件所在**目录**（原来传的是文件本身）
 *   - `fsEntryFromPath` → 合成 previewFile 所需的 FsEntry（预览面板 + 目录树
 *     的 scrollIntoView 都靠它）
 */
import type { FsEntry } from '../../store/slices/file.slice';
import { setCurrentPath, setPreviewFile } from '../../store/slices/file.slice';
import { tryCanonicalize } from './dockOpener';

/** 从绝对路径合成 FsEntry。文件系统里的 size / mtime 这里拿不到，留空。 */
export function fsEntryFromPath(absPath: string): FsEntry {
  const name = absPath.split(/[\\/]/).filter(Boolean).pop() ?? absPath;
  const dot = name.lastIndexOf('.');
  return {
    name,
    path: absPath,
    is_dir: false,
    size: 0,
    modified_at: '',
    extension: dot > 0 ? name.slice(dot + 1) : null,
  };
}

/**
 * 文件所在目录（相对 scope root 的路径，'.' 表示根）。
 * 传文件路径进去、拿目录出来 —— Dock 要"进入父目录"才能让文件在树里可见。
 */
export function parentDirOf(absPath: string, root: string): string {
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const dir = absPath.split(/[\\/]/).slice(0, -1).join('/');
  const rel = dir.slice(cleanRoot.length).replace(/^[\\/]+/, '');
  return rel || '.';
}

/**
 * pendingOpen 消费的共享逻辑（2026-11-23 从 CurrentAppTab / SpaceTab 抽出，
 * 单一机制 —— 此前两个 tab 各写一份，且都不认目录）：
 *   - 文件 → 进父目录；`reveal === 'preview'` 时直接塞预览
 *   - 目录 → 直接导航**进目录本身**（「打开所在文件夹」）
 *
 * isDir 用 `tryCanonicalize`（Tauri `resolve_canonical_path`）现查；
 * 命令不可用（测试环境）按文件处理，行为与旧版一致。
 *
 * 调用方负责「abs 在 root 内」的归属判断与 `clearPendingOpen()`。
 */
export async function revealPendingPathInScope(opts: {
  absPath: string;
  root: string;
  scope: 'current-app' | 'space';
  reveal?: 'preview' | 'reveal-in-tree';
  dispatch: (action: unknown) => void;
}): Promise<void> {
  const { absPath: abs, root, scope, reveal, dispatch } = opts;
  const { isDir } = await tryCanonicalize(abs);
  if (isDir) {
    // 目录 → 导航进目录本身。相对路径统一 `/` 分隔（与 parentDirOf 一致）。
    const rootNorm = root.replace(/[\\/]+$/, '');
    const rel =
      abs.slice(rootNorm.length).replace(/^[\\/]+/, '').replace(/[\\/]+/g, '/') || '.';
    dispatch(setCurrentPath({ scope, path: rel }));
    return;
  }
  dispatch(setCurrentPath({ scope, path: parentDirOf(abs, root) }));
  if (reveal === 'preview') {
    dispatch(setPreviewFile({ scope, file: fsEntryFromPath(abs) }));
  }
}
