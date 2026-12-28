import React, { useState, useCallback, useEffect, useRef } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import type { FsEntry } from '../../store/slices/file.slice';
import { invoke } from '../../services/tauri';
import {
  CLAWDAO_FILE_MIME,
  encodeDragPayload,
  makeDragPayload,
} from '../../services/appDock/dragPayload';
import { ContextMenu } from './FileOperations/ContextMenu';
import { recordRecentFile } from './recentFiles';
import { useFileActions, useFileScope, useFileScopeState } from './index';
import { useDragToMove } from './useDragToMove';
import { pathBasename } from '../../utils/pathBasename';
/**
 * 树节点的拖拽源。payload 用 W3 协议(`application/x-clawdao-file`),
 * 和 FileList 发出的完全一致 —— 聊天输入框不需要知道东西是从列表还是
 * 树上拖过来的。
 *
 * 用的是 `scope` 而不是全局 `activeScope`,理由同 FileList:同一个
 * payload 里要带上"哪个 scope 的哪个根目录",解析方(dockOpener)靠它
 * 判定归属。
 */
function makeTreeDragHandler(scope: 'space' | 'current-app', rootPath: string, entry: FsEntry) {
  return (e: React.DragEvent) => {
    e.dataTransfer.setData(
      CLAWDAO_FILE_MIME,
      encodeDragPayload([makeDragPayload(scope, rootPath, entry)]),
    );
    // 纯文本兜底:拖到外部编辑器也能看到点什么。消费者必须优先读自定义 MIME。
    e.dataTransfer.setData('text/plain', entry.name);
    // copyMove:丢给聊天框是"复制成附件",丢给列表里的文件夹行是"移动"。
    e.dataTransfer.effectAllowed = 'copyMove';
  };
}

function getFileIcon(entry: FsEntry): string {
  if (entry.is_dir) return '📁';
  const ext = entry.extension?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp'].includes(ext)) return '🖼️';
  if (['md', 'mdx', 'txt', 'rtf'].includes(ext)) return '📄';
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java', 'sh', 'bash'].includes(ext)) return '📝';
  if (['json', 'yaml', 'yml', 'xml', 'csv'].includes(ext)) return '📊';
  if (['pdf'].includes(ext)) return '📕';
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(ext)) return '🎵';
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) return '🎬';
  if (['zip', 'tar', 'gz', 'rar'].includes(ext)) return '🗜️';
  return '📄';
}

// ── 缩进（v1.0.35 / plan 124 · 用户 2026-11-17 批注）─────────────────────────
//
// 「**文件夹里的文件再往右侧错开更明显一些**，层级要明显」+「前面的多选框去掉吧」。
//
// ⭐ 去掉勾选框之前，**文件夹行比文件行多占一个 16px 的槽位**
//   （文件夹行 = [chevron 16][checkbox 16][📁]，文件行 = [checkbox 16][📄]）
//   ⇒ 同深度的文件夹与文件，**文件名反而错开在左边**（文件比文件夹靠左 20px）
//   ⇒ 「文件在文件夹里面」这件事在视觉上不成立 ⇒ 这就是用户看到的那处别扭。
//
// ⇒ 现在：勾选框拆掉，文件夹行只剩 [chevron 16][📁]；
//   文件行**主动跳过 chevron 列**（16px）+ 4px 间距，**再多让 12px**
//   ⇒ 同深度的文件，图标与名称都比文件夹**更靠右** ⇒ 层级一眼能看出来。
const INDENT_BASE = 8;      // 根行左边距
const INDENT_STEP = 20;     // 每深一层 +20px（原来 16px ⇒ 层级更明显）
const INDENT_FILE_EXTRA = 32; // 文件比同层文件夹再往右（chevron 16 + 间距 4 + 多让 12）

function dirname(path: string): string {
  if (!path || path === '.') return '.';
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '.' : path.slice(0, idx);
}

/** 提取文件路径的所有父目录路径(不含文件本身),用于自动展开到目标文件。
 *  例: `outputs/clawdao-install-doc/document.md` -> `['outputs', 'outputs/clawdao-install-doc']` */
