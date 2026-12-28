import React, { useCallback, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { AppDispatch, RootState } from '../../store';
import {
  selectFilteredEntriesFor,
  setSortBy,
  setFilterType,
  setSearchQuery,
} from '../../store/slices/file.slice';
import { useFileActions, useFileScope, useFileScopeState } from './index';
import type { FsEntry, FsEntryWithProvenance } from '../../store/slices/file.slice';
import { selectUniqueAgents, setAgentFilter } from '../../store/slices/artifact.slice';
import { ContextMenu } from './FileOperations/ContextMenu';
import { recordRecentFile } from './recentFiles';
import { SelectionCheckbox } from './SelectionCheckbox';
// W3: internal drag protocol — replaces the legacy
// `text/plain` + JSON encoding (plan §6.4). The chat input
// recognises this MIME and never sees the JSON.
import {
  CLAWDAO_FILE_MIME,
  encodeDragPayload,
  makeDragPayload,
} from '../../services/appDock/dragPayload';
import { useDragToMove } from './useDragToMove';

export type SortField = 'name' | 'date' | 'size' | 'type' | 'source-agent';

function formatSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return dateStr;
  }
}

function getTypeIcon(entry: FsEntry): string {
  if (entry.is_dir) return '📁';
  const ext = entry.extension?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return '🖼️';
  if (['md', 'txt', 'rtf'].includes(ext)) return '📄';
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java'].includes(ext)) return '📝';
  if (['json', 'yaml', 'yml', 'xml', 'csv'].includes(ext)) return '📊';
  if (['pdf'].includes(ext)) return '📕';
  if (['mp3', 'wav', 'ogg', 'flac'].includes(ext)) return '🎵';
  if (['mp4', 'mov', 'avi', 'mkv'].includes(ext)) return '🎬';
  if (['zip', 'tar', 'gz', 'rar'].includes(ext)) return '🗜️';
  return '📄';
}

const typeFilters = [
  { value: null, label: '全部' },
  { value: 'document', label: '文档' },
  { value: 'code', label: '代码' },
  { value: 'image', label: '图片' },
  { value: 'data', label: '数据' },
];

interface FileListProps {
  /** 右键文件夹 →「新建文件 / 新建文件夹」时点名父目录 */
  onCreateRequest?: (kind: 'file' | 'folder', parentDir: string) => void;
}

