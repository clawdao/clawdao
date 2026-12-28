import React, { useCallback } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { FolderOpenIcon } from '@heroicons/react/24/outline';
import { initWorkspace } from '../../store/slices/file.slice';
import { pickDirectory } from '../../services/fs/directoryPicker';
// ⭐ plan 166 W0-8 —— 空间根的真值在 sidecar（`space_settings`）。
//   以前这里写 Tauri `settings.json` 的 `workspaceRoot` + `localStorage` 兜底
//   ⇒ 用户自定义过之后 sidecar 一无所知（索引 / 提示词 / 工具面都指向错的根）。
import { setSpaceRoot } from '../../services/space/spaceRoot';
import { useFileActions, useFileScopeState } from './index';

const RootFolderSelector: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const { setRootPath, loadDirectory } = useFileActions();
  const { rootPath } = useFileScopeState();

  const handleSelect = useCallback(async () => {
    // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
    //   浏览器形态没有原生 dialog ⇒ 以前这里必然抛错且被 console.error 吞掉
    //   ⇒ 「选择工作目录」点了没反应。
    const selected = await pickDirectory({ title: '选择工作目录' });
    if (!selected) return;
    try {
      // ⭐ 先落 sidecar（唯一真值）。它会展开 `~`、要求绝对路径、按需建目录；
      //   失败必须可见 —— 静默失败会让「界面显示的根」与「sidecar 实际用的根」
      //   长期不一致，而这种漂移只在换形态 / 重启后才暴露。
      const info = await setSpaceRoot(selected);
      const path = info.rootPath;
      setRootPath(path);
      dispatch(initWorkspace(path));
      loadDirectory({ rootPath: path, path: '.' });
    } catch (err) {
      console.error('Failed to select directory:', err);
    }
  }, [dispatch, setRootPath, loadDirectory]);

  // ⭐⭐⭐ v1.0.33 fix-16 —— **只渲染字符串**。
  //
  // 实测（2026-10-23 用户反馈）：浏览器形态下 `get_clawdao_home` 在 gateway
  // 侧回 501 ⇒ invoke 返回了一个**对象**（内部控制流哨兵）⇒ 它被当成
  // 「工作区根目录」存进 redux ⇒ 这里 `{rootPath}` 直接把**对象**交给 React
  // ⇒ **React error #31（Objects are not valid as a React child）**
  // ⇒ 整个「空间」页面白屏。
  //
  // ⇒ 纵深防御：**即使上游又漏进来一个对象，这里也只渲染字符串**
  //   （对象一律显示成「选择文件夹」，不崩）。
  const rootLabel = typeof rootPath === 'string' && rootPath.length > 0 ? rootPath : '选择文件夹';

  return (
    <button
      onClick={handleSelect}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-sm bg-claude-surfaceInset hover:bg-claude-border text-claude-text transition-colors"
      title="选择工作目录"
    >
      <FolderOpenIcon className="w-4 h-4" />
      <span className="max-w-[200px] truncate">{rootLabel}</span>
    </button>
  );
};

export { RootFolderSelector };