function getParentPaths(filePath: string): string[] {
  const parts = filePath.split('/').filter(Boolean);
  const parents: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    parents.push(parts.slice(0, i).join('/'));
  }
  return parents;
}

interface TreeContextMenuState {
  x: number;
  y: number;
  entry: FsEntry;
}

interface FileNodeProps {
  entry: FsEntry;
  depth: number;
  isSelected: boolean;
  /** 当前 previewFile 的路径;若匹配则挂 ref 并 scrollIntoView 一次 */
  previewFilePath: string | null;
  onOpen: (entry: FsEntry) => void;
  onSelect: (entry: FsEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
}

const FileNode: React.FC<FileNodeProps> = ({
  entry, depth, isSelected, previewFilePath, onOpen, onSelect, onContextMenu,
}) => {
  // 拖到左侧聊天输入框(W3 协议)。树一直是只读的拖拽死角 ——
  // 只有 FileList 能拖,而阅读视图(默认)渲染的是树。
  const scope = useFileScope();
  const { rootPath } = useFileScopeState();

  // v1.0.x: 当前文件首次成为 previewFile 时,scrollIntoView 把它滚到可视区。
  // 用 ref 标记「已为这个文件滚过一次」,避免后续 props 变化 (selectedFiles 切换等) 反复触发滚动。
  const ref = useRef<HTMLDivElement | null>(null);
  const lastScrolledFor = useRef<string | null>(null);
  const isPreview = entry.path === previewFilePath;
  useEffect(() => {
    if (!isPreview) {
      // 切换到别的文件时,清掉旧标记,让下一次切回来还能再滚
      if (lastScrolledFor.current && lastScrolledFor.current !== entry.path) {
        lastScrolledFor.current = null;
      }
      return;
    }
    if (lastScrolledFor.current === entry.path) return;
    if (!ref.current) return;
    lastScrolledFor.current = entry.path;
    // block: 'nearest' —— 只有当元素不在可视区时才滚,避免把已经看到的又跳一次
    ref.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [isPreview, entry.path]);

  return (
    <div
      ref={ref}
      data-tree-path={entry.path}
      draggable
      onDragStart={makeTreeDragHandler(scope, rootPath, entry)}
      className={`flex items-center gap-1 px-2 py-1 rounded text-sm cursor-pointer transition-colors select-none ${
        isSelected
          ? 'bg-claude-accent/10 text-claude-accent'
          : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset'
      }`}
      style={{ paddingLeft: `${INDENT_BASE + depth * INDENT_STEP + INDENT_FILE_EXTRA}px` }}
      onClick={(e) => (e.ctrlKey || e.metaKey) ? onSelect(entry) : onOpen(entry)}
      onContextMenu={(e) => onContextMenu(e, entry)}
      title={entry.name}
    >
      {/* ⭐ v1.0.35 / plan 124 —— 树里**不再有勾选框**（用户 2026-11-17 批注）。
          多选入口仍在：ctrl/cmd + 单击本行（与 FileList 一致）。
          之前这里是个 16px 的勾选框槽位 ⇒ 它让文件夹行比文件行多占一格，
          同深度的文件反而比文件夹靠左 ⇒ 「文件在文件夹里面」看不出来。 */}
      <span className="mr-1 shrink-0">{getFileIcon(entry)}</span>
      <span className="truncate flex-1">{entry.name}</span>
    </div>
  );
};

interface DirNodeProps {
  name: string;
  path: string;
  depth: number;
  rootPath: string;
  currentPath: string;
  selectedFiles: string[];
  previewFilePath: string | null;
  /** 父组件传入的展开状态查询函数,递归渲染子 DirNode 时用 */
  isPathExpanded: (path: string) => boolean;
  onToggleExpand: (path: string) => void;
  onOpen: (entry: FsEntry) => void;
  /** ctrl/cmd + 单击 = 勾选(和 FileList 一致),让文件夹也能进 selectedFiles */
  onSelect: (entry: FsEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
  /** 当前被拖拽悬停的文件夹路径(高亮用)。状态提到树上单一实例,见 useDragToMove */
  dropTarget: string | null;
  /** 落点事件;文件行拿到的是空对象 */
  dirDropProps: (entry: FsEntry) => Record<string, unknown>;
  /** 只渲染子树、不渲染本节点行（隐藏根目录用，子树照常懒加载）。 */
  hideSelf?: boolean;
}

const DirNode: React.FC<DirNodeProps> = ({
  name, path, depth, rootPath, currentPath, selectedFiles, previewFilePath,
  isPathExpanded, onToggleExpand, onOpen, onSelect, onContextMenu,
  dropTarget, dirDropProps, hideSelf = false,
}) => {
  const isDropTarget = dropTarget === path;
  const isExpanded = isPathExpanded(path);
  const { setCurrentPath, loadDirectory } = useFileActions();
  const [children, setChildren] = useState<FsEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  // ⭐⭐ v1.0.36 / plan 137 —— **失败必须可见**。
  //   旧实现 catch 里只 `console.error` + `setChildren([])`
  //   ⇒ 用户看到的「空目录」其实是「请求失败了」
  //   （真机 2026-11-06：「执行之后，对应的文件夹始终无法打开了」）。
  //   ⇒ 现在失败单独占一个状态，**不再冒充空目录** ⇒ 有文案 + 有重试。
  const [error, setError] = useState<string | null>(null);
  // 重试用：点「重试」⇒ 换一个 nonce ⇒ effect 重跑（deps 里带上它）。
  const [retryNonce, setRetryNonce] = useState(0);
  // 本节点不在 redux 里存自己的 children (只有当前目录的 entries 在 redux),
  // 所以拿 scope 的 entries 当「磁盘上可能有变」的信号:
  // loadDirectory.fulfilled / deleteFiles.fulfilled 都会换掉这个数组的引用。
  // 少了它,新建/删除/刷新之后 redux 更新了、树却还挂在旧的本地缓存上,
  // 表现就是「操作完成但列表不刷新」。见 scopeEntries 在 deps 里的用法。
  const { entries: scopeEntries } = useFileScopeState();

  const isActive = currentPath === path;
  const isSelected = selectedFiles.includes(path);
  // rootPath 用 prop(节点自己知道的根),scope 取上层 provider —— 同一棵树上
  // 每个节点发的 payload 都带对了来源,拖到聊天框才解析得出归属。
  const scope = useFileScope();

  // v1.0.x: 父组件控制展开。展开时 list_directory 拉取子节点,
  // 展开期间 scopeEntries 一变就重拉(不置空 children,避免闪一下空白)。
  //
  // 关键: `loading` / `children` 不能放进 deps。
  // - `loading`: setLoading(true) 触发的 re-render 会让 effect 再跑一次,cleanup 把 cancelled
  //   置 true,原始 invoke 完成后 finally 里 setLoading(false) 被 cancelled 拦截跳过,
  //   loading 永远 true (转圈卡死)。
  // - `children`: setChildren 会再触发一次 effect,配合去掉「拉过就跳过」的闸门 => 死循环。
  // 两者都只驱动 UI,不驱动 effect 重跑。
  //
  // ⭐⭐ v1.0.34 / plan 093 —— **spinner 必须能消失**（用户 2026-11-06：
  // 「执行之后，对应的文件夹始终无法打开了，可能是挂了」）。
  //
  // ⚠️ 旧实现的「永久转圈」入口（两个，**互相叠加**）：
  //   ① `finally` 里 `if (cancelled) return;` ⇒ **被取消的那一次请求不复位**
  //      loading ⇒ 只要**最后一次**请求也被取消（节点被折叠时正是如此），
  //      spinner 就**永远转**。
  //   ② `if (!isExpanded) return;` 早退 ⇒ 折叠时**既不发请求也不复位**
  //      ⇒ 收起之后圈还在转。
  //
  // ⭐ 为什么用「**请求代号**」而不是 `cancelled` 布尔：
  //   `loading` 的语义是「**这个节点还有请求在飞**」⇒ 只有**最新那次**
  //   请求才有权复位它 ⇒ 旧请求回来时必须让位（否则会把在飞的请求的圈
  //   关掉）；但**最新那次**回来时**必须**复位（否则永久卡死）。
  //   一个自增代号正好同时满足这两条 ⇒ 不再需要 `cancelled` 布尔。
  const requestIdRef = useRef(0);
  useEffect(() => {
    // ⭐ 每次 effect 运行都换一个代号 ⇒ 之前那次请求自动「过期」。
    const myRequestId = ++requestIdRef.current;
    if (!isExpanded) {
      // ② 折叠 ⇒ 复位（否则收起后还在转圈）
      setLoading(false);
      return;
    }
    setLoading(true);
    // ⭐ v1.0.36 / plan 137 —— 新一轮请求开始 ⇒ 先清掉上一次的错误
    //   （否则重试期间旧错误还挂着，看起来像「重试也没用」）。
    setError(null);
    invoke<FsEntry[]>('list_directory', { root: rootPath, path })
      .then((entries) => {
        if (requestIdRef.current !== myRequestId) return;
        setChildren(entries);
      })
      .catch((err) => {
        if (requestIdRef.current !== myRequestId) return;
        // ⭐ 错误**不再静默吞**（用户看到的「空文件夹」其实可能是
        // 「请求超时了」——真机 2026-11-06：文件夹永远打不开）。
        // ⚠️ 也**不再** `setChildren([])` —— 那会把「失败」渲染成「空目录」。
        const message = err instanceof Error ? err.message : String(err);
        console.error('[DirectoryTree] list_directory 失败:', err);
        setError(message || '读取目录失败');
      })
      .finally(() => {
        // ① 只有**最新那次**请求能复位 ⇒ 在飞的在途请求不会被误关，
        //    而最后一次请求回来时 spinner **一定**会停。
        if (requestIdRef.current !== myRequestId) return;
        setLoading(false);
      });
    return () => { /* 代号在下次 effect 运行时递增，天然作废本次 */ };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExpanded, rootPath, path, scopeEntries, retryNonce]);

  const handleToggle = useCallback(() => {
    onToggleExpand(path);
  }, [path, onToggleExpand]);

  const handleEnter = useCallback(() => {
    setCurrentPath(path);
    loadDirectory({ rootPath, path });
  }, [setCurrentPath, loadDirectory, rootPath, path]);

  const entry: FsEntry = {
    name, path, is_dir: true, size: 0, modified_at: '', extension: null,
  };

  return (
    <div>
      {!hideSelf && (
        <div
          data-tree-path={path}
          draggable
          onDragStart={makeTreeDragHandler(scope, rootPath, entry)}
          {...dirDropProps(entry)}
          className={`flex items-center gap-1 px-2 py-1 rounded text-sm cursor-pointer transition-colors select-none ${
            isDropTarget
              ? 'bg-claude-accent/20 ring-2 ring-inset ring-claude-accent'
              : isActive || isSelected
                ? 'bg-claude-accent/10 text-claude-accent'
                : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset'
          }`}
          style={{ paddingLeft: `${INDENT_BASE + depth * INDENT_STEP}px` }}
          onDoubleClick={handleEnter}
          onContextMenu={(e) => onContextMenu(e, entry)}
        >
          <button
            onClick={(e) => { e.stopPropagation(); handleToggle(); }}
            className="w-4 h-4 flex items-center justify-center shrink-0"
          >
            {loading ? (
              <span className="w-3 h-3 border-2 border-claude-textSecondary border-t-transparent rounded-full animate-spin" />
            ) : (
              <ChevronRightIcon
                className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
              />
            )}
          </button>
          {/* ⭐ v1.0.35 / plan 124 —— 勾选框已移除（见 FileNode 里的说明）。
              多选入口：ctrl/cmd + 单击文件夹名（下面那个 span 的 onClick）。 */}
          <span className="mr-1 shrink-0">📁</span>
          <span
            className="truncate flex-1"
            onClick={(e) => {
              // ctrl/cmd + 单击选中(不进目录)—— 文件夹从此能进 selectedFiles,
              // 「删除所选」才谈得上对文件夹生效。和 FileList 的 handleClick 一致。
              if (e.ctrlKey || e.metaKey) {
                e.stopPropagation();
                onSelect(entry);
                return;
              }
              handleToggle();
            }}
          >
            {name}
          </span>
        </div>
      )}
      {isExpanded && error && (
        // ⭐⭐ v1.0.36 / plan 137 —— **失败可见**（不再冒充「空目录」）。
        //   「⚠️ 原因 + 重试」：用户能区分「这里真的没文件」和「这里读不出来」。
        <div
          className="flex items-center gap-2 text-xs text-red-500"
          style={{ paddingLeft: `${INDENT_BASE + (depth + 1) * INDENT_STEP}px` }}
        >
          <span className="truncate" title={error}>⚠️ {error}</span>
          <button
            onClick={() => setRetryNonce((n) => n + 1)}
            className="shrink-0 underline hover:no-underline"
          >
            重试
          </button>
        </div>
      )}
      {isExpanded && children && !error && (
        <div>
          {children.map((child) => (
            child.is_dir ? (
              <DirNode
                key={child.path}
                name={child.name}
                path={child.path}
                depth={depth + 1}
                rootPath={rootPath}
                currentPath={currentPath}
                selectedFiles={selectedFiles}
                previewFilePath={previewFilePath}
                isPathExpanded={isPathExpanded}
                onToggleExpand={onToggleExpand}
                onOpen={onOpen}
                onSelect={onSelect}
                onContextMenu={onContextMenu}
                dropTarget={dropTarget}
                dirDropProps={dirDropProps}
              />
            ) : (
              <FileNode
                key={child.path}
                entry={child}
                depth={depth + 1}
                isSelected={selectedFiles.includes(child.path)}
                previewFilePath={previewFilePath}
                onOpen={onOpen}
                onSelect={onSelect}
                onContextMenu={onContextMenu}
              />
            )
          ))}
          {children.length === 0 && (
            <div
              className="text-xs text-claude-textSecondary px-2 py-1 italic"
              style={{ paddingLeft: `${INDENT_BASE + (depth + 1) * INDENT_STEP}px` }}
            >
              空目录
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ── 目录栏顶部操作按钮（用户 2026-12-06 截图批注）──────────────────────────
//
// 这 4 个按钮原来在顶部工具条，现在搬到目录栏顶部排成一行。面板变窄时
// **按从左到右的优先级**保留放得下的按钮，放不下的收进最右侧「更多」下拉。
// 折叠判断是纯函数（不依赖 DOM 测量），便于直接守卫顺序。
type TreeActionId = 'newFile' | 'newFolder';

interface TreeActionDef {
  id: TreeActionId;
  label: string;
  title: string;
  icon: string;
  /** 单个按钮估算宽度（图标 + 文字 + 内边距），用于折叠计算。 */
  width: number;
  /** 只在 space scope 出现（整理规则/提案都只对空间根生效）。 */
  spaceOnly?: boolean;
}

const TREE_ACTIONS: TreeActionDef[] = [
  { id: 'newFile', label: '新建文件', title: '新建 Markdown 文件', icon: '＋', width: 78 },
  { id: 'newFolder', label: '新建文件夹', title: '新建文件夹', icon: '＋', width: 96 },
  // ⭐ 「整理」按钮已迁到顶部工具条（用户 2026-12-07 批注：「图谱」右侧），
  //   这里不再重复入口；TreeActionBar 只留新建类操作。
];

const TREE_ACTION_GAP = 4;
const MORE_BUTTON_WIDTH = 28;

/** 按可用宽度决定展开 / 收起的按钮。candidates 已按优先级从左到右排好。 */
export function computeTreeActions(
  width: number,
  scope: 'space' | 'current-app',
): { visible: TreeActionDef[]; hidden: TreeActionDef[] } {
  const candidates = TREE_ACTIONS.filter((a) => !a.spaceOnly || scope === 'space');
  const total = candidates.reduce((sum, a) => sum + a.width, 0)
    + TREE_ACTION_GAP * Math.max(0, candidates.length - 1);
  // 放得下全部 ⇒ 不需要「更多」按钮，也不为它预留宽度。
  if (width >= total) return { visible: candidates, hidden: [] };

  const budget = width - MORE_BUTTON_WIDTH - TREE_ACTION_GAP;
  let used = 0;
  const visible: TreeActionDef[] = [];
  const hidden: TreeActionDef[] = [];
  for (const action of candidates) {
    const need = action.width + (visible.length ? TREE_ACTION_GAP : 0);
    if (used + need <= budget) {
      visible.push(action);
      used += need;
    } else {
      hidden.push(action);
    }
  }
  return { visible, hidden };
}

interface TreeActionBarProps {
  width: number;
  scope: 'space' | 'current-app';
  disabled: boolean;
  onCreate: (kind: 'file' | 'folder') => void;
}

export const TreeActionBar: React.FC<TreeActionBarProps> = ({
  width, scope, disabled, onCreate,
}) => {
  const [moreOpen, setMoreOpen] = React.useState(false);
  const { visible, hidden } = computeTreeActions(width, scope);

  const run = (id: TreeActionId) => {
    if (id === 'newFile') onCreate('file');
    else if (id === 'newFolder') onCreate('folder');
    setMoreOpen(false);
  };
  const buttonClass = () =>
    'flex items-center gap-1 px-2 py-1 rounded hover:bg-claude-surfaceInset text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-claude-textSecondary hover:text-claude-text';

  return (
    <div className="flex items-center gap-1 mb-1" data-testid="tree-action-bar">
      {visible.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => run(a.id)}
          disabled={disabled}
          title={a.title}
          className={buttonClass()}
        >
          <span className="text-sm leading-none">{a.icon}</span>
          {a.label}
        </button>
      ))}
      {hidden.length > 0 && (
        <div className="relative ml-auto">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            title="更多操作"
            aria-label="更多操作"
            data-testid="tree-actions-more"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors text-xs"
          >
            ⋯
          </button>
          {moreOpen && (
            <div className="absolute right-0 top-full z-20 mt-1 min-w-max rounded-md border border-claude-border bg-claude-surface p-1 shadow-lg">
              {hidden.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => run(a.id)}
                  disabled={disabled}
                  title={a.title}
                  className="block w-full text-left px-2 py-1 rounded text-xs text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
                >
                  {a.icon} {a.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface DirectoryTreeProps {
  /** 右键文件夹 →「新建文件 / 新建文件夹」时点名父目录 */
  onCreateRequest?: (kind: 'file' | 'folder', parentDir?: string) => void;
  /** 面板宽度（reader 模式由 ResizableTreePanel 给出），按钮栏折叠的兜底口径。 */
  panelWidth?: number;
}

const DirectoryTree: React.FC<DirectoryTreeProps> = ({
  onCreateRequest, panelWidth,
}) => {
  const scope = useFileScope();
  const { setCurrentPath, clearSelection, toggleFileSelection, setPreviewFile } = useFileActions();
  const { rootPath, currentPath, selectedFiles, previewFile } = useFileScopeState();
  const [contextMenu, setContextMenu] = React.useState<TreeContextMenuState | null>(null);
  // v1.0.x: 把 expanded 状态从 DirNode 提到这里,才能根据 previewFile 自动展开到目标文件。
  // 每个 entry.path 在 Set 里代表该目录已被展开。根目录 `.` 默认展开。
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set(['.']));
  // 落点状态只留一份（提到树这一层，而不是每个节点各一个）：
  // dragend 冒泡上来时只有一处需要清，否则拖拽取消后高亮会卡在某个节点上。
  const { dropTarget, dirDropProps, endDrag } = useDragToMove();

  // 自动展开到当前 previewFile 的所有父目录。
  // 例: previewFile.path = 'outputs/clawdao-install-doc/document.md'
  // -> 展开 'outputs' 和 'outputs/clawdao-install-doc'。
  useEffect(() => {
    const target = previewFile?.path;
    if (!target) return;
    const parents = getParentPaths(target);
    if (parents.length === 0) return;
    setExpandedPaths((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const p of parents) {
        if (!next.has(p)) {
          next.add(p);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [previewFile?.path]);

  const handleToggleExpand = useCallback((dirPath: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const handleOpenFile = useCallback((entry: FsEntry) => {
    setCurrentPath(dirname(entry.path));
    clearSelection();
    toggleFileSelection(entry.path);
    setPreviewFile(entry);
    recordRecentFile({ name: entry.name, path: entry.path, is_dir: false, extension: entry.extension });
  }, [setCurrentPath, clearSelection, toggleFileSelection, setPreviewFile]);

  const handleSelectFile = useCallback((entry: FsEntry) => {
    toggleFileSelection(entry.path);
  }, [toggleFileSelection]);

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: FsEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  }, []);

  // Windows root（`C:\...\proj`）用 split('/') 会整串返回 ⇒ 用跨平台 basename。
  const rootLabel = pathBasename(rootPath) || 'Workspace';

  // 按钮栏宽度：优先实测（拖窄/拖宽都跟手）；observer 不可用时回落到面板宽度。
  const barRef = React.useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = React.useState(0);
  React.useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    if (typeof ResizeObserver === 'undefined') {
      setMeasuredWidth(el.clientWidth || 0);
      return;
    }
    const observer = new ResizeObserver((entries) => {
      setMeasuredWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    setMeasuredWidth(el.clientWidth || 0);
    return () => observer.disconnect();
  }, []);
  const actionBarWidth = measuredWidth > 0 ? measuredWidth : (panelWidth ?? 288) - 16;

  // 根目录行隐藏后，把「落到工作区根」的落点挂到整个目录栏容器上：
  // 子行的 dirDropProps 会 stopPropagation，不会误落到根。
  const rootEntry: FsEntry = {
    name: rootLabel, path: '.', is_dir: true, size: 0, modified_at: '', extension: null,
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col p-2"
      onDragEnd={endDrag}
      data-testid="directory-tree"
      data-guide-id="files.tree"
      {...dirDropProps(rootEntry)}
    >
      {/* ⭐ 2026-12-06 批注「固定位置即可，不要跟随下面的文件夹滚动」：
          搜索框 + 按钮栏是 shrink-0 的常驻头部，只有下面的树列表滚动。
          搜索浮层绝对定位在这个头部里 ⇒ 不会被树列表的 overflow 裁掉。 */}
      {/* ⭐ 2026-12-07 批注：统一搜索框移到顶部工具条（「整理」右侧），
          目录栏头部只留新建按钮栏。 */}
      <div className="shrink-0" data-testid="tree-fixed-header">
        <div ref={barRef}>
          <TreeActionBar
            width={actionBarWidth}
            scope={scope}
            disabled={!rootPath}
            onCreate={(kind) => onCreateRequest?.(kind)}
          />
        </div>
      </div>
      {/* 「目录」标题与根目录行都不显示（用户 2026-12-06 批注），子树直接顶到最上层。 */}
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="tree-scroll-area">
        <DirNode
          name={rootLabel}
          path="."
          depth={-1}
          hideSelf
          rootPath={rootPath}
          currentPath={currentPath}
          selectedFiles={selectedFiles}
          previewFilePath={previewFile?.path ?? null}
          isPathExpanded={(p) => expandedPaths.has(p)}
          onToggleExpand={handleToggleExpand}
          onOpen={handleOpenFile}
          onSelect={handleSelectFile}
          onContextMenu={handleContextMenu}
          dropTarget={dropTarget}
          dirDropProps={dirDropProps}
        />
      </div>
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entry={contextMenu.entry}
          onCreate={onCreateRequest}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};

export { DirectoryTree };