const FileList: React.FC<FileListProps> = ({ onCreateRequest }) => {
  const dispatch = useDispatch<AppDispatch>();
  const scope = useFileScope();
  const { setCurrentPath, loadDirectory, toggleFileSelection, clearSelection, setPreviewFile } =
    useFileActions();
  const state = useFileScopeState();
  // Selector identity is stable per scope so `useSelector` doesn't
  // hand back a fresh array on every unrelated store action.
  const filteredEntries = useSelector<RootState, FsEntryWithProvenance[]>(
    useMemo(() => selectFilteredEntriesFor(scope), [scope]),
  );
  const uniqueAgents = useSelector(selectUniqueAgents);
  const selectedAgentFilter = useSelector((s: RootState) => s.artifact.selectedAgentFilter);
  // Sort / filter / search are intentionally shared across scopes
  // (see `FileState` JSDoc) — they stay on the root slice.
  const { sortBy, sortOrder, filterType, searchQuery } = useSelector((s: RootState) => s.file);
  const { rootPath, listMode, selectedFiles, loading, error } = state;

  // Context menu state
  const [contextMenu, setContextMenu] = React.useState<{
    x: number;
    y: number;
    entry: FsEntry;
  } | null>(null);

  const handleDoubleClick = useCallback(
    (entry: FsEntry) => {
      // Folders open on a single click (Obsidian-style navigation); a
      // double-click on a file opens the preview.
      if (!entry.is_dir) {
        setPreviewFile(entry);
        recordRecentFile({ name: entry.name, path: entry.path, is_dir: false, extension: entry.extension });
      }
    },
    [setPreviewFile]
  );

  const handleClick = useCallback(
    (entry: FsEntry, event: React.MouseEvent) => {
      if (entry.is_dir && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        // Single click opens the folder — the most common action.
        setCurrentPath(entry.path);
        loadDirectory({ rootPath, path: entry.path });
      } else if (event.ctrlKey || event.metaKey) {
        toggleFileSelection(entry.path);
      } else if (event.shiftKey && selectedFiles.length > 0) {
        // Range select
        const entries = filteredEntries;
        const lastIdx = entries.findIndex((e) => e.path === selectedFiles[selectedFiles.length - 1]);
        const thisIdx = entries.findIndex((e) => e.path === entry.path);
        if (lastIdx >= 0 && thisIdx >= 0) {
          const start = Math.min(lastIdx, thisIdx);
          const end = Math.max(lastIdx, thisIdx);
          clearSelection();
          for (let i = start; i <= end; i++) {
            toggleFileSelection(entries[i].path);
          }
        }
      } else {
        // Single click - select this file and show preview
        clearSelection();
        toggleFileSelection(entry.path);
        if (!entry.is_dir) {
          setPreviewFile(entry);
          recordRecentFile({ name: entry.name, path: entry.path, is_dir: false, extension: entry.extension });
        }
      }
    },
    [setCurrentPath, loadDirectory, clearSelection, toggleFileSelection, setPreviewFile, filteredEntries, selectedFiles]
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, entry: FsEntry) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, entry });
    },
    []
  );

  const handleSortClick = (field: SortField) => {
    dispatch(setSortBy(field as any));
  };

  /* ------------------------------------------------------------------ *
   * 列表内拖拽移动 —— 落到文件夹行上就把拖的东西移进去。
   * 落点逻辑在 useDragToMove 里和文件树共用一份（默认视图只挂树，
   * 只写在列表里等于没有）。
   * ------------------------------------------------------------------ */

  /** 拖拽源。list / icon 两种布局共用，否则网格模式根本拖不动。 */
  const handleRowDragStart = (entry: FsEntry) => (e: React.DragEvent) => {
    // W3: 拖的是已选中的项就带走整个选择，否则只带这一项。
    const selected = selectedFiles.includes(entry.path)
      ? filteredEntries.filter((fe) => selectedFiles.includes(fe.path))
      : [entry];
    e.dataTransfer.setData(
      CLAWDAO_FILE_MIME,
      encodeDragPayload(selected.map((s) => makeDragPayload(scope, rootPath, s))),
    );
    e.dataTransfer.setData('text/plain', selected.map((s) => s.name).join('\n'));
    // copyMove 而不是 copy：同一份 payload 既丢给聊天框（落成附件），也丢给
    // 列表里的文件夹行（移动）。写死 copy 的话落点设 move 会被浏览器改回
    // copy，光标和语义都不对。
    e.dataTransfer.effectAllowed = 'copyMove';
  };

  // 落点（高亮 / 边界 guard / rename 派发）在共享 hook 里 —— 文件树上的行也用同一份。
  const { dropTarget, dirDropProps, endDrag } = useDragToMove();

  const sortIndicator = (field: string) => {
    if (sortBy !== field) return '';
    return sortOrder === 'asc' ? ' ▲' : ' ▼';
  };

  if (!rootPath) {
    return (
      <div className="flex items-center justify-center h-full text-claude-textSecondary">
        请选择一个工作目录
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* Search and filter bar */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-claude-border shrink-0">
        <input
          type="text"
          placeholder="搜索文件..."
          value={searchQuery}
          onChange={(e) => dispatch(setSearchQuery(e.target.value))}
          className="flex-1 px-2 py-1 text-sm bg-claude-surfaceInset border border-claude-border rounded focus:outline-none focus:border-claude-accent text-claude-text placeholder-claude-textSecondary"
        />
        <div className="flex gap-1 items-center">
          {typeFilters.map((f) => (
            <button
              key={f.label}
              onClick={() => dispatch(setFilterType(f.value))}
              className={`px-2 py-1 text-xs rounded transition-colors ${
                filterType === f.value
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset'
              }`}
            >
              {f.label}
            </button>
          ))}
          {/* U9: Agent provenance filter chips */}
          {uniqueAgents.length > 0 && (
            <div className="flex gap-1 ml-2 pl-2 border-l border-claude-border">
              {uniqueAgents.map((a) => (
                <button
                  key={a.agentId}
                  onClick={() => dispatch(setAgentFilter(selectedAgentFilter === a.agentId ? null : a.agentId))}
                  className={`px-2 py-1 text-xs rounded transition-colors ${
                    selectedAgentFilter === a.agentId
                      ? 'bg-claude-accent/10 text-claude-accent'
                      : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset'
                  }`}
                >
                  {a.agentName}
                </button>
              ))}
              {selectedAgentFilter && (
                <button
                  onClick={() => dispatch(setAgentFilter(null))}
                  className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text transition-colors"
                >
                  ✕
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Error display */}
      {error && (
        <div className="mx-4 mt-2 px-3 py-2 bg-red-500/10 border border-red-500/20 rounded text-sm text-red-500">
          {error}
        </div>
      )}

      {/* Loading overlay */}
      {loading && (
        <div className="flex items-center justify-center py-8 text-claude-textSecondary text-sm">
          <span className="w-4 h-4 border-2 border-claude-accent border-t-transparent rounded-full animate-spin mr-2" />
          加载中...
        </div>
      )}

      {/* Column headers (list mode) */}
      {!loading && listMode === 'list' && filteredEntries.length > 0 && (
        <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-claude-textSecondary border-b border-claude-border shrink-0">
          {/* 勾选框列的空表头 —— 和行里第一格的 w-4 槽位对齐。 */}
          <div className="w-4 shrink-0" />
          <div className="w-6 shrink-0" />
          <button
            onClick={() => handleSortClick('name')}
            className="flex-1 text-left hover:text-claude-text transition-colors"
          >
            名称{sortIndicator('name')}
          </button>
          <button
            onClick={() => handleSortClick('date')}
            className="w-36 shrink-0 text-left hover:text-claude-text transition-colors"
          >
            修改日期{sortIndicator('date')}
          </button>
          {/* U7: Source agent column */}
          <button
            onClick={() => handleSortClick('source-agent')}
            className="w-28 shrink-0 text-left hover:text-claude-text transition-colors"
          >
            来源{sortIndicator('source-agent')}
          </button>
          <button
            onClick={() => handleSortClick('size')}
            className="w-20 shrink-0 text-right hover:text-claude-text transition-colors"
          >
            大小{sortIndicator('size')}
          </button>
          <button
            onClick={() => handleSortClick('type')}
            className="w-16 shrink-0 text-left hover:text-claude-text transition-colors"
          >
            类型{sortIndicator('type')}
          </button>
        </div>
      )}

      {/* File entries */}
      {!loading && (
        <div className="flex-1 overflow-auto">
          {filteredEntries.length === 0 ? (
            <div className="flex items-center justify-center h-32 text-claude-textSecondary text-sm">
              {searchQuery ? '没有匹配的文件' : '此目录为空'}
            </div>
          ) : listMode === 'list' ? (
            <div>
              {filteredEntries.map((entry) => {
                const prov = entry as FsEntryWithProvenance;
                return (
                  <div
                    key={entry.path}
                    data-fs-row={entry.path}
                    draggable
                    onDragStart={handleRowDragStart(entry)}
                    onDragEnd={endDrag}
                    {...dirDropProps(entry)}
                    onClick={(e) => handleClick(entry, e)}
                    onDoubleClick={() => handleDoubleClick(entry)}
                    onContextMenu={(e) => handleContextMenu(e, entry)}
                    className={`flex items-center gap-2 px-4 py-1.5 cursor-pointer text-sm transition-colors select-none ${
                      dropTarget === entry.path
                        ? 'bg-claude-accent/20 ring-2 ring-inset ring-claude-accent'
                        : selectedFiles.includes(entry.path)
                          ? 'bg-claude-accent/10'
                          : 'hover:bg-claude-surfaceInset'
                    }`}
                    style={
                      selectedFiles.includes(entry.path)
                        ? { boxShadow: 'inset 2px 0 0 0 var(--claude-accent)' }
                        : undefined
                    }
                  >
                    {/* ⭐ 多选入口：第一格是勾选框，点它只切换选中 ——
                        行的单击/双击行为（预览、进目录）一律不触发。 */}
                    <div className="w-4 shrink-0 flex items-center justify-center">
                      <SelectionCheckbox
                        checked={selectedFiles.includes(entry.path)}
                        label={`选择 ${entry.name}`}
                        onChange={() => toggleFileSelection(entry.path)}
                      />
                    </div>
                    <div className="w-6 shrink-0 text-center text-base">
                      {getTypeIcon(entry)}
                    </div>
                    <div className="flex-1 truncate text-claude-text">
                      {entry.name}
                    </div>
                    <div className="w-36 shrink-0 text-xs text-claude-textSecondary">
                      {formatDate(entry.modified_at)}
                    </div>
                    {/* U7: Source agent cell */}
                    <div className="w-28 shrink-0 text-xs">
                      {!entry.is_dir && prov.sourceAgentName ? (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            dispatch(setAgentFilter(prov.sourceAgent!));
                          }}
                          className="text-claude-accent hover:underline transition-colors"
                        >
                          {prov.sourceAgentName}
                        </button>
                      ) : (
                        <span className="text-claude-textSecondary">-</span>
                      )}
                    </div>
                    <div className="w-20 shrink-0 text-xs text-claude-textSecondary text-right">
                      {entry.is_dir ? '-' : formatSize(entry.size)}
                    </div>
                    <div className="w-16 shrink-0 text-xs text-claude-textSecondary">
                      {entry.is_dir ? '文件夹' : (entry.extension?.toUpperCase() || '未知')}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Icon/grid mode */
            <div className="grid grid-cols-6 gap-2 p-4">
              {filteredEntries.map((entry) => {
                const prov = entry as FsEntryWithProvenance;
                return (
                  <div
                    key={entry.path}
                    data-fs-row={entry.path}
                    draggable
                    onDragStart={handleRowDragStart(entry)}
                    onDragEnd={endDrag}
                    {...dirDropProps(entry)}
                    onClick={(e) => handleClick(entry, e)}
                    onDoubleClick={() => handleDoubleClick(entry)}
                    onContextMenu={(e) => handleContextMenu(e, entry)}
                    className={`relative flex flex-col items-center p-2 rounded cursor-pointer transition-colors select-none ${
                      dropTarget === entry.path
                        ? 'bg-claude-accent/20 ring-2 ring-claude-accent'
                        : selectedFiles.includes(entry.path)
                          ? 'bg-claude-accent/10 ring-1 ring-claude-accent/40'
                          : 'hover:bg-claude-surfaceInset'
                    }`}
                  >
                    {/* ⭐ 网格模式的勾选框放在卡片左上角 —— 图标模式原来
                        完全看不出能多选。 */}
                    <SelectionCheckbox
                      checked={selectedFiles.includes(entry.path)}
                      label={`选择 ${entry.name}`}
                      onChange={() => toggleFileSelection(entry.path)}
                      className="absolute top-1 left-1"
                    />
                    <div className="text-3xl mb-1">{getTypeIcon(entry)}</div>
                    <div className="text-xs text-center truncate w-full text-claude-text">
                      {entry.name}
                    </div>
                    {/* U7: Agent label in icon mode */}
                    {prov.sourceAgentName && (
                      <div className="text-[10px] mt-0.5 px-1.5 py-0.5 rounded bg-claude-surfaceInset/60 text-claude-textSecondary truncate max-w-full">
                        {prov.sourceAgentName}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Context menu */}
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

export { FileList };
