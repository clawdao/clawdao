/**
 * useDragToMove — 「把东西拖到某个文件夹行上就移进去」的落点。
 *
 * 为什么是共享 hook 而不是写在 FileList 里：默认视图是 `reader`，它只挂
 * `DirectoryTree`，`FileList` 压根不渲染。落点只挂在 FileList 上的话，用户
 * 在默认界面里拖的全是树的行，那条交互永远点不到。所以树和列表共用同一份。
 *
 * 后端不需要新命令：`rename_entry` 就是 `fs::rename`，对目录一样成立，
 * 「移动」只是把新路径的父目录换掉。
 */
import { useState } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import type { FsEntry } from '../../store/slices/file.slice';
import { renameFile } from '../../store/slices/file.slice';
import { CLAWDAO_FILE_MIME, decodeDragPayload } from '../../services/appDock/dragPayload';
import { useFileActions, useFileScopeState } from './index';

export interface DragToMove {
  /** 正在被悬停接纳的文件夹路径（用来打高亮）。 */
  dropTarget: string | null;
  /** 挂到文件夹行上。文件行传进去会得到空对象 —— 文件不是落点。 */
  dirDropProps: (entry: FsEntry) => Record<string, unknown>;
  /** 拖拽结束（含取消）时清高亮。 */
  endDrag: () => void;
}

export function useDragToMove(): DragToMove {
  const dispatch = useDispatch<AppDispatch>();
  const { rootPath, currentPath } = useFileScopeState();
  const { loadDirectory, clearSelection } = useFileActions();
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  async function drop(e: React.DragEvent, target: FsEntry) {
    if (!e.dataTransfer.types.includes(CLAWDAO_FILE_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);

    const payloads = decodeDragPayload(e.dataTransfer.getData(CLAWDAO_FILE_MIME));
    if (!payloads) return;

    let moved = 0;
    for (const p of payloads) {
      // 跨根（空间 ↔ 当前应用）要拷贝+删除，不在这次范围内：只做同根移动。
      if (p.rootPath !== rootPath) continue;
      if (p.path === target.path) continue;
      // 不能把文件夹拖进它自己的子孙里 —— fs::rename 会失败，但先挡掉更干净。
      if (target.path.startsWith(`${p.path}/`)) continue;
      // 末段取 path 的 basename 而不是 payload 里的 name：name 是显示字段，
      // 拿它拼路径会让一次「移动」顺手把文件改名。
      const base = p.path.split('/').pop() || p.name;
      const newPath = target.path === '.' ? base : `${target.path}/${base}`;
      if (newPath === p.path) continue; // 本来就在里面
      try {
        await dispatch(renameFile({ rootPath, oldPath: p.path, newPath })).unwrap();
        moved += 1;
      } catch (err) {
        console.error('[FileManager] move failed:', p.path, '→', newPath, err);
      }
    }

    if (moved > 0) {
      // 树的每个节点都盯着 scope 的 entries 引用重拉自己，所以刷新当前目录
      // 就够了 —— 展开中的节点会跟着刷新，不会留着已经移走的行。
      loadDirectory({ rootPath, path: currentPath });
      clearSelection();
    }
  }

  function dirDropProps(entry: FsEntry) {
    if (!entry.is_dir) return {};
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(CLAWDAO_FILE_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setDropTarget((t) => (t === entry.path ? t : entry.path));
      },
      onDragLeave: (e: React.DragEvent) => {
        // 只在真正离开这一行时清高亮；进入子元素会先冒一次 dragleave。
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDropTarget((t) => (t === entry.path ? null : t));
      },
      onDrop: (e: React.DragEvent) => {
        void drop(e, entry);
      },
    };
  }

  return { dropTarget, dirDropProps, endDrag: () => setDropTarget(null) };
}
