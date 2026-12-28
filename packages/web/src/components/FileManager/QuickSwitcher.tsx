/**
 * QuickSwitcher —— 空间**命令面板**（plan 166 W1-5）。
 *
 * ## 从「文件名搜索」到「三类结果」
 *
 * plan §2 D9 / §1.6：原来只有「搜文件名」（`search_files` 只匹配文件名字子串）。
 * 现在是**三类结果**：
 *
 * | 类 | 来源 | 选中后 |
 * |---|---|---|
 * | 文件 | `search_files`（文件名）+ 选中标签后的 `SpaceTagEntry.files` | 打开文件 / 进目录 |
 * | 标签 | `space_tags`（W1-3） | 把结果集换成**带这个标签的文件** |
 * | 命令 | 调用方传进来的 `commands` | 执行 |
 *
 * ⚠️ **按内容检索不在这里**（那是第四类，会破坏 plan §5 守卫的「命令面板三类结果」）——
 * 它的入口是顶部工具条的 `UnifiedSearchBox`（2026-12-07 工具条重排，plan 166 §4.31）。
 * ⚠️ 原先这里写的「独立入口 `SpaceSearchPanel`」**早已失效**：该组件自 W2-2 起零渲染，
 * 已于 2026-12-07 / plan 167 N1 删除。
 *
 * ## 标签筛选的语义（别搞错）
 *
 * 选中一个标签**不是**跳到某个不存在的「标签页」，而是把文件结果换成
 * `SpaceTagEntry.files`（相对空间根的路径）。`filesTruncated` 为真时如实说明。
 * 再按 Esc / 点「清除」回到正常搜索。
 *
 * ## ⚠️ 标签只对空间根有效
 *
 * `space_tags` 不接 `root`（索引永远只对 `resolveSpaceRoot()` 生效）。
 * 所以只有 `scope === 'space'` 时才加载标签；「当前应用」scope 下这一类直接不出现，
 * 免得把「查不到」显示成「没有标签」。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FsEntry } from '../../store/slices/file.slice';
import { invoke } from '../../services/tauri';
import { fetchTags, type SpaceTagEntry } from '../../services/space/spaceLinks';
import { getRecentFiles, recordRecentFile, type RecentFile } from './recentFiles';
import { useFileActions, useFileScope, useFileScopeState } from './index';

/** 调用方提供的一条命令（FileManager 把自己工具条上能做的事交给命令面板）。 */
export interface QuickCommand {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

interface QuickSwitcherProps {
  onClose: () => void;
  /** 本页可执行命令；不传 = 命令这一类不出现。 */
  commands?: QuickCommand[];
}

type Item =
  | { kind: 'file'; key: string; entry: FsEntry }
  | { kind: 'tag'; key: string; tag: SpaceTagEntry }
  | { kind: 'command'; key: string; command: QuickCommand };

function typeIcon(entry: { is_dir: boolean; extension: string | null; name: string }): string {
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

/** 相对路径 → 够 `openEntry` 用的最小 `FsEntry`（标签筛选走这条路）。 */
function entryFromRelPath(relPath: string): FsEntry {
  const name = relPath.split('/').filter(Boolean).pop() ?? relPath;
  const dot = name.lastIndexOf('.');
  return {
    name,
    path: relPath,
    is_dir: false,
    size: 0,
    modified_at: '',
    extension: dot > 0 ? name.slice(dot + 1) : null,
  };
}

function matches(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

const QuickSwitcher: React.FC<QuickSwitcherProps> = ({ onClose, commands = [] }) => {
  const { setCurrentPath, setPreviewFile, loadDirectory } = useFileActions();
  const { rootPath, currentPath } = useFileScopeState();
  const scope = useFileScope();
  const spaceFeatures = scope === 'space';

  const [query, setQuery] = useState('');
  const [files, setFiles] = useState<FsEntry[]>([]);
  const [tags, setTags] = useState<SpaceTagEntry[]>([]);
  const [activeTag, setActiveTag] = useState<SpaceTagEntry | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 标签整个空间只有一份：进来取一次，之后纯前端过滤。
  useEffect(() => {
    if (!spaceFeatures) return;
    let cancelled = false;
    void fetchTags()
      .then((r) => {
        if (!cancelled) setTags(r.tags);
      })
      .catch(() => {
        // 标签取不到不影响文件与命令；这一类直接不出现。
        if (!cancelled) setTags([]);
      });
    return () => {
      cancelled = true;
    };
  }, [spaceFeatures]);

  // Initial list: recent files (Obsidian-style) so empty query is still useful.
  const recent = useMemo<FsEntry[]>(
    () =>
      getRecentFiles().map((f: RecentFile) => ({
        name: f.name,
        path: f.path,
        is_dir: f.is_dir,
        size: 0,
        modified_at: new Date(f.openedAt).toISOString(),
        extension: f.extension,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /**
   * ⭐ Esc 挂在 **document** 上，而不是输入框 / 容器上。
   *
   * 首跑守卫抓到的真缺陷：只挂输入框时，用户点完一条标签 / 命令按钮，焦点就
   * 离开了输入框 ⇒ Esc 直接失效。挂在容器上也不够 —— 点面板里的**不可聚焦**
   * 元素（说明文字、留白）后焦点落到 `body`，键盘事件根本进不了 React 树。
   * 挂 document 覆盖所有焦点位置；输入框自己**不再**处理 Esc，避免双重触发。
   */
  useEffect(() => {
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      handleEscapeRef.current();
    };
    document.addEventListener('keydown', onDocKeyDown);
    return () => document.removeEventListener('keydown', onDocKeyDown);
  }, []);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, []);

  const runFileSearch = useCallback(
    (q: string) => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      if (!q) {
        setFiles([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      searchTimer.current = setTimeout(async () => {
        try {
          setFiles(await invoke<FsEntry[]>('search_files', { root: rootPath, query: q, limit: 100 }));
        } catch {
          setFiles([]);
        } finally {
          setLoading(false);
        }
      }, 200);
    },
    [rootPath]
  );

  const handleSearch = useCallback(
    (value: string) => {
      setQuery(value);
      setActiveIndex(0);
      // 手动改了查询 ⇒ 退出标签筛选（否则用户以为在搜全部，其实在搜一个标签）。
      if (activeTag) setActiveTag(null);
      runFileSearch(value.trim());
    },
    [activeTag, runFileSearch]
  );

  const q = query.trim();

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    if (activeTag) {
      // 标签筛选中：文件结果就是这个标签的文件，不再跑文件名搜索。
      for (const p of activeTag.files) {
        out.push({ kind: 'file', key: `tagfile:${p}`, entry: entryFromRelPath(p) });
      }
      return out;
    }
    const fileList = q ? files : recent;
    for (const entry of fileList) out.push({ kind: 'file', key: `file:${entry.path}`, entry });
    if (q) {
      for (const t of tags) {
        if (matches(t.tag, q)) out.push({ kind: 'tag', key: `tag:${t.tag}`, tag: t });
      }
    }
    for (const c of commands) {
      if (!q || matches(c.label, q) || (c.hint ? matches(c.hint, q) : false)) {
        out.push({ kind: 'command', key: `cmd:${c.id}`, command: c });
      }
    }
    return out;
  }, [activeTag, q, files, recent, tags, commands]);

  useEffect(() => {
    setActiveIndex((i) => (i >= items.length ? 0 : i));
  }, [items.length]);

  const activate = useCallback(
    (item: Item) => {
      if (item.kind === 'command') {
        onClose();
        item.command.run();
        return;
      }
      if (item.kind === 'tag') {
        setActiveTag(item.tag);
        setQuery(`#${item.tag.tag}`);
        setActiveIndex(0);
        // 点完标签焦点会留在按钮上 ⇒ 归还给输入框，用户可以接着打字 / 按 Esc。
        inputRef.current?.focus();
        return;
      }
      const entry = item.entry;
      if (entry.is_dir) {
        setCurrentPath(entry.path);
        loadDirectory({ rootPath, path: entry.path });
      } else {
        setPreviewFile(entry);
        recordRecentFile({
          name: entry.name,
          path: entry.path,
          is_dir: false,
          extension: entry.extension,
        });
      }
      onClose();
    },
    [onClose, setCurrentPath, setPreviewFile, loadDirectory, rootPath]
  );

  /**
   * Esc：**先退标签筛选，再关面板** —— 否则一按 Esc 就把整块上下文丢了。
   *
   * ⭐ 必须挂在容器上而不只是输入框上：点完一条标签 / 命令后焦点已经不在
   * 输入框里了（守卫首跑抓到的真缺陷），只挂输入框时 Esc 直接失效。
   */
  const handleEscapeRef = useRef<() => void>(() => {});
  const handleEscape = useCallback(() => {
    if (activeTag) {
      setActiveTag(null);
      setQuery('');
      inputRef.current?.focus();
      return;
    }
    onClose();
  }, [activeTag, onClose]);
  handleEscapeRef.current = handleEscape;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      activate(items[activeIndex]);
    }
  };

  const firstCommandAt = items.findIndex((i) => i.kind === 'command');
  const firstTagAt = items.findIndex((i) => i.kind === 'tag');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center pt-[15vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[560px] max-w-[90vw] bg-claude-surface border border-claude-border rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-border">
          <span className="text-claude-textSecondary text-sm">🔍</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => handleSearch(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜文件 / 标签 / 命令（Enter 打开）"
            className="flex-1 bg-transparent text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none"
          />
          <kbd className="text-[10px] text-claude-textSecondary border border-claude-border rounded px-1 py-0.5">
            Esc
          </kbd>
        </div>

        {activeTag && (
          <div className="flex items-center gap-2 px-3 py-1.5 bg-claude-accent/10 text-[11px] text-claude-text">
            <span>
              标签 <code>#{activeTag.tag}</code> 的文件（{activeTag.count} 个）
              {activeTag.filesTruncated && ' · ⚠ 只列出前一部分'}
            </span>
            <div className="flex-1" />
            <button
              onClick={() => {
                setActiveTag(null);
                setQuery('');
              }}
              className="px-1.5 py-0.5 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
            >
              清除
            </button>
          </div>
        )}

        <div className="max-h-[50vh] overflow-auto py-1">
          {!q && !activeTag && recent.length > 0 && (
            <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-claude-textSecondary">
              最近打开
            </div>
          )}
          {loading ? (
            <div className="px-3 py-4 text-sm text-claude-textSecondary text-center">搜索中...</div>
          ) : items.length === 0 ? (
            <div className="px-3 py-4 text-sm text-claude-textSecondary text-center">
              {q ? '没有匹配的文件 / 标签 / 命令' : '暂无最近文件'}
            </div>
          ) : (
            items.map((item, index) => (
              <React.Fragment key={item.key}>
                {index === firstTagAt && (
                  <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-claude-textSecondary">
                    标签
                  </div>
                )}
                {index === firstCommandAt && (
                  <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-claude-textSecondary">
                    命令
                  </div>
                )}
                <button
                  onClick={() => activate(item)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                    index === activeIndex
                      ? 'bg-claude-accent/10'
                      : 'hover:bg-claude-surfaceInset'
                  }`}
                >
                  {item.kind === 'file' && (
                    <>
                      <span className="text-base shrink-0">{typeIcon(item.entry)}</span>
                      <span className="flex-1 truncate text-claude-text">{item.entry.name}</span>
                      <span className="text-xs text-claude-textSecondary truncate max-w-[220px]">
                        {item.entry.path}
                      </span>
                      {item.entry.is_dir && (
                        <span className="text-[10px] text-claude-textSecondary border border-claude-border rounded px-1 shrink-0">
                          文件夹
                        </span>
                      )}
                    </>
                  )}
                  {item.kind === 'tag' && (
                    <>
                      <span className="text-base shrink-0">#</span>
                      <span className="flex-1 truncate text-claude-text">{item.tag.tag}</span>
                      <span className="text-xs text-claude-textSecondary shrink-0">
                        {item.tag.count} 个文件
                      </span>
                    </>
                  )}
                  {item.kind === 'command' && (
                    <>
                      <span className="text-base shrink-0">⌘</span>
                      <span className="flex-1 truncate text-claude-text">{item.command.label}</span>
                      {item.command.hint && (
                        <span className="text-xs text-claude-textSecondary truncate max-w-[200px]">
                          {item.command.hint}
                        </span>
                      )}
                    </>
                  )}
                </button>
              </React.Fragment>
            ))
          )}
        </div>

        <div className="px-3 py-1.5 border-t border-claude-border text-[10px] text-claude-textSecondary flex items-center gap-3">
          <span>↑↓ 选择</span>
          <span>Enter 执行</span>
          <span className="ml-auto truncate">
            当前：{currentPath === '.' ? rootPath : `${rootPath}/${currentPath}`}
          </span>
        </div>
      </div>
    </div>
  );
};

export { QuickSwitcher };
